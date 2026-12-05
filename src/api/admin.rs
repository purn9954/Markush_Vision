use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::api::AppState;
use crate::config::AppConfig;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeSettings {
    pub face_det_threshold: f32,
    pub face_nms_threshold: f32,
    pub face_match_threshold: f32,
    pub min_face_size_px: u32,
    pub video_sample_fps: f32,
    pub video_intra_dedup_threshold: f32,
    pub worker_concurrency: usize,
    pub max_upload_size_mb: usize,
}

impl From<&AppConfig> for RuntimeSettings {
    fn from(cfg: &AppConfig) -> Self {
        Self {
            face_det_threshold: cfg.face_det_threshold,
            face_nms_threshold: cfg.face_nms_threshold,
            face_match_threshold: cfg.face_match_threshold,
            min_face_size_px: cfg.min_face_size_px,
            video_sample_fps: cfg.video_sample_fps,
            video_intra_dedup_threshold: cfg.video_intra_dedup_threshold,
            worker_concurrency: cfg.worker_concurrency,
            max_upload_size_mb: cfg.max_upload_size_bytes / (1024 * 1024),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct UpdateSettingsBody {
    pub face_det_threshold: Option<f32>,
    pub face_nms_threshold: Option<f32>,
    pub face_match_threshold: Option<f32>,
    pub min_face_size_px: Option<u32>,
    pub video_sample_fps: Option<f32>,
    pub video_intra_dedup_threshold: Option<f32>,
}

#[derive(Debug, Deserialize)]
pub struct ResetAllBody {
    pub confirm: String,
}

/// GET /api/v1/settings
pub async fn get_settings(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let settings = state.settings.read().await.clone();
    Ok(Json(json!({ "settings": settings })))
}

/// PATCH /api/v1/settings
pub async fn update_settings(
    State(state): State<AppState>,
    Json(body): Json<UpdateSettingsBody>,
) -> AppResult<Json<Value>> {
    let mut settings = state.settings.write().await;

    if let Some(v) = body.face_det_threshold {
        settings.face_det_threshold = v.clamp(0.1, 0.99);
    }
    if let Some(v) = body.face_nms_threshold {
        settings.face_nms_threshold = v.clamp(0.1, 0.99);
    }
    if let Some(v) = body.face_match_threshold {
        settings.face_match_threshold = v.clamp(0.1, 0.99);
    }
    if let Some(v) = body.min_face_size_px {
        settings.min_face_size_px = v.clamp(8, 512);
    }
    if let Some(v) = body.video_sample_fps {
        settings.video_sample_fps = v.clamp(0.1, 30.0);
    }
    if let Some(v) = body.video_intra_dedup_threshold {
        settings.video_intra_dedup_threshold = v.clamp(0.1, 0.99);
    }

    Ok(Json(json!({ "settings": settings.clone() })))
}

/// DELETE /api/v1/admin/reset-all
/// Wipes PostgreSQL tables, Qdrant collection, and all stored images/videos/crops.
pub async fn reset_all_data(
    State(state): State<AppState>,
    Json(body): Json<ResetAllBody>,
) -> AppResult<Json<Value>> {
    if body.confirm.trim() != "DELETE ALL DATA" {
        return Err(AppError::BadRequest(
            "Confirmation must equal 'DELETE ALL DATA'".to_string(),
        ));
    }

    tracing::warn!("Executing full database, Qdrant, and storage wipe");
    state.pg.reset_all().await?;
    state.qdrant.reset_collection().await?;
    state.storage.wipe_all().await?;

    Ok(Json(json!({
        "status": "wiped",
        "message": "All users, persons, faces, media files, Qdrant vectors, and stored crops deleted."
    })))
}

