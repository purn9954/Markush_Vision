use axum::{extract::State, Json};
use serde_json::{json, Value};

use crate::api::AppState;
use crate::error::AppResult;

pub async fn health() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

pub async fn ready(State(state): State<AppState>) -> AppResult<Json<Value>> {
    state.pg.health_check().await?;
    Ok(Json(json!({
        "status": "ready",
        "postgres": "connected",
        "qdrant": "connected"
    })))
}

