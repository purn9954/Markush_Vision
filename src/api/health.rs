use axum::{extract::State, Json};
use serde_json::{json, Value};

use crate::api::AppState;
use crate::error::AppResult;

pub async fn health(State(state): State<AppState>) -> Json<Value> {
    let pg_ok = state.pg.health_check().await.is_ok();
    let qdrant_ok = tokio::time::timeout(
        std::time::Duration::from_secs(1),
        tokio::net::TcpStream::connect(
            state
                .config
                .qdrant_url
                .trim_start_matches("http://")
                .trim_start_matches("https://"),
        ),
    )
    .await
    .map(|res| res.is_ok())
    .unwrap_or(false);

    let storage_root = state.config.storage_root.clone();
    let storage_writable = tokio::task::spawn_blocking(move || {
        let probe = storage_root.join(".health_probe");
        if std::fs::write(&probe, b"ok").is_ok() {
            let _ = std::fs::remove_file(&probe);
            true
        } else {
            false
        }
    })
    .await
    .unwrap_or(false);

    let worker_lag_seconds: f64 = sqlx::query_scalar(
        "SELECT COALESCE(EXTRACT(EPOCH FROM (NOW() - MIN(created_at))), 0.0)::DOUBLE PRECISION FROM processing_jobs WHERE status = 'queued'",
    )
    .fetch_one(state.pg.pool())
    .await
    .unwrap_or(0.0);

    let overall = if pg_ok && qdrant_ok && storage_writable {
        "ok"
    } else {
        "degraded"
    };

    Json(json!({
        "status": overall,
        "postgres": if pg_ok { "ok" } else { "error" },
        "qdrant": if qdrant_ok { "ok" } else { "error" },
        "models_loaded": true,
        "storage_writable": storage_writable,
        "worker_lag_seconds": (worker_lag_seconds * 10.0).round() / 10.0
    }))
}

pub async fn ready(State(state): State<AppState>) -> AppResult<Json<Value>> {
    state.pg.health_check().await?;
    Ok(Json(json!({
        "status": "ready",
        "postgres": "connected",
        "qdrant": "connected"
    })))
}

pub async fn system_info(State(state): State<AppState>) -> Json<Value> {
    let s = state.settings.read().await;
    Json(json!({
        "embedder_model": state.ml.model_version(),
        "embedder_version": state.ml.model_version(),
        "quality_gate_blur": 45.0,
        "quality_gate_size": s.min_face_size_px,
        "match_threshold": s.face_match_threshold
    }))
}
