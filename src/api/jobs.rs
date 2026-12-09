use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::FromRow;
use uuid::Uuid;

use crate::api::{resolve_user, AppState};
use crate::error::{AppError, AppResult};

#[derive(Debug, Deserialize)]
pub struct JobsQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct JobViewRecord {
    pub id: Uuid,
    pub media_id: Uuid,
    pub original_filename: String,
    pub media_type: String,
    pub status: String,
    pub media_status: String,
    pub faces_detected: i32,
    pub attempts: i32,
    pub max_attempts: i32,
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
}

/// GET /api/v1/jobs
pub async fn list_jobs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<JobsQuery>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let status_filter = q
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all");
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let offset = q.offset.unwrap_or(0).max(0);

    let jobs = sqlx::query_as::<_, JobViewRecord>(
        r#"
        SELECT COALESCE(j.id, m.id) AS id,
               m.id AS media_id,
               m.original_filename,
               m.media_type,
               COALESCE(j.status, m.status) AS status,
               m.status AS media_status,
               m.faces_detected,
               COALESCE(j.attempts, 1) AS attempts,
               COALESCE(j.max_attempts, 3) AS max_attempts,
               COALESCE(j.last_error, m.error_message) AS last_error,
               COALESCE(j.created_at, m.created_at) AS created_at,
               j.started_at,
               COALESCE(j.finished_at, CASE WHEN m.status = 'completed' THEN m.updated_at ELSE NULL END) AS finished_at
        FROM media_files m
        LEFT JOIN LATERAL (
            SELECT *
            FROM processing_jobs pj
            WHERE pj.media_id = m.id
            ORDER BY pj.created_at DESC
            LIMIT 1
        ) j ON TRUE
        WHERE m.user_id = $1
          AND ($2::TEXT IS NULL OR COALESCE(j.status, m.status) = $2)
        ORDER BY COALESCE(j.created_at, m.created_at) DESC
        LIMIT $3 OFFSET $4
        "#,
    )
    .bind(user_id)
    .bind(status_filter)
    .bind(limit)
    .bind(offset)
    .fetch_all(state.pg.pool())
    .await?;

    #[derive(Debug, Serialize, FromRow)]
    struct JobCounts {
        pending: i64,
        processing: i64,
        completed: i64,
        failed: i64,
        cancelled: i64,
    }

    let counts = sqlx::query_as::<_, JobCounts>(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE COALESCE(j.status, m.status) = 'pending')::BIGINT AS pending,
            COUNT(*) FILTER (WHERE COALESCE(j.status, m.status) = 'processing')::BIGINT AS processing,
            COUNT(*) FILTER (WHERE COALESCE(j.status, m.status) = 'completed')::BIGINT AS completed,
            COUNT(*) FILTER (WHERE COALESCE(j.status, m.status) = 'failed')::BIGINT AS failed,
            COUNT(*) FILTER (WHERE COALESCE(j.status, m.status) = 'cancelled')::BIGINT AS cancelled
        FROM media_files m
        LEFT JOIN LATERAL (
            SELECT pj.status
            FROM processing_jobs pj
            WHERE pj.media_id = m.id
            ORDER BY pj.created_at DESC
            LIMIT 1
        ) j ON TRUE
        WHERE m.user_id = $1
        "#,
    )
    .bind(user_id)
    .fetch_one(state.pg.pool())
    .await?;

    Ok(Json(json!({
        "jobs": jobs,
        "counts": counts
    })))
}

/// POST /api/v1/jobs/:media_id/retry
pub async fn retry_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(media_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let (point_ids, crop_paths, job_id) = state
        .pg
        .reprocess_media(media_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Media {media_id} not found")))?;

    if !point_ids.is_empty() {
        state.qdrant.delete_points_by_ids(&point_ids).await?;
    }
    for crop in crop_paths {
        let _ = state.storage.delete_file(&crop).await;
    }

    Ok(Json(json!({
        "media_id": media_id,
        "job_id": job_id,
        "status": "pending"
    })))
}

/// POST /api/v1/jobs/:job_id/cancel
pub async fn cancel_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(job_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let media_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        UPDATE processing_jobs
        SET status = 'cancelled',
            last_error = 'Cancelled by user',
            finished_at = NOW()
        WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'processing')
        RETURNING media_id
        "#,
    )
    .bind(job_id)
    .bind(user_id)
    .fetch_optional(state.pg.pool())
    .await?;

    let Some(mid) = media_id else {
        return Err(AppError::NotFound(
            "Active job not found or already finished".to_string(),
        ));
    };

    sqlx::query(
        "UPDATE media_files SET status = 'failed', error_message = 'Cancelled by user', updated_at = NOW() WHERE id = $1 AND user_id = $2",
    )
    .bind(mid)
    .bind(user_id)
    .execute(state.pg.pool())
    .await?;

    Ok(Json(json!({
        "job_id": job_id,
        "status": "cancelled"
    })))
}

/// POST /api/v1/jobs/retry-all-failed
pub async fn retry_all_failed(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let media_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT media_id FROM processing_jobs WHERE user_id = $1 AND status IN ('failed', 'cancelled')",
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let mut requeued = 0usize;
    for mid in media_ids {
        if let Some((point_ids, crop_paths, _)) =
            state.pg.reprocess_media(mid, user_id).await?
        {
            if !point_ids.is_empty() {
                let _ = state.qdrant.delete_points_by_ids(&point_ids).await;
            }
            for crop in crop_paths {
                let _ = state.storage.delete_file(&crop).await;
            }
            requeued += 1;
        }
    }

    Ok(Json(json!({ "requeued_count": requeued })))
}
