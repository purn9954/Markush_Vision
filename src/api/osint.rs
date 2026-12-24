use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::api::{resolve_user, AppState};
use crate::error::{AppError, AppResult};
use crate::osint::{
    compute_content_hash, detect_platform_from_url, run_python_collector, run_python_live_search,
    validate_public_url_dns, CollectionTask,
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct OsintInvestigationRow {
    pub id: Uuid,
    pub user_id: Uuid,
    pub title: String,
    pub description: Option<String>,
    pub mode: String,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateInvestigationReq {
    pub title: String,
    pub description: Option<String>,
    pub mode: String,
    pub inputs: Option<Vec<InvestigationInputReq>>,
    pub consent: Option<ConsentRecordReq>,
}

#[derive(Debug, Deserialize)]
pub struct InvestigationInputReq {
    pub input_type: String,
    pub input_value: String,
}

#[derive(Debug, Deserialize)]
pub struct ConsentRecordReq {
    pub subject_name: String,
    pub consent_granted: bool,
    pub authorization_reference: Option<String>,
    pub granted_by: Option<String>,
    pub notes: Option<String>,
}

pub async fn create_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateInvestigationReq>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let title = req.title.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Investigation title is required".to_string()));
    }
    if req.mode != "authorized_verification" && req.mode != "public_osint" {
        return Err(AppError::BadRequest(
            "mode must be 'authorized_verification' or 'public_osint'".to_string(),
        ));
    }

    if req.mode == "authorized_verification" {
        let granted = req.consent.as_ref().map(|c| c.consent_granted).unwrap_or(false);
        if !granted {
            return Err(AppError::BadRequest(
                "Authorized Identity Verification requires an explicit consent record (consent_granted=true)".to_string(),
            ));
        }
    }

    let pool = state.pg.pool();
    let inv: OsintInvestigationRow = sqlx::query_as(
        r#"
        INSERT INTO osint_investigations (user_id, title, description, mode)
        VALUES ($1, $2, $3, $4)
        RETURNING id, user_id, title, description, mode, status, created_at, updated_at
        "#,
    )
    .bind(user_id)
    .bind(title)
    .bind(req.description.as_deref())
    .bind(&req.mode)
    .fetch_one(pool)
    .await?;

    if let Some(consent) = req.consent {
        sqlx::query(
            r#"
            INSERT INTO osint_consent_records
                (investigation_id, subject_name, consent_granted, authorization_reference, granted_by, granted_at, notes)
            VALUES ($1, $2, $3, $4, $5, CASE WHEN $3 THEN NOW() ELSE NULL END, $6)
            "#,
        )
        .bind(inv.id)
        .bind(consent.subject_name)
        .bind(consent.consent_granted)
        .bind(consent.authorization_reference)
        .bind(consent.granted_by)
        .bind(consent.notes)
        .execute(pool)
        .await?;
    }

    if let Some(inputs) = req.inputs {
        for inp in inputs {
            let val = inp.input_value.trim();
            if val.is_empty() {
                continue;
            }
            sqlx::query(
                r#"
                INSERT INTO osint_investigation_inputs (investigation_id, input_type, input_value)
                VALUES ($1, $2, $3)
                "#,
            )
            .bind(inv.id)
            .bind(&inp.input_type)
            .bind(val)
            .execute(pool)
            .await?;
        }
    }

    Ok(Json(json!({ "investigation": inv })))
}

pub async fn list_investigations(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let rows: Vec<OsintInvestigationRow> = sqlx::query_as(
        r#"
        SELECT id, user_id, title, description, mode, status, created_at, updated_at
        FROM osint_investigations
        WHERE user_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    Ok(Json(json!({ "investigations": rows })))
}

pub async fn get_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let pool = state.pg.pool();

    let inv: OsintInvestigationRow = sqlx::query_as(
        r#"
        SELECT id, user_id, title, description, mode, status, created_at, updated_at
        FROM osint_investigations
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("OSINT investigation not found".to_string()))?;

    let inputs: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', id, 'input_type', input_type, 'input_value', input_value, 'created_at', created_at) FROM osint_investigation_inputs WHERE investigation_id = $1 ORDER BY created_at ASC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;

    let sources: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', id, 'platform', platform, 'source_url', source_url, 'username', username, 'source_type', source_type, 'authorization_status', authorization_status, 'validation_status', validation_status, 'created_at', created_at) FROM osint_sources WHERE investigation_id = $1 ORDER BY created_at DESC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;

    let jobs: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', id, 'status', status, 'current_platform', current_platform, 'current_source', current_source, 'total_sources', total_sources, 'processed_sources', processed_sources, 'records_collected', records_collected, 'error_count', error_count, 'created_at', created_at, 'completed_at', completed_at) FROM osint_collection_jobs WHERE investigation_id = $1 ORDER BY created_at DESC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;

    Ok(Json(json!({
        "investigation": inv,
        "inputs": inputs,
        "sources": sources,
        "jobs": jobs
    })))
}

pub async fn delete_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let res = sqlx::query("DELETE FROM osint_investigations WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(state.pg.pool())
        .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("OSINT investigation not found".to_string()));
    }

    Ok(Json(json!({ "deleted": true, "id": id })))
}

#[derive(Debug, Deserialize)]
pub struct AddSourceReq {
    pub source_url: String,
    pub platform: Option<String>,
    pub username: Option<String>,
    pub source_type: Option<String>,
}

pub async fn add_source(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(req): Json<AddSourceReq>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let pool = state.pg.pool();

    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM osint_investigations WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    if exists.is_none() {
        return Err(AppError::NotFound("OSINT investigation not found".to_string()));
    }

    let validated_url = validate_public_url_dns(&req.source_url)
        .await
        .map_err(AppError::BadRequest)?;
    let platform = req
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| detect_platform_from_url(&validated_url));
    let source_type = req.source_type.as_deref().unwrap_or("public_profile");

    let source_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO osint_sources (investigation_id, platform, source_url, username, source_type, authorization_status, validation_status)
        VALUES ($1, $2, $3, $4, $5, 'permitted', 'valid')
        ON CONFLICT (investigation_id, source_url) DO UPDATE SET platform = EXCLUDED.platform
        RETURNING id
        "#,
    )
    .bind(id)
    .bind(platform)
    .bind(&validated_url)
    .bind(req.username.as_deref())
    .bind(source_type)
    .fetch_one(pool)
    .await?;

    Ok(Json(json!({
        "source": {
            "id": source_id,
            "investigation_id": id,
            "platform": platform,
            "source_url": validated_url,
            "username": req.username,
            "source_type": source_type,
            "validation_status": "valid"
        }
    })))
}

pub async fn get_results(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let pool = state.pg.pool();

    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM osint_investigations WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    if exists.is_none() {
        return Err(AppError::NotFound("OSINT investigation not found".to_string()));
    }

    let records: Vec<Value> = sqlx::query_scalar(
        r#"
        SELECT jsonb_build_object(
            'record_id', id,
            'investigation_id', investigation_id,
            'platform', platform,
            'source_type', source_type,
            'source_url', source_url,
            'username', username,
            'display_name', display_name,
            'title', title,
            'description', description,
            'published_at', published_at,
            'collected_at', collected_at,
            'collection_method', collection_method,
            'authorization_status', authorization_status,
            'metadata', metadata
        )
        FROM osint_collected_records
        WHERE investigation_id = $1
        ORDER BY collected_at DESC
        "#,
    )
    .bind(id)
    .fetch_all(pool)
    .await?;

    Ok(Json(json!({ "results": records })))
}

#[derive(Debug, Deserialize)]
pub struct StartJobReq {
    pub investigation_id: Uuid,
    pub seed_type: Option<String>,
    pub seed_value: Option<String>,
    pub confidence_threshold: Option<u8>,
}

pub async fn start_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<StartJobReq>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let pool = state.pg.pool().clone();

    let mode: Option<String> = sqlx::query_scalar(
        "SELECT mode FROM osint_investigations WHERE id = $1 AND user_id = $2",
    )
    .bind(req.investigation_id)
    .bind(user_id)
    .fetch_optional(&pool)
    .await?;

    let mode = mode.ok_or_else(|| AppError::NotFound("OSINT investigation not found".to_string()))?;

    let sources: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT platform, source_url, username FROM osint_sources WHERE investigation_id = $1 AND validation_status = 'valid'",
    )
    .bind(req.investigation_id)
    .fetch_all(&pool)
    .await?;

    let total = sources.len() as i32;
    let job_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO osint_collection_jobs (investigation_id, user_id, status, total_sources, started_at)
        VALUES ($1, $2, 'running', $3, NOW())
        RETURNING id
        "#,
    )
    .bind(req.investigation_id)
    .bind(user_id)
    .bind(total)
    .fetch_one(&pool)
    .await?;

    let inv_id = req.investigation_id;
    tokio::spawn(async move {
        let mut processed = 0i32;
        let mut collected = 0i32;
        let mut errors = 0i32;

        for (platform, source_url, username) in sources {
            let status_now: Option<String> = sqlx::query_scalar(
                "SELECT status FROM osint_collection_jobs WHERE id = $1",
            )
            .bind(job_id)
            .fetch_optional(&pool)
            .await
            .ok()
            .flatten();

            if status_now.as_deref() == Some("cancelled") {
                return;
            }

            let _ = sqlx::query(
                "UPDATE osint_collection_jobs SET current_platform = $2, current_source = $3 WHERE id = $1",
            )
            .bind(job_id)
            .bind(&platform)
            .bind(&source_url)
            .execute(&pool)
            .await;

            let task = CollectionTask {
                investigation_id: inv_id.to_string(),
                mode: mode.clone(),
                platform: platform.clone(),
                source_url: source_url.clone(),
                username,
                keywords: vec![],
            };

            match run_python_collector(&task).await {
                Ok(records) => {
                    for rec in records {
                        let hash = compute_content_hash(
                            &rec.platform,
                            &rec.source_url,
                            rec.title.as_deref(),
                            rec.description.as_deref(),
                        );
                        let inserted: Option<Uuid> = sqlx::query_scalar(
                            r#"
                            INSERT INTO osint_collected_records (
                                investigation_id, job_id, platform, source_type, source_url,
                                username, display_name, title, description,
                                collection_method, authorization_status, content_hash, metadata
                            )
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                            ON CONFLICT (investigation_id, content_hash) DO NOTHING
                            RETURNING id
                            "#,
                        )
                        .bind(inv_id)
                        .bind(job_id)
                        .bind(&rec.platform)
                        .bind(&rec.source_type)
                        .bind(&rec.source_url)
                        .bind(&rec.username)
                        .bind(&rec.display_name)
                        .bind(&rec.title)
                        .bind(&rec.description)
                        .bind(&rec.collection_method)
                        .bind(&rec.authorization_status)
                        .bind(&hash)
                        .bind(&rec.metadata)
                        .fetch_optional(&pool)
                        .await
                        .ok()
                        .flatten();

                        if inserted.is_some() {
                            collected += 1;
                        }
                    }
                }
                Err(err) => {
                    tracing::warn!("OSINT collector error for {}: {}", source_url, err);
                    errors += 1;
                }
            }

            processed += 1;
            let _ = sqlx::query(
                "UPDATE osint_collection_jobs SET processed_sources = $2, records_collected = $3, error_count = $4 WHERE id = $1",
            )
            .bind(job_id)
            .bind(processed)
            .bind(collected)
            .bind(errors)
            .execute(&pool)
            .await;
        }

        let _ = sqlx::query(
            "UPDATE osint_collection_jobs SET status = 'completed', current_platform = NULL, current_source = NULL, completed_at = NOW() WHERE id = $1 AND status = 'running'",
        )
        .bind(job_id)
        .execute(&pool)
        .await;
    });

    Ok(Json(json!({ "job_id": job_id, "status": "running", "total_sources": total })))
}

pub async fn get_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let job: Option<Value> = sqlx::query_scalar(
        r#"
        SELECT jsonb_build_object(
            'id', id,
            'investigation_id', investigation_id,
            'status', status,
            'current_platform', current_platform,
            'current_source', current_source,
            'total_sources', total_sources,
            'processed_sources', processed_sources,
            'records_collected', records_collected,
            'error_count', error_count,
            'error_message', error_message,
            'started_at', started_at,
            'completed_at', completed_at,
            'created_at', created_at
        )
        FROM osint_collection_jobs
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(state.pg.pool())
    .await?;

    let job = job.ok_or_else(|| AppError::NotFound("OSINT job not found".to_string()))?;
    Ok(Json(json!({ "job": job })))
}

pub async fn cancel_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let res = sqlx::query(
        "UPDATE osint_collection_jobs SET status = 'cancelled', completed_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'running')",
    )
    .bind(id)
    .bind(user_id)
    .execute(state.pg.pool())
    .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Active OSINT job not found".to_string()));
    }

    Ok(Json(json!({ "job_id": id, "status": "cancelled" })))
}

pub async fn list_connectors(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let connectors: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('platform', platform, 'category', category, 'display_name', display_name, 'enabled', enabled, 'requires_auth', requires_auth, 'rate_limit_rpm', rate_limit_rpm, 'capabilities', capabilities) FROM osint_connectors ORDER BY category, platform",
    )
    .fetch_all(state.pg.pool())
    .await?;

    Ok(Json(json!({ "connectors": connectors })))
}

pub async fn get_connector(
    State(state): State<AppState>,
    Path(platform): Path<String>,
) -> AppResult<Json<Value>> {
    let connector: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('platform', platform, 'category', category, 'display_name', display_name, 'enabled', enabled, 'requires_auth', requires_auth, 'rate_limit_rpm', rate_limit_rpm, 'capabilities', capabilities, 'config', config) FROM osint_connectors WHERE platform = $1",
    )
    .bind(&platform)
    .fetch_optional(state.pg.pool())
    .await?;

    let connector = connector.ok_or_else(|| AppError::NotFound("Connector not found".to_string()))?;
    Ok(Json(json!({ "connector": connector })))
}

#[derive(Debug, Deserialize)]
pub struct SearchReq {
    pub query: String,
    pub investigation_id: Option<Uuid>,
    pub platform: Option<String>,
}

pub async fn search_records(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SearchReq>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let q = req.query.trim();
    if q.is_empty() {
        return Err(AppError::BadRequest("Search query cannot be empty".to_string()));
    }

    let records: Vec<Value> = sqlx::query_scalar(
        r#"
        SELECT jsonb_build_object(
            'record_id', r.id,
            'investigation_id', r.investigation_id,
            'platform', r.platform,
            'source_type', r.source_type,
            'source_url', r.source_url,
            'username', r.username,
            'display_name', r.display_name,
            'title', r.title,
            'description', r.description,
            'collected_at', r.collected_at
        )
        FROM osint_collected_records r
        JOIN osint_investigations i ON i.id = r.investigation_id
        WHERE i.user_id = $1
          AND ($2::uuid IS NULL OR r.investigation_id = $2)
          AND ($3::text IS NULL OR r.platform = $3)
          AND r.search_vector @@ plainto_tsquery('english', $4)
        ORDER BY r.collected_at DESC
        LIMIT 100
        "#,
    )
    .bind(user_id)
    .bind(req.investigation_id)
    .bind(req.platform.as_deref())
    .bind(q)
    .fetch_all(state.pg.pool())
    .await?;

    let mut all_results = records;
    if let Ok(live) = run_python_live_search(q).await {
        for item in live {
            if let Ok(val) = serde_json::to_value(item) {
                all_results.push(val);
            }
        }
    }

    let _ = sqlx::query(
        "INSERT INTO osint_search_history (user_id, investigation_id, query_text, result_count) VALUES ($1, $2, $3, $4)",
    )
    .bind(user_id)
    .bind(req.investigation_id)
    .bind(q)
    .bind(all_results.len() as i32)
    .execute(state.pg.pool())
    .await;

    let count = all_results.len();
    Ok(Json(json!({ "results": all_results, "count": count })))
}

#[derive(Debug, Deserialize)]
pub struct ExportQuery {
    pub format: Option<String>,
}

pub async fn export_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(investigation_id): Path<Uuid>,
    Query(query): Query<ExportQuery>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let pool = state.pg.pool();

    let inv: OsintInvestigationRow = sqlx::query_as(
        "SELECT id, user_id, title, description, mode, status, created_at, updated_at FROM osint_investigations WHERE id = $1 AND user_id = $2",
    )
    .bind(investigation_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("OSINT investigation not found".to_string()))?;

    let records: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('record_id', id, 'platform', platform, 'source_url', source_url, 'username', username, 'title', title, 'description', description, 'collected_at', collected_at, 'collection_method', collection_method, 'authorization_status', authorization_status) FROM osint_collected_records WHERE investigation_id = $1 ORDER BY collected_at DESC",
    )
    .bind(investigation_id)
    .fetch_all(pool)
    .await?;

    Ok(Json(json!({
        "format": query.format.unwrap_or_else(|| "json".to_string()),
        "investigation": inv,
        "records": records,
        "exported_at": Utc::now()
    })))
}

pub async fn osint_health() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "module": "web_intelligence_osint",
        "timestamp": Utc::now()
    }))
}

