use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::api::{resolve_user, AppState};
use crate::cctv::{CameraRecord, WatchlistRecord};
use crate::error::{AppError, AppResult};

#[derive(Debug, Deserialize)]
pub struct CreateCameraBody {
    pub name: String,
    pub rtsp_url: String,
    pub hls_url: Option<String>,
    pub watchlist_id: Option<Uuid>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct ToggleCameraBody {
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateWatchlistBody {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct AddWatchlistMemberBody {
    pub person_id: Uuid,
}

/// GET /api/v1/cameras
pub async fn list_cameras(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let cameras: Vec<CameraRecord> = sqlx::query_as(
        "SELECT id, user_id, rtsp_url, name, hls_url, watchlist_id, is_active, created_at, updated_at FROM cameras WHERE user_id = $1 ORDER BY created_at DESC",
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    Ok(Json(json!({ "cameras": cameras })))
}

/// POST /api/v1/cameras
pub async fn create_camera(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateCameraBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let name = body.name.trim();
    let rtsp_url = body.rtsp_url.trim();
    if name.is_empty() || rtsp_url.is_empty() {
        return Err(AppError::BadRequest("Camera name and rtsp_url are required".to_string()));
    }

    let id = Uuid::new_v4();
    let is_active = body.is_active.unwrap_or(false);
    let cam: CameraRecord = sqlx::query_as(
        r#"
        INSERT INTO cameras (id, user_id, rtsp_url, name, hls_url, watchlist_id, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, user_id, rtsp_url, name, hls_url, watchlist_id, is_active, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(user_id)
    .bind(rtsp_url)
    .bind(name)
    .bind(body.hls_url.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(body.watchlist_id)
    .bind(is_active)
    .fetch_one(state.pg.pool())
    .await?;

    state.cctv.sync_active_cameras().await;
    Ok((StatusCode::CREATED, Json(json!({ "camera": cam }))))
}

/// PATCH /api/v1/cameras/:id/toggle
pub async fn toggle_camera(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(camera_id): Path<Uuid>,
    Json(body): Json<ToggleCameraBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let cam: CameraRecord = sqlx::query_as(
        r#"
        UPDATE cameras
        SET is_active = $3, updated_at = NOW()
        WHERE id = $1 AND user_id = $2
        RETURNING id, user_id, rtsp_url, name, hls_url, watchlist_id, is_active, created_at, updated_at
        "#,
    )
    .bind(camera_id)
    .bind(user_id)
    .bind(body.is_active)
    .fetch_optional(state.pg.pool())
    .await?
    .ok_or_else(|| AppError::NotFound(format!("Camera {camera_id} not found")))?;

    state.cctv.sync_active_cameras().await;
    Ok(Json(json!({ "camera": cam })))
}

/// DELETE /api/v1/cameras/:id
pub async fn delete_camera(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(camera_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let res = sqlx::query("DELETE FROM cameras WHERE id = $1 AND user_id = $2")
        .bind(camera_id)
        .bind(user_id)
        .execute(state.pg.pool())
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("Camera {camera_id} not found")));
    }
    state.cctv.stop_camera(camera_id).await;
    Ok(Json(json!({ "deleted": camera_id })))
}

/// GET /api/v1/cameras/:id/snapshot
/// Serves the latest in-memory JPEG frame captured from the RTSP stream.
pub async fn get_camera_snapshot(
    State(state): State<AppState>,
    Path(camera_id): Path<Uuid>,
) -> AppResult<Response> {
    let bytes = state
        .cctv
        .get_snapshot(camera_id)
        .await
        .ok_or_else(|| AppError::NotFound("No live frame captured yet for this camera".to_string()))?;

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(bytes))
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Snapshot response error: {e}")))
}

/// GET /api/v1/watchlists
pub async fn list_watchlists(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let lists: Vec<WatchlistRecord> = sqlx::query_as(
        "SELECT id, user_id, name, created_at FROM watchlists WHERE user_id = $1 ORDER BY created_at DESC",
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let mut out = Vec::with_capacity(lists.len());
    for wl in lists {
        let members: Vec<(Uuid, Option<String>, String)> = sqlx::query_as(
            r#"
            SELECT p.id, p.name, p.primary_face_path
            FROM watchlist_members wm
            JOIN persons p ON p.id = wm.person_id
            WHERE wm.watchlist_id = $1
            ORDER BY wm.added_at DESC
            "#,
        )
        .bind(wl.id)
        .fetch_all(state.pg.pool())
        .await?;

        let member_json: Vec<Value> = members
            .into_iter()
            .map(|(pid, pname, face_path)| {
                json!({
                    "person_id": pid,
                    "name": pname,
                    "primary_face_path": face_path
                })
            })
            .collect();

        out.push(json!({
            "id": wl.id,
            "name": wl.name,
            "created_at": wl.created_at,
            "members": member_json
        }));
    }

    Ok(Json(json!({ "watchlists": out })))
}

/// POST /api/v1/watchlists
pub async fn create_watchlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateWatchlistBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("Watchlist name is required".to_string()));
    }
    let wl: WatchlistRecord = sqlx::query_as(
        "INSERT INTO watchlists (id, user_id, name) VALUES ($1, $2, $3) RETURNING id, user_id, name, created_at",
    )
    .bind(Uuid::new_v4())
    .bind(user_id)
    .bind(name)
    .fetch_one(state.pg.pool())
    .await?;

    Ok((StatusCode::CREATED, Json(json!({ "watchlist": wl }))))
}

/// POST /api/v1/watchlists/:id/members
pub async fn add_watchlist_member(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(watchlist_id): Path<Uuid>,
    Json(body): Json<AddWatchlistMemberBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let owns: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM watchlists WHERE id = $1 AND user_id = $2",
    )
    .bind(watchlist_id)
    .bind(user_id)
    .fetch_optional(state.pg.pool())
    .await?;
    if owns.is_none() {
        return Err(AppError::NotFound(format!("Watchlist {watchlist_id} not found")));
    }

    sqlx::query(
        "INSERT INTO watchlist_members (watchlist_id, person_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    )
    .bind(watchlist_id)
    .bind(body.person_id)
    .execute(state.pg.pool())
    .await?;

    Ok(Json(json!({ "added": true, "watchlist_id": watchlist_id, "person_id": body.person_id })))
}

/// DELETE /api/v1/watchlists/:id/members/:person_id
pub async fn remove_watchlist_member(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((watchlist_id, person_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let owns: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM watchlists WHERE id = $1 AND user_id = $2",
    )
    .bind(watchlist_id)
    .bind(user_id)
    .fetch_optional(state.pg.pool())
    .await?;
    if owns.is_none() {
        return Err(AppError::NotFound("Watchlist not found".to_string()));
    }
    sqlx::query("DELETE FROM watchlist_members WHERE watchlist_id = $1 AND person_id = $2")
        .bind(watchlist_id)
        .bind(person_id)
        .execute(state.pg.pool())
        .await?;
    Ok(Json(json!({ "removed": true })))
}

/// DELETE /api/v1/watchlists/:id
pub async fn delete_watchlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(watchlist_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    sqlx::query("DELETE FROM watchlists WHERE id = $1 AND user_id = $2")
        .bind(watchlist_id)
        .bind(user_id)
        .execute(state.pg.pool())
        .await?;
    Ok(Json(json!({ "deleted": watchlist_id })))
}
