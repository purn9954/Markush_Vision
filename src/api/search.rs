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
use crate::ml::ExtractedFace;

/// POST /api/v1/search/face
/// Upload a query image; detects faces and searches the 1M+ Qdrant vector index
/// for matching person profiles belonging to the authenticated user.
pub async fn search_by_face(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let mut image_bytes: Option<Vec<u8>> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        if field.name() == Some("file") {
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(format!("Failed reading file: {e}")))?;
            image_bytes = Some(bytes.to_vec());
            break;
        }
    }

    let bytes = image_bytes
        .ok_or_else(|| AppError::BadRequest("Missing 'file' multipart field".to_string()))?;

    let (detect_cfg, match_threshold) = {
        let s = state.settings.read().await;
        (
            DetectConfig {
                conf_threshold: s.face_det_threshold,
                nms_threshold: s.face_nms_threshold,
                min_face_size: s.min_face_size_px,
            },
            s.face_match_threshold,
        )
    };

    let ml = Arc::clone(&state.ml);
    let extracted = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
        let img = load_oriented_image(&bytes)?;
        ml.process_image_with_config(&img, Some(&detect_cfg))
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))??;

    let mut results = Vec::with_capacity(extracted.len());
    for face in extracted {
        let matches = state
            .qdrant
            .search_user_faces(
                user_id,
                face.embedding,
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
            "bbox": face.bbox,
            "det_confidence": face.confidence,
            "matches": matched_persons
        }));
    }

    Ok(Json(json!({ "faces": results })))
}

