use std::path::Path;
use std::sync::Arc;
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::api::admin::RuntimeSettings;
use crate::config::AppConfig;
use crate::db::{PostgresRepo, ProcessingJobRecord, VectorRepo};
use crate::error::{AppError, AppResult};
use crate::ml::detector::DetectConfig;
use crate::ml::exif::open_oriented_image;
use crate::ml::{ExtractedFace, FacePipeline};
use crate::storage::StorageService;
use crate::video::{extract_frame_paths, upsert_best_video_track, VideoFaceTrack};

pub struct WorkerContext {
    pub config: AppConfig,
    pub settings: Arc<RwLock<RuntimeSettings>>,
    pub pg: PostgresRepo,
    pub qdrant: VectorRepo,
    pub storage: StorageService,
    pub ml: Arc<FacePipeline>,
}

/// Processes one image or video upload job end-to-end:
/// Decode (with EXIF orientation) -> SCRFD + 2x2 Tiled Fallback -> ArcFace TTA -> Match/Create Person -> Persist.
pub async fn process_job(ctx: &WorkerContext, job: &ProcessingJobRecord) -> AppResult<i32> {
    let media = ctx
        .pg
        .get_media_by_id(job.media_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media {} missing", job.media_id)))?;

    ctx.pg.mark_media_processing(media.id).await?;
    let media_path = ctx.storage.resolve_path(&media.storage_path);

    let (detect_cfg, crowd_mode, min_index_quality) = {
        let s = ctx.settings.read().await;
        (
            DetectConfig {
                conf_threshold: s.face_det_threshold,
                nms_threshold: s.face_nms_threshold,
                min_face_size: s.min_face_size_px,
            },
            s.crowd_recall_mode,
            s.min_index_quality,
        )
    };

    let mut total_saved = 0i32;

    if media.media_type == "image" {
        let ml = Arc::clone(&ctx.ml);
        let path_clone = media_path.clone();

        let faces = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
            let img = open_oriented_image(&path_clone)?;
            ml.process_image_with_options(&img, Some(&detect_cfg), crowd_mode)
        })
        .await
        .map_err(|e| AppError::Internal(e.into()))??;

        for face in faces {
            if min_index_quality > 0.0 && face.quality_score < min_index_quality {
                tracing::debug!(
                    quality = face.quality_score,
                    min = min_index_quality,
                    "Skipping low-quality face crop during indexing"
                );
                continue;
            }
            persist_detected_face(ctx, media.user_id, media.id, face, None, None).await?;
            total_saved += 1;
        }
    } else if media.media_type == "video" {
        let (sample_fps, dedup_threshold) = {
            let s = ctx.settings.read().await;
            (s.video_sample_fps, s.video_intra_dedup_threshold)
        };

        let (_temp_dir, frame_paths) = extract_frame_paths(&media_path, sample_fps).await?;
        let mut tracks: Vec<VideoFaceTrack> = Vec::new();

        // Stream frames one-by-one from disk so long videos use constant low RAM
        for (ts, frame_path) in frame_paths {
            let ml = Arc::clone(&ctx.ml);
            let fp_clone = frame_path.clone();
            let faces = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
                let img = open_oriented_image(&fp_clone)?;
                ml.process_image_with_options(&img, Some(&detect_cfg), crowd_mode)
            })
            .await
            .map_err(|e| AppError::Internal(e.into()))??;

            for face in faces {
                upsert_best_video_track(&mut tracks, face, ts, &frame_path, dedup_threshold);
            }
        }

        // Persist only the sharpest/best-quality appearance per track + its exact video frame,
        // using the top-3 sharpest frame mean embedding for stronger recognition accuracy.
        for track in tracks {
            let mean_emb = track.track_mean_embedding();
            let mut best_face = track.best_face;
            best_face.embedding = mean_emb;
            if min_index_quality > 0.0 && best_face.quality_score < min_index_quality {
                tracing::debug!(
                    quality = best_face.quality_score,
                    min = min_index_quality,
                    "Skipping low-quality video track during indexing"
                );
                continue;
            }
            persist_detected_face(
                ctx,
                media.user_id,
                media.id,
                best_face,
                Some(track.best_timestamp_ms),
                Some(track.best_frame_path.as_path()),
            )
            .await?;
            total_saved += 1;
        }
    } else {
        return Err(AppError::BadRequest(format!(
            "Unsupported media_type: {}",
            media.media_type
        )));
    }

    Ok(total_saved)
}

async fn persist_detected_face(
    ctx: &WorkerContext,
    user_id: Uuid,
    media_id: Uuid,
    face: ExtractedFace,
    frame_timestamp_ms: Option<i64>,
    source_frame_path: Option<&Path>,
) -> AppResult<()> {
    let match_threshold = ctx.settings.read().await.face_match_threshold;
    // 1. Search Qdrant for an existing person belonging to this user
    let matches = ctx
        .qdrant
        .search_user_faces(
            user_id,
            face.embedding.clone(),
            1,
            match_threshold,
        )
        .await?;

    let face_id = Uuid::new_v4();
    let qdrant_point_id = Uuid::new_v4();

    let saved_frame_key = if let Some(src_frame) = source_frame_path {
        Some(
            ctx.storage
                .save_video_frame(user_id, media_id, face_id, src_frame)
                .await?,
        )
    } else {
        None
    };

    let (person_id, match_similarity) = if let Some(best) = matches.first() {
        let resolved_id = ctx
            .pg
            .get_resolved_person(best.person_id, user_id)
            .await?
            .map(|p| p.id)
            .unwrap_or(best.person_id);
        (resolved_id, Some(best.similarity))
    } else {
        // 2. Unseen person: save crop once under canonical person_id and create new Person profile
        let new_person_id = Uuid::new_v4();
        let crop_key = ctx
            .storage
            .save_face_crop(user_id, new_person_id, face_id, &face.crop_jpeg)
            .await?;

        let person = ctx
            .pg
            .create_person_with_id(new_person_id, user_id, &crop_key)
            .await?;

        ctx.qdrant
            .upsert_face(qdrant_point_id, user_id, person.id, media_id, face.embedding)
            .await?;

        ctx.pg
            .insert_face(
                user_id,
                person.id,
                media_id,
                qdrant_point_id,
                &crop_key,
                face.bbox,
                face.confidence,
                None,
                frame_timestamp_ms,
                saved_frame_key.as_deref(),
                face.quality_score,
            )
            .await?;

        return Ok(());
    };

    // 3. Existing person matched: save crop, upsert embedding, insert face row
    let crop_key = ctx
        .storage
        .save_face_crop(user_id, person_id, face_id, &face.crop_jpeg)
        .await?;

    ctx.qdrant
        .upsert_face(qdrant_point_id, user_id, person_id, media_id, face.embedding)
        .await?;

    ctx.pg
        .insert_face(
            user_id,
            person_id,
            media_id,
            qdrant_point_id,
            &crop_key,
            face.bbox,
            face.confidence,
            match_similarity,
            frame_timestamp_ms,
            saved_frame_key.as_deref(),
            face.quality_score,
        )
        .await?;

    if let Ok(points) = sqlx::query_as::<_, (Uuid, f32)>(
        "SELECT qdrant_point_id, quality_score FROM faces WHERE user_id = $1 AND person_id = $2",
    )
    .bind(user_id)
    .bind(person_id)
    .fetch_all(ctx.pg.pool())
    .await
    {
        let _ = ctx
            .qdrant
            .upsert_person_centroid(user_id, person_id, &points)
            .await;
    }

    Ok(())
}
