use std::path::PathBuf;
use std::sync::Arc;

use axum::{
    body::Body,
    extract::{Multipart, Path, Query, Request, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;

use crate::api::{resolve_user, AppState, StagedUpload};
use crate::error::{AppError, AppResult};
use crate::ml::detector::DetectConfig;
use crate::ml::exif::load_oriented_image;
use crate::ml::ExtractedFace;

/// POST /api/v1/media/upload
/// Streams multipart `file` (image or video) directly to disk chunk-by-chunk (no 500MB RAM spike)
/// and returns `202 Accepted` immediately while the async worker processes faces in the background.
pub async fn upload_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let mut uploaded: Option<(Uuid, String, String, &'static str, String, String)> = None;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        if field.name() == Some("file") {
            let filename = field
                .file_name()
                .unwrap_or("upload.bin")
                .to_string();
            let mime_type = field
                .content_type()
                .unwrap_or("application/octet-stream")
                .to_string();
            let (media_type, ext) = classify_media(&filename, &mime_type)?;
            let media_id = Uuid::new_v4();
            let storage_key = format!("{user_id}/raw/{media_id}.{ext}");
            let full_path = state.storage.resolve_path(&storage_key);
            if let Some(parent) = full_path.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }

            let mut out_file = tokio::fs::File::create(&full_path).await?;
            let mut hasher = Sha256::new();
            while let Some(chunk) = field
                .chunk()
                .await
                .map_err(|e| AppError::BadRequest(format!("Failed reading upload chunk: {e}")))?
            {
                hasher.update(&chunk);
                out_file.write_all(&chunk).await?;
            }
            out_file.flush().await?;
            let sha256_hash = hex::encode(hasher.finalize());

            uploaded = Some((media_id, filename, mime_type, media_type, storage_key, sha256_hash));
            break;
        }
    }

    let (_media_id, filename, mime_type, media_type, storage_key, sha256_hash) =
        uploaded.ok_or_else(|| AppError::BadRequest("Missing 'file' multipart field".to_string()))?;

    if let Some(existing_id) = state.pg.find_media_by_sha256(&sha256_hash).await? {
        let _ = state.storage.delete_file(&storage_key).await;
        return Err(AppError::BadRequest(format!(
            "Duplicate evidence file: identical SHA-256 ({sha256_hash}) already exists as media {existing_id}"
        )));
    }

    let (media, job_id) = state
        .pg
        .create_media_and_job(user_id, media_type, &filename, &mime_type, &storage_key)
        .await?;
    let _ = state.pg.set_media_sha256_hash(media.id, &sha256_hash).await;

    Ok((
        StatusCode::ACCEPTED,
        Json(json!({
            "media_id": media.id,
            "job_id": job_id,
            "media_type": media.media_type,
            "status": media.status,
            "sha256_hash": sha256_hash
        })),
    ))
}

/// GET /api/v1/media/:id
pub async fn get_media_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(media_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let media = state
        .pg
        .get_media(media_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media {media_id} not found")))?;

    Ok(Json(json!({ "media": media })))
}

#[derive(Debug, Deserialize)]
pub struct ImportFolderBody {
    pub folder_path: String,
}

/// POST /api/v1/media/import-folder
/// Recursively scans a server-side directory (handling 7,000+ images in < 1s)
/// and bulk-enqueues all images and videos into PostgreSQL.
pub async fn import_folder(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ImportFolderBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let root = PathBuf::from(body.folder_path.trim());

    let meta = tokio::fs::metadata(&root).await.map_err(|_| {
        AppError::BadRequest(format!("Folder does not exist or is unreadable: {:?}", root))
    })?;
    if !meta.is_dir() {
        return Err(AppError::BadRequest(format!(
            "Path is not a directory: {:?}",
            root
        )));
    }

    let mut stack = vec![root.clone()];
    let mut items: Vec<(String, String, String, String)> = Vec::new();
    let mut images_count = 0usize;
    let mut videos_count = 0usize;

    while let Some(dir) = stack.pop() {
        let mut entries = tokio::fs::read_dir(&dir).await?;
        while let Some(entry) = entries.next_entry().await? {
            let path = entry.path();
            let file_type = entry.file_type().await?;
            if file_type.is_dir() {
                stack.push(path);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }

            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_lowercase();

            let (media_type, mime_type) = match ext.as_str() {
                "jpg" | "jpeg" => ("image", "image/jpeg"),
                "png" => ("image", "image/png"),
                "webp" => ("image", "image/webp"),
                "mp4" => ("video", "video/mp4"),
                "mov" => ("video", "video/quicktime"),
                "mkv" => ("video", "video/x-matroska"),
                "avi" => ("video", "video/x-msvideo"),
                "webm" => ("video", "video/webm"),
                _ => continue,
            };

            if media_type == "image" {
                images_count += 1;
            } else {
                videos_count += 1;
            }

            let filename = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("unknown")
                .to_string();
            let abs_path = path.to_string_lossy().to_string();

            items.push((
                media_type.to_string(),
                filename,
                mime_type.to_string(),
                abs_path,
            ));
        }
    }

    if items.is_empty() {
        return Err(AppError::BadRequest(
            "No supported images or videos found in folder".to_string(),
        ));
    }

    let imported = state.pg.bulk_create_media_and_jobs(user_id, &items).await?;

    Ok((
        StatusCode::ACCEPTED,
        Json(json!({
            "imported_count": imported,
            "images": images_count,
            "videos": videos_count,
            "folder_path": root
        })),
    ))
}

/// GET /api/v1/media/summary
/// Single lightweight endpoint for tracking progress of 7,000+ imported files.
pub async fn get_media_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let summary = state.pg.get_media_summary(user_id).await?;
    Ok(Json(json!({ "summary": summary })))
}

/// GET /api/v1/stats
/// Exact database counts for the Dashboard across all persons, faces, and media files.
pub async fn get_dashboard_stats(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let stats = state.pg.get_dashboard_stats(user_id).await?;
    Ok(Json(json!({ "stats": stats })))
}

#[derive(Debug, Deserialize)]
pub struct MediaListQuery {
    pub status: Option<String>,
    pub media_type: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub cursor: Option<String>,
}

fn parse_media_cursor(raw: Option<&str>) -> Option<(chrono::DateTime<chrono::Utc>, Uuid)> {
    let s = raw?.trim();
    let (ts_str, id_str) = s.split_once('|')?;
    let ts = chrono::DateTime::parse_from_rfc3339(ts_str).ok()?.with_timezone(&chrono::Utc);
    let id = Uuid::parse_str(id_str).ok()?;
    Some((ts, id))
}

/// GET /api/v1/media
pub async fn list_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<MediaListQuery>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let limit = q.limit.unwrap_or(60).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let parsed_cursor = parse_media_cursor(q.cursor.as_deref());

    let media = if parsed_cursor.is_some() || q.offset.is_none() {
        state
            .pg
            .list_media_cursor(
                user_id,
                q.status.as_deref(),
                q.media_type.as_deref(),
                limit,
                parsed_cursor,
            )
            .await?
    } else {
        state
            .pg
            .list_media(user_id, q.status.as_deref(), q.media_type.as_deref(), limit, offset)
            .await?
    };

    let next_cursor = if media.len() as i64 == limit {
        media
            .last()
            .map(|m| format!("{}|{}", m.created_at.to_rfc3339(), m.id))
    } else {
        None
    };

    Ok(Json(json!({ "media": media, "next_cursor": next_cursor })))
}

#[derive(Debug, Deserialize)]
pub struct MediaFileQuery {
    pub user_id: Option<String>,
}

/// GET /api/v1/media/:id/file
/// Streams original image or video (supporting HTTP Range requests for video seeking).
/// Accepts `X-User-Id` header or `?user_id=` query parameter (for <img> / <video> tags).
pub async fn serve_media_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(media_id): Path<Uuid>,
    Query(q): Query<MediaFileQuery>,
    req: Request<Body>,
) -> AppResult<Response> {
    let user_id = if headers.get("x-user-id").is_some() {
        resolve_user(&headers, &state.pg).await?
    } else if let Some(ext_id) = q.user_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        state.pg.ensure_user(ext_id).await?.id
    } else {
        return Err(AppError::BadRequest("Missing X-User-Id or user_id".to_string()));
    };

    let media = state
        .pg
        .get_media(media_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media {media_id} not found")))?;

    let full_path = state.storage.resolve_path(&media.storage_path);
    if !tokio::fs::try_exists(&full_path).await.unwrap_or(false) {
        return Err(AppError::NotFound("Original media file missing on disk".to_string()));
    }

    let svc = ServeFile::new_with_mime(
        &full_path,
        &media.mime_type.parse().unwrap_or(mime::APPLICATION_OCTET_STREAM),
    );
    let resp = svc
        .oneshot(req)
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("ServeFile error: {e}")))?;

    Ok(resp.map(Body::new))
}

/// DELETE /api/v1/media/:id
pub async fn delete_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(media_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let (point_ids, crop_paths, storage_path) = state
        .pg
        .delete_media(media_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media {media_id} not found")))?;

    state.qdrant.delete_points_by_ids(&point_ids).await?;
    for c in crop_paths {
        let _ = state.storage.delete_file(&c).await;
    }
    if state.storage.is_managed_key(&storage_path) {
        let _ = state.storage.delete_file(&storage_path).await;
    }

    Ok(Json(json!({ "deleted_media_id": media_id })))
}

/// POST /api/v1/media/:id/reprocess
pub async fn reprocess_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(media_id): Path<Uuid>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let (point_ids, crop_paths, job_id) = state
        .pg
        .reprocess_media(media_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media {media_id} not found")))?;

    state.qdrant.delete_points_by_ids(&point_ids).await?;
    for c in crop_paths {
        let _ = state.storage.delete_file(&c).await;
    }

    Ok((
        StatusCode::ACCEPTED,
        Json(json!({
            "media_id": media_id,
            "job_id": job_id,
            "status": "pending"
        })),
    ))
}

/// POST /api/v1/media/preview
/// Detects all faces in an uploaded image without saving them to PostgreSQL/Qdrant yet.
/// Returns staged face previews so the user can select which faces to keep and discard the rest.
pub async fn preview_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let mut uploaded: Option<(String, String, Vec<u8>)> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        if field.name() == Some("file") {
            let filename = field.file_name().unwrap_or("upload.jpg").to_string();
            let content_type = field.content_type().unwrap_or("image/jpeg").to_string();
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(format!("Failed reading upload bytes: {e}")))?;
            uploaded = Some((filename, content_type, bytes.to_vec()));
            break;
        }
    }

    let (filename, mime_type, bytes) =
        uploaded.ok_or_else(|| AppError::BadRequest("Missing 'file' multipart field".to_string()))?;

    let (media_type, ext) = classify_media(&filename, &mime_type)?;
    if media_type != "image" {
        return Err(AppError::BadRequest(
            "Interactive review preview is supported for images".to_string(),
        ));
    }

    let (detect_cfg, match_threshold, crowd_mode) = {
        let s = state.settings.read().await;
        (
            DetectConfig {
                conf_threshold: s.face_det_threshold,
                nms_threshold: s.face_nms_threshold,
                min_face_size: s.min_face_size_px,
            },
            s.face_match_threshold,
            s.crowd_recall_mode,
        )
    };

    let ml = Arc::clone(&state.ml);
    let bytes_clone = bytes.clone();
    let faces = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
        let img = load_oriented_image(&bytes_clone)?;
        ml.process_image_with_options(&img, Some(&detect_cfg), crowd_mode)
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))??;

    let staging_id = Uuid::new_v4();
    let raw_storage_key = state
        .storage
        .save_raw_media(user_id, staging_id, &ext, &bytes)
        .await?;

    let mut preview_faces = Vec::with_capacity(faces.len());
    for (idx, face) in faces.iter().enumerate() {
        let preview_path = state
            .storage
            .save_staging_crop(user_id, staging_id, idx, &face.crop_jpeg)
            .await?;

        let matches = state
            .qdrant
            .search_user_faces(user_id, face.embedding.clone(), 1, match_threshold)
            .await?;

        let mut matched_person = None;
        if let Some(best) = matches.first() {
            if let Some(p) = state.pg.get_resolved_person(best.person_id, user_id).await? {
                matched_person = Some(json!({
                    "id": p.id,
                    "name": p.name,
                    "similarity": best.similarity
                }));
            }
        }

        preview_faces.push(json!({
            "index": idx,
            "preview_path": preview_path,
            "bbox": face.bbox,
            "det_confidence": face.confidence,
            "quality_score": face.quality_score,
            "matched_person": matched_person
        }));
    }

    state.staging.write().await.insert(
        staging_id,
        StagedUpload {
            user_id,
            filename: filename.clone(),
            mime_type,
            raw_storage_key,
            faces,
        },
    );

    Ok(Json(json!({
        "staging_id": staging_id,
        "filename": filename,
        "faces": preview_faces
    })))
}

#[derive(Debug, Deserialize)]
pub struct CommitStagedBody {
    pub staging_id: Uuid,
    pub selected_indices: Vec<usize>,
}

/// POST /api/v1/media/commit-staged
/// Saves ONLY the user-selected faces to PostgreSQL + Qdrant and deletes all others.
pub async fn commit_staged_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CommitStagedBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let staged = state
        .staging
        .write()
        .await
        .remove(&body.staging_id)
        .ok_or_else(|| AppError::NotFound("Staged upload not found or already committed".to_string()))?;

    if staged.user_id != user_id {
        return Err(AppError::BadRequest("User mismatch for staged upload".to_string()));
    }

    let selected_set: std::collections::HashSet<usize> = body.selected_indices.into_iter().collect();
    let selected_faces: Vec<(usize, ExtractedFace)> = staged
        .faces
        .into_iter()
        .enumerate()
        .filter(|(idx, _)| selected_set.contains(idx))
        .collect();

    let _ = state.storage.delete_staging_dir(user_id, body.staging_id).await;

    if selected_faces.is_empty() {
        let _ = state.storage.delete_file(&staged.raw_storage_key).await;
        return Ok(Json(json!({
            "saved_faces": 0,
            "discarded": true
        })));
    }

    let match_threshold = state.settings.read().await.face_match_threshold;
    let media = state
        .pg
        .create_completed_media(
            user_id,
            "image",
            &staged.filename,
            &staged.mime_type,
            &staged.raw_storage_key,
            selected_faces.len() as i32,
        )
        .await?;

    let mut saved_persons: Vec<Value> = Vec::with_capacity(selected_faces.len());
    for (orig_idx, face) in selected_faces {
        let matches = state
            .qdrant
            .search_user_faces(user_id, face.embedding.clone(), 1, match_threshold)
            .await?;

        let face_id = Uuid::new_v4();
        let qdrant_point_id = Uuid::new_v4();

        let (person_id, match_similarity) = if let Some(best) = matches.first() {
            let resolved = state
                .pg
                .get_resolved_person(best.person_id, user_id)
                .await?
                .map(|p| p.id)
                .unwrap_or(best.person_id);
            (resolved, Some(best.similarity))
        } else {
            let new_pid = Uuid::new_v4();
            let crop_key = state
                .storage
                .save_face_crop(user_id, new_pid, face_id, &face.crop_jpeg)
                .await?;
            let person = state.pg.create_person_with_id(new_pid, user_id, &crop_key).await?;
            state
                .qdrant
                .upsert_face(qdrant_point_id, user_id, person.id, media.id, face.embedding)
                .await?;
            state
                .pg
                .insert_face(
                    user_id,
                    person.id,
                    media.id,
                    qdrant_point_id,
                    &crop_key,
                    face.bbox,
                    face.confidence,
                    None,
                    None,
                    None,
                    face.quality_score,
                    state.ml.model_version(),
                )
                .await?;
            saved_persons.push(json!({ "index": orig_idx, "person_id": person.id }));
            continue;
        };

        let crop_key = state
            .storage
            .save_face_crop(user_id, person_id, face_id, &face.crop_jpeg)
            .await?;
        state
            .qdrant
            .upsert_face(qdrant_point_id, user_id, person_id, media.id, face.embedding)
            .await?;
        state
            .pg
            .insert_face(
                user_id,
                person_id,
                media.id,
                qdrant_point_id,
                &crop_key,
                face.bbox,
                face.confidence,
                match_similarity,
                None,
                None,
                face.quality_score,
                state.ml.model_version(),
            )
            .await?;
        saved_persons.push(json!({ "index": orig_idx, "person_id": person_id }));
    }

    Ok(Json(json!({
        "media_id": media.id,
        "saved_faces": media.faces_detected,
        "saved_persons": saved_persons,
        "discarded": false
    })))
}

/// DELETE /api/v1/media/staged/:id
/// Discards a staged preview upload without saving anything to DB.
pub async fn discard_staged_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(staging_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    if let Some(staged) = state.staging.write().await.remove(&staging_id) {
        let _ = state.storage.delete_staging_dir(user_id, staging_id).await;
        let _ = state.storage.delete_file(&staged.raw_storage_key).await;
    }
    Ok(Json(json!({ "discarded": true })))
}

fn classify_media(filename: &str, mime_type: &str) -> AppResult<(&'static str, String)> {
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("bin")
        .to_lowercase();

    if mime_type.starts_with("image/") || matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
        return Ok(("image", ext));
    }
    if mime_type.starts_with("video/") || matches!(ext.as_str(), "mp4" | "mov" | "mkv" | "avi" | "webm") {
        return Ok(("video", ext));
    }

    Err(AppError::BadRequest(format!(
        "Unsupported file type: {mime_type} ({filename})"
    )))
}

/// POST /api/v1/media/:id/verify-hash
/// Computes the current SHA-256 hash of the stored media file on disk and compares it against the recorded DB hash.
pub async fn verify_media_hash(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(media_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let media = state
        .pg
        .get_media(media_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media {media_id} not found")))?;

    let current_hash = state
        .storage
        .compute_sha256_file(&media.storage_path)
        .await
        .map_err(|_| AppError::NotFound("Media file missing on disk during integrity check".to_string()))?;

    let (is_match, original_hash, backfilled) = match media.sha256_hash {
        Some(ref orig) => (orig == &current_hash, orig.clone(), false),
        None => {
            // Backfill legacy media rows that were ingested before SHA-256 chain-of-custody was enabled
            let _ = state.pg.set_media_sha256_hash(media.id, &current_hash).await;
            (true, current_hash.clone(), true)
        }
    };

    let verified_at = if is_match {
        Some(state.pg.mark_media_hash_verified(media.id).await?)
    } else {
        None
    };

    Ok(Json(json!({
        "media_id": media.id,
        "match": is_match,
        "original_hash": original_hash,
        "current_hash": current_hash,
        "backfilled": backfilled,
        "verified_at": verified_at
    })))
}

