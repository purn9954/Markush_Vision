use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Instant;

use axum::{
    extract::{Path as AxumPath, Query, State},
    http::HeaderMap,
    Json,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;

use crate::api::admin::{run_integrity_repair_for_user, RuntimeSettings};
use crate::api::{resolve_user, AppState};
use crate::config::AppConfig;
use crate::db::{PostgresRepo, VectorRepo};
use crate::error::{AppError, AppResult};

static MAINT_LOCK: OnceLock<Mutex<Option<String>>> = OnceLock::new();
static AUTOMATION_STATUS: OnceLock<RwLock<DbAutomationStatus>> = OnceLock::new();

fn maint_lock() -> &'static Mutex<Option<String>> {
    MAINT_LOCK.get_or_init(|| Mutex::new(None))
}

pub fn automation_status_store() -> &'static RwLock<DbAutomationStatus> {
    AUTOMATION_STATUS.get_or_init(|| RwLock::new(DbAutomationStatus::default()))
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct DbAutomationStatus {
    pub running_operation: Option<String>,
    pub last_maintenance_at: Option<String>,
    pub last_maintenance_duration_ms: Option<u64>,
    pub last_maintenance_summary: Option<Value>,
    pub last_maintenance_error: Option<String>,
    pub last_backup_at: Option<String>,
    pub last_backup_file: Option<String>,
    pub last_backup_size_bytes: Option<u64>,
    pub last_backup_error: Option<String>,
}

struct MaintGuard {
    op_name: String,
}

impl MaintGuard {
    async fn acquire(op_name: &str) -> AppResult<Self> {
        let mut guard = maint_lock().lock().await;
        if let Some(active) = guard.as_ref() {
            return Err(AppError::Conflict(format!(
                "Database operation already in progress: {active}"
            )));
        }
        *guard = Some(op_name.to_string());
        automation_status_store().write().await.running_operation = Some(op_name.to_string());
        Ok(Self {
            op_name: op_name.to_string(),
        })
    }
}

impl Drop for MaintGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = maint_lock().try_lock() {
            if guard.as_deref() == Some(&self.op_name) {
                *guard = None;
            }
        }
        if let Ok(mut st) = automation_status_store().try_write() {
            if st.running_operation.as_deref() == Some(&self.op_name) {
                st.running_operation = None;
            }
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct MaintenanceQuery {
    pub dry_run: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct RestoreBackupBody {
    pub filename: String,
    pub confirm: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupManifest {
    pub db_file: String,
    pub qdrant_file: Option<String>,
    pub db_size_bytes: u64,
    pub qdrant_size_bytes: u64,
    pub db_sha256: String,
    pub postgres_version: String,
    pub qdrant_collection: String,
    pub verified: bool,
    pub created_at: String,
}

struct ParsedPgUrl {
    host: String,
    port: String,
    user: String,
    password: String,
    dbname: String,
}

fn parse_database_url(raw: &str) -> AppResult<ParsedPgUrl> {
    let rest = raw
        .strip_prefix("postgres://")
        .or_else(|| raw.strip_prefix("postgresql://"))
        .ok_or_else(|| AppError::BadRequest("Unsupported DATABASE_URL scheme".to_string()))?;

    let (creds_and_host, db_and_query) = rest
        .split_once('/')
        .ok_or_else(|| AppError::BadRequest("DATABASE_URL missing database name".to_string()))?;
    let dbname = db_and_query.split('?').next().unwrap_or("").trim().to_string();
    if dbname.is_empty() {
        return Err(AppError::BadRequest("Empty database name in DATABASE_URL".to_string()));
    }

    let (user_pass, host_port) = creds_and_host
        .rsplit_once('@')
        .ok_or_else(|| AppError::BadRequest("DATABASE_URL missing credentials".to_string()))?;
    let (user, password) = user_pass.split_once(':').unwrap_or((user_pass, ""));
    let (host, port) = host_port.rsplit_once(':').unwrap_or((host_port, "5432"));

    Ok(ParsedPgUrl {
        host: host.to_string(),
        port: port.to_string(),
        user: user.to_string(),
        password: password.to_string(),
        dbname,
    })
}

pub fn resolve_backup_dir(cfg: &AppConfig, settings: &RuntimeSettings) -> AppResult<PathBuf> {
    let raw = settings.backup_dir.trim();
    if raw.is_empty() {
        return Ok(cfg.storage_root.join("backups"));
    }
    let p = PathBuf::from(raw);
    if p.components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::BadRequest(
            "Path traversal ('..') not allowed in backup_dir".to_string(),
        ));
    }
    if p.is_absolute() {
        Ok(p)
    } else {
        Ok(cfg.storage_root.join(p))
    }
}

fn qdrant_rest_base(grpc_url: &str) -> String {
    if let Ok(explicit) = std::env::var("QDRANT_REST_URL") {
        let trimmed = explicit.trim().trim_end_matches('/').to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    grpc_url
        .trim_end_matches('/')
        .replace(":6334", ":6333")
}

async fn check_free_disk_bytes(dir: &Path) -> Option<u64> {
    let dir_str = dir.to_string_lossy().to_string();
    tokio::task::spawn_blocking(move || {
        let out = std::process::Command::new("df")
            .args(["-B1", "--output=avail", &dir_str])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        text.lines()
            .nth(1)
            .and_then(|l| l.trim().parse::<u64>().ok())
    })
    .await
    .ok()
    .flatten()
}

/// GET /api/v1/admin/db/overview
pub async fn get_db_overview(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    let settings = state.settings.read().await.clone();
    let backup_dir = resolve_backup_dir(&state.config, &settings)?;

    #[derive(Serialize, sqlx::FromRow)]
    struct TableStatRow {
        table_name: String,
        row_estimate: i64,
        total_bytes: i64,
        size_pretty: String,
        last_vacuum: Option<String>,
        last_analyze: Option<String>,
    }

    let tables = sqlx::query_as::<_, TableStatRow>(
        r#"
        SELECT
            relname::TEXT AS table_name,
            COALESCE(n_live_tup, 0)::BIGINT AS row_estimate,
            pg_total_relation_size(relid)::BIGINT AS total_bytes,
            pg_size_pretty(pg_total_relation_size(relid))::TEXT AS size_pretty,
            COALESCE(last_vacuum, last_autovacuum)::TEXT AS last_vacuum,
            COALESCE(last_analyze, last_autoanalyze)::TEXT AS last_analyze
        FROM pg_stat_user_tables
        WHERE relname IN (
            'persons', 'faces', 'media_files', 'processing_jobs',
            'investigations', 'investigation_persons', 'cctv_sightings',
            'osint_results', 'audit_log', 'auth_sessions'
        )
        ORDER BY pg_total_relation_size(relid) DESC
        "#,
    )
    .fetch_all(state.pg.pool())
    .await?;

    let db_total_bytes: i64 = sqlx::query_scalar(
        "SELECT pg_database_size(current_database())::BIGINT",
    )
    .fetch_one(state.pg.pool())
    .await
    .unwrap_or(0);

    let pg_version: String = sqlx::query_scalar("SHOW server_version")
        .fetch_one(state.pg.pool())
        .await
        .unwrap_or_else(|_| "unknown".to_string());

    let qdrant_rest = qdrant_rest_base(&state.config.qdrant_url);
    let qdrant_points_count = fetch_qdrant_points_count(&qdrant_rest, &state.config.qdrant_collection).await;
    let automation = automation_status_store().read().await.clone();
    let free_bytes = check_free_disk_bytes(backup_dir.parent().unwrap_or(&state.config.storage_root)).await;

    Ok(Json(json!({
        "postgres_version": pg_version,
        "database_size_bytes": db_total_bytes,
        "tables": tables,
        "qdrant": {
            "collection": state.config.qdrant_collection,
            "points_count": qdrant_points_count,
        },
        "backup_dir": backup_dir.to_string_lossy(),
        "disk_free_bytes": free_bytes,
        "automation": automation,
    })))
}

async fn fetch_qdrant_points_count(qdrant_rest: &str, collection: &str) -> Option<u64> {
    let url = format!("{qdrant_rest}/collections/{collection}");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .ok()?;
    let resp = client.get(&url).send().await.ok()?;
    let bytes = resp.bytes().await.ok()?;
    let val: Value = serde_json::from_slice(&bytes).ok()?;
    val.get("result")
        .and_then(|r| r.get("points_count"))
        .and_then(|v| v.as_u64())
}

/// Core maintenance runner (used by both manual HTTP endpoint and background scheduler).
pub async fn run_maintenance_internal(
    pg: &PostgresRepo,
    qdrant: &VectorRepo,
    storage_root: &Path,
    settings: &RuntimeSettings,
    dry_run: bool,
    actor: &str,
) -> AppResult<Value> {
    let _guard = MaintGuard::acquire(if dry_run {
        "maintenance_dry_run"
    } else {
        "maintenance_run"
    })
    .await?;
    let started = Instant::now();

    let jobs_days = settings.retention_jobs_days.clamp(1, 3650);
    let sightings_days = settings.retention_sightings_days.clamp(1, 3650);
    let audit_days = settings.retention_audit_days.clamp(0, 3650);

    if dry_run {
        let jobs_to_prune: i64 = sqlx::query_scalar(
            r#"
            SELECT COUNT(*)::BIGINT
            FROM processing_jobs
            WHERE status IN ('completed', 'failed')
              AND COALESCE(finished_at, created_at) < NOW() - ($1 || ' days')::INTERVAL
            "#,
        )
        .bind(jobs_days)
        .fetch_one(pg.pool())
        .await
        .unwrap_or(0);

        let sightings_to_prune: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::BIGINT FROM cctv_sightings WHERE created_at < NOW() - ($1 || ' days')::INTERVAL",
        )
        .bind(sightings_days)
        .fetch_one(pg.pool())
        .await
        .unwrap_or(0);

        let sessions_to_prune: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::BIGINT FROM auth_sessions WHERE expires_at < NOW()",
        )
        .fetch_one(pg.pool())
        .await
        .unwrap_or(0);

        let audit_to_prune: i64 = if audit_days > 0 {
            sqlx::query_scalar(
                "SELECT COUNT(*)::BIGINT FROM audit_log WHERE created_at < NOW() - ($1 || ' days')::INTERVAL",
            )
            .bind(audit_days)
            .fetch_one(pg.pool())
            .await
            .unwrap_or(0)
        } else {
            0
        };

        let db_faces: Vec<(Uuid, String)> =
            sqlx::query_as("SELECT id, crop_path FROM faces")
                .fetch_all(pg.pool())
                .await
                .unwrap_or_default();
        let db_media: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT id, storage_path FROM media_files WHERE storage_path != 'investigation_batch'",
        )
        .fetch_all(pg.pool())
        .await
        .unwrap_or_default();
        let sr = storage_root.to_path_buf();
        let (missing_faces, missing_media) = tokio::task::spawn_blocking(move || {
            let mf = db_faces
                .into_iter()
                .filter(|(_, p)| !sr.join(p).exists())
                .count();
            let mm = db_media
                .into_iter()
                .filter(|(_, p)| !sr.join(p).exists())
                .count();
            (mf, mm)
        })
        .await
        .unwrap_or((0, 0));

        return Ok(json!({
            "dry_run": true,
            "duration_ms": started.elapsed().as_millis() as u64,
            "preview": {
                "jobs_to_prune": jobs_to_prune,
                "sightings_to_prune": sightings_to_prune,
                "expired_sessions_to_prune": sessions_to_prune,
                "audit_to_prune": audit_to_prune,
                "missing_face_rows": missing_faces,
                "missing_media_rows": missing_media,
            }
        }));
    }

    // 1. Run per-user integrity repair (Qdrant orphans, missing face crops, missing media_files, face_count)
    let user_ids: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM users")
        .fetch_all(pg.pool())
        .await?;
    let mut integrity_totals = json!({
        "deleted_orphan_vectors": 0u64,
        "deleted_missing_faces": 0u64,
        "deleted_missing_media": 0u64,
        "deleted_orphan_files": 0u64,
        "repaired_primary_faces": 0u64,
        "fixed_face_counts": 0u64,
    });
    for uid in user_ids {
        let rep = run_integrity_repair_for_user(pg, qdrant, storage_root, uid).await?;
        for k in [
            "deleted_orphan_vectors",
            "deleted_missing_faces",
            "deleted_missing_media",
            "deleted_orphan_files",
            "repaired_primary_faces",
            "fixed_face_counts",
        ] {
            let prev = integrity_totals[k].as_u64().unwrap_or(0);
            let add = rep.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
            integrity_totals[k] = json!(prev + add);
        }
    }

    // 2. Transactional retention pruning (terminal jobs only; never touches pending/running)
    let mut tx = pg.pool().begin().await?;
    let jobs_pruned = sqlx::query(
        r#"
        DELETE FROM processing_jobs
        WHERE status IN ('completed', 'failed')
          AND COALESCE(finished_at, created_at) < NOW() - ($1 || ' days')::INTERVAL
        "#,
    )
    .bind(jobs_days)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    let sightings_pruned = sqlx::query(
        "DELETE FROM cctv_sightings WHERE created_at < NOW() - ($1 || ' days')::INTERVAL",
    )
    .bind(sightings_days)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    let sessions_pruned = sqlx::query("DELETE FROM auth_sessions WHERE expires_at < NOW()")
        .execute(&mut *tx)
        .await?
        .rows_affected();

    let _ = sqlx::query("DELETE FROM auth_face_challenges WHERE expires_at < NOW()")
        .execute(&mut *tx)
        .await;

    let audit_pruned = if audit_days > 0 {
        sqlx::query("DELETE FROM audit_log WHERE created_at < NOW() - ($1 || ' days')::INTERVAL")
            .bind(audit_days)
            .execute(&mut *tx)
            .await?
            .rows_affected()
    } else {
        0
    };

    let summary = json!({
        "dry_run": false,
        "jobs_pruned": jobs_pruned,
        "sightings_pruned": sightings_pruned,
        "sessions_pruned": sessions_pruned,
        "audit_pruned": audit_pruned,
        "integrity": integrity_totals,
    });

    let _ = sqlx::query(
        "INSERT INTO audit_log (user_id, action, target_type, metadata) VALUES ($1, 'maintenance_run', 'database', $2)",
    )
    .bind(actor)
    .bind(&summary)
    .execute(&mut *tx)
    .await;

    tx.commit().await?;

    // 3. Post-commit VACUUM (ANALYZE) on high-churn tables
    for table in [
        "faces",
        "media_files",
        "persons",
        "processing_jobs",
        "cctv_sightings",
        "audit_log",
    ] {
        let stmt = format!("VACUUM (ANALYZE) {table}");
        if let Err(e) = sqlx::query(&stmt).execute(pg.pool()).await {
            tracing::warn!(table, error = %e, "VACUUM (ANALYZE) warning");
        }
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    let mut st = automation_status_store().write().await;
    st.last_maintenance_at = Some(Utc::now().to_rfc3339());
    st.last_maintenance_duration_ms = Some(duration_ms);
    st.last_maintenance_summary = Some(summary.clone());
    st.last_maintenance_error = None;

    Ok(json!({
        "dry_run": false,
        "duration_ms": duration_ms,
        "summary": summary,
    }))
}

/// POST /api/v1/admin/db/maintenance/run?dry_run=true|false
pub async fn run_db_maintenance(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<MaintenanceQuery>,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    let settings = state.settings.read().await.clone();
    let dry_run = q.dry_run.unwrap_or(false);
    match run_maintenance_internal(
        &state.pg,
        &state.qdrant,
        &state.config.storage_root,
        &settings,
        dry_run,
        "admin_manual",
    )
    .await
    {
        Ok(val) => Ok(Json(val)),
        Err(e) => {
            if !dry_run {
                automation_status_store()
                    .write()
                    .await
                    .last_maintenance_error = Some(e.to_string());
            }
            Err(e)
        }
    }
}

/// POST /api/v1/admin/db/cleanup-unnamed-empty
/// Removes only auto-created unnamed empty profiles (face_count = 0, not linked to investigations/watchlists).
pub async fn cleanup_unnamed_empty(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let _guard = MaintGuard::acquire("cleanup_unnamed_empty").await?;

    let deleted = sqlx::query(
        r#"
        DELETE FROM persons p
        WHERE p.user_id = $1
          AND p.face_count = 0
          AND p.linked_to_person_id IS NULL
          AND (p.name IS NULL OR TRIM(p.name) = '' OR p.name LIKE 'Unnamed%')
          AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.person_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM investigation_persons ip WHERE ip.person_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM watchlist_members wm WHERE wm.person_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM person_files pf WHERE pf.person_id = p.id)
        "#,
    )
    .bind(user_id)
    .execute(state.pg.pool())
    .await?
    .rows_affected();

    Ok(Json(json!({ "deleted": deleted })))
}

/// Core backup runner (used by both manual HTTP endpoint and background scheduler).
pub async fn run_backup_internal(
    cfg: &AppConfig,
    pg: &PostgresRepo,
    settings: &RuntimeSettings,
    actor: &str,
) -> AppResult<BackupManifest> {
    let _guard = MaintGuard::acquire("db_backup").await?;
    let backup_dir = resolve_backup_dir(cfg, settings)?;
    tokio::fs::create_dir_all(&backup_dir).await?;

    if let Some(free) = check_free_disk_bytes(&backup_dir).await {
        if free < 512 * 1024 * 1024 {
            return Err(AppError::BadRequest(format!(
                "Insufficient free disk space in backup directory ({} MB free, need >= 512 MB)",
                free / (1024 * 1024)
            )));
        }
    }

    let parsed = parse_database_url(&cfg.database_url)?;
    let ts = Utc::now().format("%Y%m%d_%H%M%S").to_string();
    let db_filename = format!("db_{ts}.sql.gz");
    let db_path = backup_dir.join(&db_filename);

    let db_path_clone = db_path.clone();
    let (db_size_bytes, db_sha256) = tokio::task::spawn_blocking(move || -> AppResult<(u64, String)> {
        let mut dump = std::process::Command::new("pg_dump")
            .env("PGPASSWORD", &parsed.password)
            .args([
                "-h",
                &parsed.host,
                "-p",
                &parsed.port,
                "-U",
                &parsed.user,
                "-d",
                &parsed.dbname,
                "--no-password",
                "--clean",
                "--if-exists",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to spawn pg_dump: {e}")))?;

        let dump_stdout = dump
            .stdout
            .take()
            .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Missing pg_dump stdout")))?;
        let out_file = std::fs::File::create(&db_path_clone)?;

        let gz_status = std::process::Command::new("gzip")
            .arg("-c")
            .stdin(Stdio::from(dump_stdout))
            .stdout(Stdio::from(out_file))
            .status()
            .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to run gzip: {e}")))?;

        let dump_out = dump
            .wait_with_output()
            .map_err(|e| AppError::Internal(anyhow::anyhow!("pg_dump wait failed: {e}")))?;
        if !dump_out.status.success() || !gz_status.success() {
            let err_msg = String::from_utf8_lossy(&dump_out.stderr);
            let _ = std::fs::remove_file(&db_path_clone);
            return Err(AppError::Internal(anyhow::anyhow!("pg_dump failed: {err_msg}")));
        }

        // Verify gzip integrity
        let verify_status = std::process::Command::new("gzip")
            .args(["-t", &db_path_clone.to_string_lossy()])
            .status()
            .map_err(|e| AppError::Internal(anyhow::anyhow!("gzip -t failed: {e}")))?;
        if !verify_status.success() {
            let _ = std::fs::remove_file(&db_path_clone);
            return Err(AppError::Internal(anyhow::anyhow!("Backup gzip integrity check failed")));
        }

        let bytes = std::fs::read(&db_path_clone)?;
        let size = bytes.len() as u64;
        let hash = hex::encode(Sha256::digest(&bytes));
        Ok((size, hash))
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))??;

    // Best-effort Qdrant snapshot via REST API
    let qdrant_rest = qdrant_rest_base(&cfg.qdrant_url);
    let mut qdrant_file: Option<String> = None;
    let mut qdrant_size_bytes: u64 = 0;
    if let Ok((q_name, q_bytes)) =
        create_and_download_qdrant_snapshot(&qdrant_rest, &cfg.qdrant_collection, &backup_dir, &ts).await
    {
        qdrant_file = Some(q_name);
        qdrant_size_bytes = q_bytes;
    }

    let pg_version: String = sqlx::query_scalar("SHOW server_version")
        .fetch_one(pg.pool())
        .await
        .unwrap_or_else(|_| "unknown".to_string());

    let manifest = BackupManifest {
        db_file: db_filename.clone(),
        qdrant_file,
        db_size_bytes,
        qdrant_size_bytes,
        db_sha256,
        postgres_version: pg_version,
        qdrant_collection: cfg.qdrant_collection.clone(),
        verified: true,
        created_at: Utc::now().to_rfc3339(),
    };

    let manifest_path = backup_dir.join(format!("{db_filename}.manifest.json"));
    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Manifest serialize error: {e}")))?;
    tokio::fs::write(&manifest_path, manifest_json).await?;

    // Rotate older backups beyond backup_keep_count
    rotate_backups(&backup_dir, settings.backup_keep_count.clamp(1, 100)).await;

    let _ = sqlx::query(
        "INSERT INTO audit_log (user_id, action, target_type, metadata) VALUES ($1, 'db_backup', 'database', $2)",
    )
    .bind(actor)
    .bind(serde_json::to_value(&manifest).unwrap_or(json!({})))
    .execute(pg.pool())
    .await;

    let mut st = automation_status_store().write().await;
    st.last_backup_at = Some(manifest.created_at.clone());
    st.last_backup_file = Some(manifest.db_file.clone());
    st.last_backup_size_bytes = Some(manifest.db_size_bytes + manifest.qdrant_size_bytes);
    st.last_backup_error = None;

    Ok(manifest)
}

async fn create_and_download_qdrant_snapshot(
    qdrant_rest: &str,
    collection: &str,
    backup_dir: &Path,
    ts: &str,
) -> Result<(String, u64), String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let create_url = format!("{qdrant_rest}/collections/{collection}/snapshots");
    let resp = client.post(&create_url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Qdrant snapshot HTTP {}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    let val: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let snap_name = val
        .get("result")
        .and_then(|r| r.get("name"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing Qdrant snapshot name".to_string())?;

    let dl_url = format!("{qdrant_rest}/collections/{collection}/snapshots/{snap_name}");
    let dl_resp = client.get(&dl_url).send().await.map_err(|e| e.to_string())?;
    if !dl_resp.status().is_success() {
        return Err(format!("Qdrant snapshot download HTTP {}", dl_resp.status()));
    }
    let bytes = dl_resp.bytes().await.map_err(|e| e.to_string())?;
    let local_name = format!("qdrant_{ts}.snapshot");
    let local_path = backup_dir.join(&local_name);
    tokio::fs::write(&local_path, &bytes)
        .await
        .map_err(|e| e.to_string())?;
    Ok((local_name, bytes.len() as u64))
}

async fn rotate_backups(backup_dir: &Path, keep: usize) {
    let dir = backup_dir.to_path_buf();
    let _ = tokio::task::spawn_blocking(move || {
        let mut manifests: Vec<(String, PathBuf)> = std::fs::read_dir(&dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                let name = p.file_name()?.to_str()?.to_string();
                if name.ends_with(".sql.gz.manifest.json") {
                    Some((name, p))
                } else {
                    None
                }
            })
            .collect();
        manifests.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, m_path) in manifests.into_iter().skip(keep) {
            if let Ok(raw) = std::fs::read_to_string(&m_path) {
                if let Ok(m) = serde_json::from_str::<BackupManifest>(&raw) {
                    let _ = std::fs::remove_file(dir.join(&m.db_file));
                    if let Some(qf) = &m.qdrant_file {
                        let _ = std::fs::remove_file(dir.join(qf));
                    }
                }
            }
            let _ = std::fs::remove_file(m_path);
        }
    })
    .await;
}

/// POST /api/v1/admin/db/backup
pub async fn create_db_backup(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    let settings = state.settings.read().await.clone();
    match run_backup_internal(&state.config, &state.pg, &settings, "admin_manual").await {
        Ok(manifest) => Ok(Json(json!({ "backup": manifest }))),
        Err(e) => {
            automation_status_store().write().await.last_backup_error = Some(e.to_string());
            Err(e)
        }
    }
}

/// GET /api/v1/admin/db/backups
pub async fn list_db_backups(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    let settings = state.settings.read().await.clone();
    let backup_dir = resolve_backup_dir(&state.config, &settings)?;
    let backups = tokio::task::spawn_blocking(move || {
        let mut list: Vec<BackupManifest> = Vec::new();
        if let Ok(entries) = std::fs::read_dir(&backup_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.file_name()
                    .and_then(|s| s.to_str())
                    .map(|n| n.ends_with(".sql.gz.manifest.json"))
                    .unwrap_or(false)
                {
                    if let Ok(raw) = std::fs::read_to_string(&p) {
                        if let Ok(m) = serde_json::from_str::<BackupManifest>(&raw) {
                            list.push(m);
                        }
                    }
                }
            }
        }
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;

    Ok(Json(json!({ "backups": backups })))
}

fn validate_backup_filename(name: &str) -> AppResult<()> {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || !name.ends_with(".sql.gz")
    {
        return Err(AppError::BadRequest("Invalid backup filename".to_string()));
    }
    Ok(())
}

/// DELETE /api/v1/admin/db/backups/:filename
pub async fn delete_db_backup(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(filename): AxumPath<String>,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    validate_backup_filename(&filename)?;
    let settings = state.settings.read().await.clone();
    let backup_dir = resolve_backup_dir(&state.config, &settings)?;

    let manifest_path = backup_dir.join(format!("{filename}.manifest.json"));
    if let Ok(raw) = tokio::fs::read_to_string(&manifest_path).await {
        if let Ok(m) = serde_json::from_str::<BackupManifest>(&raw) {
            if let Some(qf) = m.qdrant_file {
                let _ = tokio::fs::remove_file(backup_dir.join(qf)).await;
            }
        }
    }
    let _ = tokio::fs::remove_file(&manifest_path).await;
    let _ = tokio::fs::remove_file(backup_dir.join(&filename)).await;

    Ok(Json(json!({ "deleted": true, "filename": filename })))
}

/// POST /api/v1/admin/db/restore
pub async fn restore_db_backup(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RestoreBackupBody>,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    let filename = body.filename.trim();
    validate_backup_filename(filename)?;
    let expected = format!("RESTORE FROM {filename}");
    if body.confirm.trim() != expected {
        return Err(AppError::BadRequest(format!(
            "Confirmation must equal '{expected}'"
        )));
    }

    let _guard = MaintGuard::acquire("db_restore").await?;
    let settings = state.settings.read().await.clone();
    let backup_dir = resolve_backup_dir(&state.config, &settings)?;
    let db_path = backup_dir.join(filename);
    if !tokio::fs::try_exists(&db_path).await.unwrap_or(false) {
        return Err(AppError::NotFound(format!("Backup file not found: {filename}")));
    }

    let parsed = parse_database_url(&state.config.database_url)?;
    let db_path_clone = db_path.clone();
    tokio::task::spawn_blocking(move || -> AppResult<()> {
        let mut gunzip = std::process::Command::new("gzip")
            .args(["-dc", &db_path_clone.to_string_lossy()])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to spawn gzip: {e}")))?;

        let gz_stdout = gunzip
            .stdout
            .take()
            .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Missing gzip stdout")))?;

        let psql_out = std::process::Command::new("psql")
            .env("PGPASSWORD", &parsed.password)
            .args([
                "-h",
                &parsed.host,
                "-p",
                &parsed.port,
                "-U",
                &parsed.user,
                "-d",
                &parsed.dbname,
                "--no-password",
                "-v",
                "ON_ERROR_STOP=1",
            ])
            .stdin(Stdio::from(gz_stdout))
            .output()
            .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to run psql restore: {e}")))?;

        let gz_status = gunzip.wait();
        if !psql_out.status.success() || !gz_status.map(|s| s.success()).unwrap_or(false) {
            let err_msg = String::from_utf8_lossy(&psql_out.stderr);
            return Err(AppError::Internal(anyhow::anyhow!("Restore failed: {err_msg}")));
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))??;

    let _ = sqlx::query(
        "INSERT INTO audit_log (user_id, action, target_type, metadata) VALUES ($1, 'db_restore', 'database', $2)",
    )
    .bind("admin_manual")
    .bind(json!({ "filename": filename }))
    .execute(state.pg.pool())
    .await;

    Ok(Json(json!({ "restored": true, "filename": filename })))
}
