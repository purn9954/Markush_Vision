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
use crate::ml::exif::{load_oriented_image, open_oriented_image};
use crate::ml::ExtractedFace;
use crate::video::{extract_frame_paths, upsert_best_video_track, VideoFaceTrack};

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

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        if field.name() == Some("file") {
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
            break;
        }
    }

    let bytes = file_bytes
        .ok_or_else(|| AppError::BadRequest("Missing 'file' multipart field".to_string()))?;

    let (detect_cfg, match_threshold, sample_fps, dedup_threshold) = {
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
        )
    };

    let is_video = is_video_upload(&filename, content_type.as_deref());

    struct QueryFaceItem {
        face: ExtractedFace,
        frame_timestamp_ms: Option<i64>,
    }

    let mut frames_analyzed = 1usize;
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

        let (_frame_dir, frame_paths) =
            extract_frame_paths(temp_video.path(), sample_fps).await?;
        frames_analyzed = frame_paths.len();

        let mut tracks: Vec<VideoFaceTrack> = Vec::new();
        for (ts, frame_path) in frame_paths {
            let ml = Arc::clone(&state.ml);
            let fp_clone = frame_path.clone();
            let faces = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
                let img = open_oriented_image(&fp_clone)?;
                ml.process_image_with_config(&img, Some(&detect_cfg))
            })
            .await
            .map_err(|e| AppError::Internal(e.into()))??;

            for face in faces {
                upsert_best_video_track(&mut tracks, face, ts, &frame_path, dedup_threshold);
            }
        }

        tracks
            .into_iter()
            .map(|t| QueryFaceItem {
                face: t.best_face,
                frame_timestamp_ms: Some(t.best_timestamp_ms),
            })
            .collect()
    } else {
        let ml = Arc::clone(&state.ml);
        let extracted = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
            let img = load_oriented_image(&bytes)?;
            ml.process_image_with_config(&img, Some(&detect_cfg))
        })
        .await
        .map_err(|e| AppError::Internal(e.into()))??;

        extracted
            .into_iter()
            .map(|face| QueryFaceItem {
                face,
                frame_timestamp_ms: None,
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
            "det_confidence": item.face.confidence,
            "quality_score": item.face.quality_score,
            "frame_timestamp_ms": item.frame_timestamp_ms,
            "crop_data_url": crop_data_url,
            "matches": matched_persons
        }));
    }

    Ok(Json(json!({
        "media_type": if is_video { "video" } else { "image" },
        "frames_analyzed": frames_analyzed,
        "faces": results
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
