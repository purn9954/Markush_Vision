use std::path::Path;
use std::sync::Arc;

use axum::{
    extract::{Multipart, State},
    http::HeaderMap,
    Json,
};
use serde_json::{json, Value};

use crate::api::{resolve_user, AppState};
use crate::error::{AppError, AppResult};
use crate::ml::detector::DetectConfig;
use crate::ml::exif::load_oriented_image;
use crate::ml::{ExtractedFace, PipelineOptions};
use crate::video::{process_video_streaming, TrackObservation};

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn is_video_upload(filename: &str, content_type: Option<&str>) -> bool {
    if let Some(ct) = content_type {
        if ct.to_lowercase().starts_with("video/") {
            return true;
        }
    }
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    matches!(ext.as_str(), "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v")
}

/// POST /api/v1/search/face
/// Upload a query image or video; detects faces (with sharpest-track deduplication for videos)
/// and searches the Qdrant vector index for matching person profiles.
pub async fn search_by_face(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let mut file_bytes: Option<Vec<u8>> = None;
    let mut filename = String::from("query.jpg");
    let mut content_type: Option<String> = None;
    let mut is_live_mode = false;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        match field.name() {
            Some("file") => {
                if let Some(name) = field.file_name() {
                    filename = name.to_string();
                }
                if let Some(ct) = field.content_type() {
                    content_type = Some(ct.to_string());
                }
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Failed reading file: {e}")))?;
                file_bytes = Some(bytes.to_vec());
            }
            Some("live_mode") => {
                let txt = field.text().await.unwrap_or_default();
                is_live_mode = txt.trim().eq_ignore_ascii_case("true") || txt.trim() == "1";
            }
            _ => {}
        }
    }

    let bytes = file_bytes
        .ok_or_else(|| AppError::BadRequest("Missing 'file' multipart field".to_string()))?;

    let (detect_cfg, match_threshold, sample_fps, dedup_threshold, crowd_mode) = {
        let s = state.settings.read().await;
        (
            DetectConfig {
                conf_threshold: s.face_det_threshold,
                nms_threshold: s.face_nms_threshold,
                min_face_size: s.min_face_size_px,
            },
            s.face_match_threshold,
            s.video_sample_fps,
            s.video_intra_dedup_threshold,
            s.crowd_recall_mode,
        )
    };

    let is_video = is_video_upload(&filename, content_type.as_deref());

    struct QueryFaceItem {
        face: ExtractedFace,
        frame_timestamp_ms: Option<i64>,
        observations: Vec<TrackObservation>,
    }

    let mut frames_analyzed = 1usize;
    let mut frame_dims: Option<(u32, u32)> = None;
    let items: Vec<QueryFaceItem> = if is_video {
        let ext = Path::new(&filename)
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("mp4");

        let mut temp_video = tempfile::Builder::new()
            .suffix(&format!(".{ext}"))
            .tempfile()
            .map_err(|e| AppError::Video(format!("Failed to create temp video file: {e}")))?;
        std::io::Write::write_all(&mut temp_video, &bytes)?;

        let stream_res = process_video_streaming(
            temp_video.path(),
            sample_fps,
            Arc::clone(&state.ml),
            detect_cfg,
            dedup_threshold,
            PipelineOptions {
                crowd_mode,
                is_live_mode,
            },
            is_live_mode,
        )
        .await?;
        frames_analyzed = stream_res.frames_analyzed;
        frame_dims = stream_res.frame_dims;

        stream_res
            .tracks
            .into_iter()
            .map(|t| {
                let mean_emb = t.track_mean_embedding();
                let mut best_face = t.best_face;
                best_face.embedding = mean_emb;
                QueryFaceItem {
                    face: best_face,
                    frame_timestamp_ms: Some(t.best_timestamp_ms),
                    observations: t.observations,
                }
            })
            .collect()
    } else {
        let ml = Arc::clone(&state.ml);
        let opts = PipelineOptions {
            crowd_mode,
            is_live_mode,
        };
        let (w, h, extracted) =
            tokio::task::spawn_blocking(move || -> AppResult<(u32, u32, Vec<ExtractedFace>)> {
                let img = load_oriented_image(&bytes)?;
                let (w, h) = (img.width(), img.height());
                let found = ml.process_image_full(&img, Some(&detect_cfg), opts)?;
                Ok((w, h, found))
            })
            .await
            .map_err(|e| AppError::Internal(e.into()))??;
        frame_dims = Some((w, h));

        extracted
            .into_iter()
            .map(|face| QueryFaceItem {
                face,
                frame_timestamp_ms: None,
                observations: Vec::new(),
            })
            .collect()
    };

    let mut results = Vec::with_capacity(items.len());
    for item in items {
        let crop_data_url = format!(
            "data:image/jpeg;base64,{}",
            encode_base64(&item.face.crop_jpeg)
        );
        let matches = state
            .qdrant
            .search_user_faces(
                user_id,
                item.face.embedding,
                5,
                match_threshold,
            )
            .await?;

        let mut matched_persons = Vec::new();
        for m in matches {
            if let Some(person) = state.pg.get_resolved_person(m.person_id, user_id).await? {
                matched_persons.push(json!({
                    "similarity": m.similarity,
                    "person": person
                }));
            }
        }

        results.push(json!({
            "bbox": item.face.bbox,
            "person_bbox": item.face.person_bbox,
            "det_confidence": item.face.confidence,
            "quality_score": item.face.quality_score,
            "blur_score": item.face.blur_score,
            "liveness_score": item.face.liveness_score,
            "frame_timestamp_ms": item.frame_timestamp_ms,
            "observations": item.observations,
            "crop_data_url": crop_data_url,
            "matches": matched_persons
        }));
    }

    Ok(Json(json!({
        "media_type": if is_video { "video" } else { "image" },
        "frames_analyzed": frames_analyzed,
        "frame_width": frame_dims.map(|d| d.0),
        "frame_height": frame_dims.map(|d| d.1),
        "faces": results
    })))
}

fn cosine_sim(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom > 0.0 { (dot / denom).clamp(-1.0, 1.0) } else { 0.0 }
}

/// POST /api/v1/search/compare
/// 1:1 / N:M Face Verification: compare one or multiple uploaded photos and/or existing person profiles
/// on Side A and Side B without indexing anything into PostgreSQL or Qdrant.
pub async fn compare_faces(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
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

    let mut files_a: Vec<(String, Vec<u8>)> = Vec::new();
    let mut files_b: Vec<(String, Vec<u8>)> = Vec::new();
    let mut person_ids_a: Vec<uuid::Uuid> = Vec::new();
    let mut person_ids_b: Vec<uuid::Uuid> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        let fname = field.file_name().map(|s| s.to_string());
        match field.name() {
            Some("file_a") | Some("files_a") => {
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Failed reading file_a: {e}")))?;
                if !bytes.is_empty() {
                    let label = fname.unwrap_or_else(|| format!("Photo A{}", files_a.len() + 1));
                    files_a.push((label, bytes.to_vec()));
                }
            }
            Some("file_b") | Some("files_b") => {
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Failed reading file_b: {e}")))?;
                if !bytes.is_empty() {
                    let label = fname.unwrap_or_else(|| format!("Photo B{}", files_b.len() + 1));
                    files_b.push((label, bytes.to_vec()));
                }
            }
            Some("person_id_a") | Some("person_ids_a") => {
                let txt = field.text().await.unwrap_or_default();
                for part in txt.split(',') {
                    if let Ok(uid) = uuid::Uuid::parse_str(part.trim()) {
                        if !person_ids_a.contains(&uid) {
                            person_ids_a.push(uid);
                        }
                    }
                }
            }
            Some("person_id_b") | Some("person_ids_b") => {
                let txt = field.text().await.unwrap_or_default();
                for part in txt.split(',') {
                    if let Ok(uid) = uuid::Uuid::parse_str(part.trim()) {
                        if !person_ids_b.contains(&uid) {
                            person_ids_b.push(uid);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    struct CompareSideFace {
        label: String,
        source_kind: &'static str,
        source_index: usize,
        source_name: String,
        crop_url: String,
        det_confidence: f32,
        quality_score: f32,
        bbox: [f32; 4],
        image_width: u32,
        image_height: u32,
        embedding: Vec<f32>,
    }

    async fn resolve_side(
        state: &AppState,
        user_id: uuid::Uuid,
        detect_cfg: DetectConfig,
        crowd_mode: bool,
        files: Vec<(String, Vec<u8>)>,
        person_ids: Vec<uuid::Uuid>,
        side_label: &str,
    ) -> AppResult<Vec<CompareSideFace>> {
        if files.is_empty() && person_ids.is_empty() {
            return Err(AppError::BadRequest(format!(
                "Missing image or person for Side {side_label}"
            )));
        }

        let mut out = Vec::new();

        for (file_idx, (filename, bytes)) in files.into_iter().enumerate() {
            let ml = Arc::clone(&state.ml);
            let cfg_clone = detect_cfg.clone();
            let (w, h, faces) =
                tokio::task::spawn_blocking(move || -> AppResult<(u32, u32, Vec<ExtractedFace>)> {
                    let img = load_oriented_image(&bytes)?;
                    let (w, h) = (img.width(), img.height());
                    let found = ml.process_image_with_options(&img, Some(&cfg_clone), crowd_mode)?;
                    Ok((w, h, found))
                })
                .await
                .map_err(|e| AppError::Ml(format!("Task join error: {e}")))??;

            for (face_idx, f) in faces.into_iter().enumerate() {
                out.push(CompareSideFace {
                    label: format!("{side_label}{}-F{}", file_idx + 1, face_idx + 1),
                    source_kind: "file",
                    source_index: file_idx,
                    source_name: filename.clone(),
                    crop_url: format!("data:image/jpeg;base64,{}", encode_base64(&f.crop_jpeg)),
                    det_confidence: f.confidence,
                    quality_score: f.quality_score,
                    bbox: f.bbox,
                    image_width: w,
                    image_height: h,
                    embedding: f.embedding,
                });
            }
        }

        for (p_idx, pid) in person_ids.into_iter().enumerate() {
            let person = state
                .pg
                .get_resolved_person(pid, user_id)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("Person {pid} not found")))?;
            let faces = state.pg.list_faces_for_person(person.id, user_id, 1, 0).await?;
            let face = faces.first().ok_or_else(|| {
                AppError::BadRequest(format!("Person {} has no indexed face embedding", person.id))
            })?;
            let map = state
                .qdrant
                .get_vectors_by_ids(&[face.qdrant_point_id])
                .await?;
            let emb = map
                .get(&face.qdrant_point_id)
                .cloned()
                .ok_or_else(|| AppError::NotFound("Embedding not found in Qdrant".to_string()))?;

            let pname = person
                .name
                .unwrap_or_else(|| format!("Person {}", person.id));
            out.push(CompareSideFace {
                label: pname.clone(),
                source_kind: "person",
                source_index: p_idx,
                source_name: pname,
                crop_url: format!("/storage/{}", person.primary_face_path),
                det_confidence: face.det_confidence,
                quality_score: face.quality_score,
                bbox: [face.bbox_x1, face.bbox_y1, face.bbox_x2, face.bbox_y2],
                image_width: 0,
                image_height: 0,
                embedding: emb,
            });
        }

        Ok(out)
    }

    let faces_a = resolve_side(
        &state,
        user_id,
        detect_cfg.clone(),
        crowd_mode,
        files_a,
        person_ids_a,
        "A",
    )
    .await?;
    let faces_b = resolve_side(
        &state,
        user_id,
        detect_cfg,
        crowd_mode,
        files_b,
        person_ids_b,
        "B",
    )
    .await?;

    if faces_a.is_empty() || faces_b.is_empty() {
        return Err(AppError::BadRequest(
            "No faces detected in one or both inputs".to_string(),
        ));
    }

    let mut pairs = Vec::new();
    for (ia, fa) in faces_a.iter().enumerate() {
        for (ib, fb) in faces_b.iter().enumerate() {
            let sim = cosine_sim(&fa.embedding, &fb.embedding);
            pairs.push(json!({
                "index_a": ia,
                "index_b": ib,
                "similarity": sim,
                "is_match": sim >= match_threshold
            }));
        }
    }
    pairs.sort_by(|x, y| {
        let sx = x["similarity"].as_f64().unwrap_or(0.0);
        let sy = y["similarity"].as_f64().unwrap_or(0.0);
        sy.total_cmp(&sx)
    });

    let serialize_faces = |list: &[CompareSideFace]| -> Vec<Value> {
        list.iter()
            .enumerate()
            .map(|(i, f)| {
                json!({
                    "index": i,
                    "label": f.label,
                    "source_kind": f.source_kind,
                    "source_index": f.source_index,
                    "source_name": f.source_name,
                    "crop_url": f.crop_url,
                    "det_confidence": f.det_confidence,
                    "quality_score": f.quality_score,
                    "bbox": f.bbox,
                    "image_width": f.image_width,
                    "image_height": f.image_height
                })
            })
            .collect()
    };

    Ok(Json(json!({
        "faces_a": serialize_faces(&faces_a),
        "faces_b": serialize_faces(&faces_b),
        "pairs": pairs,
        "threshold": match_threshold
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encode_base64_and_video_detection() {
        assert_eq!(encode_base64(b"hello"), "aGVsbG8=");
        assert_eq!(encode_base64(b"hi"), "aGk=");
        assert!(is_video_upload("clip.mp4", None));
        assert!(is_video_upload("blob", Some("video/webm")));
        assert!(!is_video_upload("photo.jpg", Some("image/jpeg")));
    }
}
