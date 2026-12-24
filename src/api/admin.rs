use std::collections::HashSet;
use std::path::{Path, PathBuf};

use axum::{extract::State, http::HeaderMap, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::api::{resolve_user, AppState};
use crate::config::{resolve_path, AppConfig, PersistedPathConfig, PATH_CONFIG_FILE};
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
    pub crowd_recall_mode: bool,
    pub min_index_quality: f32,
    #[serde(default = "default_cctv_match_threshold")]
    pub cctv_match_threshold: f32,
    #[serde(default)]
    pub auto_maintenance_enabled: bool,
    #[serde(default = "default_maintenance_interval_hours")]
    pub maintenance_interval_hours: u64,
    #[serde(default = "default_retention_jobs_days")]
    pub retention_jobs_days: i64,
    #[serde(default = "default_retention_sightings_days")]
    pub retention_sightings_days: i64,
    #[serde(default = "default_retention_audit_days")]
    pub retention_audit_days: i64,
    #[serde(default = "default_true")]
    pub auto_backup_enabled: bool,
    #[serde(default = "default_backup_interval_hours")]
    pub backup_interval_hours: u64,
    #[serde(default = "default_backup_keep_count")]
    pub backup_keep_count: usize,
    #[serde(default)]
    pub backup_dir: String,
}

fn default_cctv_match_threshold() -> f32 {
    0.60
}
fn default_maintenance_interval_hours() -> u64 {
    12
}
fn default_retention_jobs_days() -> i64 {
    30
}
fn default_retention_sightings_days() -> i64 {
    14
}
fn default_retention_audit_days() -> i64 {
    365
}
fn default_true() -> bool {
    true
}
fn default_backup_interval_hours() -> u64 {
    24
}
fn default_backup_keep_count() -> usize {
    14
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
            crowd_recall_mode: false,
            min_index_quality: 0.25,
            cctv_match_threshold: default_cctv_match_threshold(),
            auto_maintenance_enabled: false,
            maintenance_interval_hours: default_maintenance_interval_hours(),
            retention_jobs_days: default_retention_jobs_days(),
            retention_sightings_days: default_retention_sightings_days(),
            retention_audit_days: default_retention_audit_days(),
            auto_backup_enabled: true,
            backup_interval_hours: default_backup_interval_hours(),
            backup_keep_count: default_backup_keep_count(),
            backup_dir: String::new(),
        }
    }
}

impl RuntimeSettings {
    pub fn load_or_default(cfg: &AppConfig) -> Self {
        let path = cfg.storage_root.join("runtime_settings.json");
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<Self>(&raw) {
                return parsed;
            }
        }
        Self::from(cfg)
    }

    pub fn save_to_storage(&self, storage_root: &Path) {
        let path = storage_root.join("runtime_settings.json");
        if let Ok(json_str) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(path, json_str);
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
    pub crowd_recall_mode: Option<bool>,
    pub min_index_quality: Option<f32>,
    pub cctv_match_threshold: Option<f32>,
    pub auto_maintenance_enabled: Option<bool>,
    pub maintenance_interval_hours: Option<u64>,
    pub retention_jobs_days: Option<i64>,
    pub retention_sightings_days: Option<i64>,
    pub retention_audit_days: Option<i64>,
    pub auto_backup_enabled: Option<bool>,
    pub backup_interval_hours: Option<u64>,
    pub backup_keep_count: Option<usize>,
    pub backup_dir: Option<String>,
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
    if let Some(v) = body.crowd_recall_mode {
        settings.crowd_recall_mode = v;
    }
    if let Some(v) = body.min_index_quality {
        settings.min_index_quality = v.clamp(0.0, 0.9);
    }
    if let Some(v) = body.cctv_match_threshold {
        settings.cctv_match_threshold = v.clamp(0.2, 0.95);
    }
    if let Some(v) = body.auto_maintenance_enabled {
        settings.auto_maintenance_enabled = v;
    }
    if let Some(v) = body.maintenance_interval_hours {
        settings.maintenance_interval_hours = v.clamp(1, 168);
    }
    if let Some(v) = body.retention_jobs_days {
        settings.retention_jobs_days = v.clamp(1, 3650);
    }
    if let Some(v) = body.retention_sightings_days {
        settings.retention_sightings_days = v.clamp(1, 3650);
    }
    if let Some(v) = body.retention_audit_days {
        settings.retention_audit_days = v.clamp(0, 3650);
    }
    if let Some(v) = body.auto_backup_enabled {
        settings.auto_backup_enabled = v;
    }
    if let Some(v) = body.backup_interval_hours {
        settings.backup_interval_hours = v.clamp(1, 168);
    }
    if let Some(v) = body.backup_keep_count {
        settings.backup_keep_count = v.clamp(1, 100);
    }
    if let Some(ref v) = body.backup_dir {
        let trimmed = v.trim().to_string();
        if !trimmed.is_empty()
            && PathBuf::from(&trimmed)
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err(AppError::BadRequest(
                "Path traversal ('..') is not allowed in backup_dir".to_string(),
            ));
        }
        settings.backup_dir = trimmed;
    }

    settings.save_to_storage(&state.config.storage_root);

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

#[derive(Debug, Deserialize)]
pub struct UpdatePathsBody {
    pub storage_root: String,
    pub migrations_path: String,
    pub models_path: String,
    pub database_url: String,
    pub qdrant_url: String,
}

#[derive(Debug, Deserialize)]
pub struct ExportDataBody {
    pub target: String,
    pub include_storage: Option<bool>,
    pub include_migrations: Option<bool>,
    pub include_models: Option<bool>,
}

/// GET /api/v1/admin/paths
pub async fn get_paths(State(_state): State<AppState>) -> AppResult<Json<Value>> {
    let active = PersistedPathConfig::load_or_default();
    let defaults = PersistedPathConfig::from_env_defaults();
    Ok(Json(json!({
        "active": active,
        "defaults": defaults,
        "status": {
            "storage_exists": resolve_path(&active.storage_root).exists(),
            "migrations_exists": resolve_path(&active.migrations_path).exists(),
            "models_exists": resolve_path(&active.models_path).exists(),
        }
    })))
}

/// PUT /api/v1/admin/paths
pub async fn save_paths(
    State(_state): State<AppState>,
    Json(body): Json<UpdatePathsBody>,
) -> AppResult<Json<Value>> {
    let cfg = PersistedPathConfig {
        storage_root: body.storage_root.trim().to_string(),
        migrations_path: body.migrations_path.trim().to_string(),
        models_path: body.models_path.trim().to_string(),
        database_url: body.database_url.trim().to_string(),
        qdrant_url: body.qdrant_url.trim().to_string(),
    };

    if cfg.storage_root.is_empty()
        || cfg.migrations_path.is_empty()
        || cfg.models_path.is_empty()
        || cfg.database_url.is_empty()
        || cfg.qdrant_url.is_empty()
    {
        return Err(AppError::BadRequest(
            "All path and server connection fields must be non-empty".to_string(),
        ));
    }

    cfg.save_to_disk()
        .map_err(|e| AppError::Storage(std::io::Error::new(std::io::ErrorKind::Other, format!("Failed saving path config: {e}"))))?;

    Ok(Json(json!({
        "active": cfg,
        "restart_required": true,
        "message": "Saved persistently to data/system_paths.json. Restart backend to switch active runtime connections."
    })))
}

/// POST /api/v1/admin/paths/reset
pub async fn reset_paths(State(_state): State<AppState>) -> AppResult<Json<Value>> {
    if Path::new(PATH_CONFIG_FILE).exists() {
        let _ = std::fs::remove_file(PATH_CONFIG_FILE);
    }
    let defaults = PersistedPathConfig::from_env_defaults();
    Ok(Json(json!({
        "active": defaults,
        "message": "Reset paths to default environment configuration."
    })))
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<(u64, u64)> {
    let mut files_copied = 0u64;
    let mut bytes_copied = 0u64;
    if !src.exists() {
        return Ok((0, 0));
    }
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let from_path = entry.path();
        let to_path = dst.join(entry.file_name());
        if ty.is_dir() {
            let (f, b) = copy_dir_recursive(&from_path, &to_path)?;
            files_copied += f;
            bytes_copied += b;
        } else if ty.is_file() {
            let size = std::fs::copy(&from_path, &to_path)?;
            files_copied += 1;
            bytes_copied += size;
        }
    }
    Ok((files_copied, bytes_copied))
}

fn is_remote_target(target: &str) -> bool {
    let t = target.trim();
    if t.starts_with('/') || t.starts_with('.') {
        return false;
    }
    t.contains(':')
}

/// POST /api/v1/admin/export-data
/// Exports Storage Root, SQL Migration Files (+ Postgres snapshot), and ONNX Models
/// to a local directory path or remote SSH/rsync server IP target.
pub async fn export_data(
    State(state): State<AppState>,
    Json(body): Json<ExportDataBody>,
) -> AppResult<Json<Value>> {
    let target = body.target.trim().to_string();
    if target.is_empty() {
        return Err(AppError::BadRequest("Export target path or server IP is required".to_string()));
    }

    let include_storage = body.include_storage.unwrap_or(true);
    let include_migrations = body.include_migrations.unwrap_or(true);
    let include_models = body.include_models.unwrap_or(true);

    let paths = PersistedPathConfig::load_or_default();
    let remote = is_remote_target(&target);
    if remote {
        if !target.contains(':') || target.contains("..") {
            return Err(AppError::BadRequest(
                "Invalid remote export target (must be user@host:/path without '..')".to_string(),
            ));
        }
    } else if PathBuf::from(&target)
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::BadRequest(
            "Path traversal ('..') is not allowed in export target".to_string(),
        ));
    }

    // Optional lightweight PostgreSQL summary export
    let pg_summary = if include_migrations {
        let persons_count: i64 = sqlx::query_scalar("SELECT COUNT(*)::BIGINT FROM persons")
            .fetch_one(state.pg.pool())
            .await
            .unwrap_or(0);
        let faces_count: i64 = sqlx::query_scalar("SELECT COUNT(*)::BIGINT FROM faces")
            .fetch_one(state.pg.pool())
            .await
            .unwrap_or(0);
        let inv_count: i64 = sqlx::query_scalar("SELECT COUNT(*)::BIGINT FROM investigations")
            .fetch_one(state.pg.pool())
            .await
            .unwrap_or(0);
        Some(json!({
            "exported_at": chrono::Utc::now().to_rfc3339(),
            "database_url": paths.database_url,
            "qdrant_url": paths.qdrant_url,
            "counts": {
                "persons": persons_count,
                "faces": faces_count,
                "investigations": inv_count
            }
        }))
    } else {
        None
    };

    let export_result = tokio::task::spawn_blocking(move || -> AppResult<Value> {
        let temp_dir_guard;
        let dest_root: PathBuf = if remote {
            temp_dir_guard = tempfile::Builder::new()
                .prefix("markush_export_")
                .tempdir()
                .map_err(|e| AppError::Storage(std::io::Error::new(std::io::ErrorKind::Other, format!("Temp dir error: {e}"))))?;
            temp_dir_guard.path().to_path_buf()
        } else {
            let p = PathBuf::from(&target);
            std::fs::create_dir_all(&p)
                .map_err(|e| AppError::Storage(std::io::Error::new(std::io::ErrorKind::Other, format!("Cannot create export directory '{}': {e}", p.display()))))?;
            p
        };

        let mut storage_files = 0u64;
        let mut storage_bytes = 0u64;
        let mut migrations_files = 0u64;
        let mut migrations_bytes = 0u64;
        let mut models_files = 0u64;
        let mut models_bytes = 0u64;

        if include_storage {
            let (f, b) = copy_dir_recursive(&resolve_path(&paths.storage_root), &dest_root.join("storage"))
                .map_err(|e| AppError::Storage(std::io::Error::new(std::io::ErrorKind::Other, format!("Storage export failed: {e}"))))?;
            storage_files = f;
            storage_bytes = b;
        }

        if include_migrations {
            let mig_dst = dest_root.join("migrations");
            let (f, b) = copy_dir_recursive(&resolve_path(&paths.migrations_path), &mig_dst)
                .map_err(|e| AppError::Storage(std::io::Error::new(std::io::ErrorKind::Other, format!("Migrations export failed: {e}"))))?;
            migrations_files = f;
            migrations_bytes = b;
            if let Some(summary) = pg_summary {
                let snap = serde_json::to_string_pretty(&summary).unwrap_or_default();
                let _ = std::fs::write(dest_root.join("postgres_snapshot.json"), snap);
            }
        }

        if include_models {
            let (f, b) = copy_dir_recursive(&resolve_path(&paths.models_path), &dest_root.join("models"))
                .map_err(|e| AppError::Storage(std::io::Error::new(std::io::ErrorKind::Other, format!("Models export failed: {e}"))))?;
            models_files = f;
            models_bytes = b;
        }

        let total_bytes = storage_bytes + migrations_bytes + models_bytes;
        let manifest = json!({
            "exported_at": chrono::Utc::now().to_rfc3339(),
            "target": target,
            "is_remote": remote,
            "storage_files": storage_files,
            "storage_bytes": storage_bytes,
            "migrations_files": migrations_files,
            "migrations_bytes": migrations_bytes,
            "models_files": models_files,
            "models_bytes": models_bytes,
            "total_bytes": total_bytes
        });

        let manifest_path = dest_root.join("export_manifest.json");
        let _ = std::fs::write(
            &manifest_path,
            serde_json::to_string_pretty(&manifest).unwrap_or_default(),
        );

        if remote {
            let src_arg = format!("{}/", dest_root.display());
            let out = std::process::Command::new("rsync")
                .args(["-az", "--mkpath", &src_arg, &target])
                .output()
                .map_err(|e| AppError::Storage(std::io::Error::new(std::io::ErrorKind::Other, format!("Failed to launch rsync for remote server export: {e}"))))?;

            if !out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr);
                return Err(AppError::Storage(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    format!("Remote transfer to '{}' failed: {}", target, stderr.trim()),
                )));
            }
        }

        Ok(manifest)
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))??;

    Ok(Json(export_result))
}

fn dir_stats_recursive(path: &Path) -> (u64, u64) {
    if !path.exists() {
        return (0, 0);
    }
    let mut files = 0u64;
    let mut bytes = 0u64;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            if let Ok(ft) = entry.file_type() {
                if ft.is_dir() {
                    let (f, b) = dir_stats_recursive(&entry.path());
                    files += f;
                    bytes += b;
                } else if ft.is_file() {
                    files += 1;
                    bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
                }
            }
        }
    }
    (files, bytes)
}

/// GET /api/v1/admin/storage-usage
/// Exact disk usage breakdown per category for the active user + shared models/migrations (cached 60s).
pub async fn get_storage_usage(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    {
        let cache = state.storage_usage_cache.read().await;
        if let Some((cached_at, val)) = cache.get(&user_id) {
            if cached_at.elapsed() < std::time::Duration::from_secs(60) {
                return Ok(Json(val.clone()));
            }
        }
    }
    let paths = PersistedPathConfig::load_or_default();

    let usage = tokio::task::spawn_blocking(move || {
        let user_root = resolve_path(&paths.storage_root).join(user_id.to_string());
        let categories = [
            ("faces", "faces/ (Face Crops)", user_root.join("faces")),
            ("raw", "raw/ (Original Photos & Videos)", user_root.join("raw")),
            ("frames", "frames/ (Video Keyframes)", user_root.join("frames")),
            ("investigations", "investigations/ (Evidence & Case Docs)", user_root.join("investigations")),
            ("person_files", "person_files/ (Profile Attachments)", user_root.join("person_files")),
            ("history", "history/ (Saved Match Snapshots)", user_root.join("history")),
            ("staging", "staging/ (Pending Review Crops)", user_root.join("staging")),
            ("models", "models/ (ONNX Neural Networks)", resolve_path(&paths.models_path)),
            ("migrations", "migrations/ (SQL Schemas)", resolve_path(&paths.migrations_path)),
        ];

        let mut items = Vec::new();
        let mut total_files = 0u64;
        let mut total_bytes = 0u64;
        for (key, label, dir) in categories {
            let (files, bytes) = dir_stats_recursive(&dir);
            total_files += files;
            total_bytes += bytes;
            items.push(json!({
                "key": key,
                "label": label,
                "path": dir.to_string_lossy(),
                "files": files,
                "bytes": bytes
            }));
        }

        json!({
            "categories": items,
            "total_files": total_files,
            "total_bytes": total_bytes
        })
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;

    {
        let mut cache = state.storage_usage_cache.write().await;
        cache.insert(user_id, (std::time::Instant::now(), usage.clone()));
    }

    Ok(Json(usage))
}

/// GET /api/v1/admin/integrity
/// Scans for orphaned Qdrant vectors, missing face crop files on disk, and out-of-sync person face_count values.
pub async fn check_integrity(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let storage_root = state.config.storage_root.clone();

    let db_faces: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
        "SELECT id, qdrant_point_id, crop_path FROM faces WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let db_media: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, storage_path FROM media_files WHERE user_id = $1 AND storage_path != 'investigation_batch'",
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let face_count_mismatches: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::BIGINT
        FROM persons p
        WHERE p.user_id = $1
          AND p.face_count != (SELECT COUNT(*)::INT FROM faces f WHERE f.person_id = p.id AND f.user_id = $1)
        "#,
    )
    .bind(user_id)
    .fetch_one(state.pg.pool())
    .await?;

    let qdrant_points = state.qdrant.list_user_point_ids(user_id).await?;
    let db_point_set: HashSet<Uuid> = db_faces.iter().map(|(_, q, _)| *q).collect();
    let qdrant_point_set: HashSet<Uuid> = qdrant_points.iter().copied().collect();

    let orphaned_qdrant_vectors = qdrant_points
        .iter()
        .filter(|qid| !db_point_set.contains(qid))
        .count();

    let missing_qdrant_vectors = db_faces
        .iter()
        .filter(|(_, qid, _)| !qdrant_point_set.contains(qid))
        .count();

    let (missing_disk_files, missing_media_files) = tokio::task::spawn_blocking(move || {
        let missing_faces = db_faces
            .into_iter()
            .filter(|(_, _, crop)| !storage_root.join(crop).exists())
            .count();
        let missing_media = db_media
            .into_iter()
            .filter(|(_, path)| !storage_root.join(path).exists())
            .count();
        (missing_faces, missing_media)
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;

    Ok(Json(json!({
        "healthy": orphaned_qdrant_vectors == 0
            && missing_qdrant_vectors == 0
            && missing_disk_files == 0
            && missing_media_files == 0
            && face_count_mismatches == 0,
        "db_faces_checked": db_point_set.len(),
        "qdrant_vectors_checked": qdrant_point_set.len(),
        "orphaned_qdrant_vectors": orphaned_qdrant_vectors,
        "missing_qdrant_vectors": missing_qdrant_vectors,
        "missing_disk_files": missing_disk_files,
        "missing_media_files": missing_media_files,
        "face_count_mismatches": face_count_mismatches
    })))
}

pub async fn run_integrity_repair_for_user(
    pg: &crate::db::PostgresRepo,
    qdrant: &crate::db::VectorRepo,
    storage_root: &Path,
    user_id: Uuid,
) -> AppResult<Value> {
    let storage_root_owned = storage_root.to_path_buf();
    let db_faces: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
        "SELECT id, qdrant_point_id, crop_path FROM faces WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(pg.pool())
    .await?;

    let db_point_set: HashSet<Uuid> = db_faces.iter().map(|(_, q, _)| *q).collect();
    let qdrant_points = qdrant.list_user_point_ids(user_id).await?;
    let orphan_qids: Vec<Uuid> = qdrant_points
        .into_iter()
        .filter(|qid| !db_point_set.contains(qid))
        .collect();

    let deleted_orphan_vectors = orphan_qids.len();
    for chunk in orphan_qids.chunks(200) {
        qdrant.delete_points_by_ids(chunk).await?;
    }

    let db_crop_set: HashSet<String> = db_faces.iter().map(|(_, _, c)| c.clone()).collect();
    let sr_for_missing = storage_root_owned.clone();
    let missing_rows: Vec<(Uuid, Uuid)> = tokio::task::spawn_blocking(move || {
        db_faces
            .into_iter()
            .filter(|(_, _, crop)| !sr_for_missing.join(crop).exists())
            .map(|(fid, qid, _)| (fid, qid))
            .collect()
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;

    let deleted_missing_faces = missing_rows.len();
    if !missing_rows.is_empty() {
        let missing_fids: Vec<Uuid> = missing_rows.iter().map(|(f, _)| *f).collect();
        let missing_qids: Vec<Uuid> = missing_rows.iter().map(|(_, q)| *q).collect();
        sqlx::query("DELETE FROM faces WHERE user_id = $1 AND id = ANY($2)")
            .bind(user_id)
            .bind(&missing_fids)
            .execute(pg.pool())
            .await?;
        for chunk in missing_qids.chunks(200) {
            let _ = qdrant.delete_points_by_ids(chunk).await;
        }
    }

    // Also remove orphaned crop files in `<user_id>/faces/` with no matching DB row
    let faces_dir = storage_root_owned.join(user_id.to_string()).join("faces");
    let sr_for_orphan = storage_root_owned.clone();
    let deleted_orphan_files = tokio::task::spawn_blocking(move || {
        let mut deleted = 0usize;
        if let Ok(person_dirs) = std::fs::read_dir(&faces_dir) {
            for p_entry in person_dirs.flatten() {
                let p_path = p_entry.path();
                if p_path.is_dir() {
                    if let Ok(files) = std::fs::read_dir(&p_path) {
                        for f_entry in files.flatten() {
                            let f_path = f_entry.path();
                            if f_path.is_file() {
                                if let Ok(rel) = f_path.strip_prefix(&sr_for_orphan) {
                                    let rel_str = rel.to_string_lossy().replace('\\', "/");
                                    if !db_crop_set.contains(&rel_str) {
                                        if std::fs::remove_file(&f_path).is_ok() {
                                            deleted += 1;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        deleted
    })
    .await
    .unwrap_or(0);

    // Remove media_files rows whose original media file no longer exists on disk (and their faces/vectors)
    let db_media: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, storage_path FROM media_files WHERE user_id = $1 AND storage_path != 'investigation_batch'",
    )
    .bind(user_id)
    .fetch_all(pg.pool())
    .await?;
    let sr_for_media = storage_root_owned.clone();
    let missing_media_ids: Vec<Uuid> = tokio::task::spawn_blocking(move || {
        db_media
            .into_iter()
            .filter(|(_, path)| !sr_for_media.join(path).exists())
            .map(|(mid, _)| mid)
            .collect()
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;

    let deleted_missing_media = missing_media_ids.len();
    if !missing_media_ids.is_empty() {
        let media_face_qids: Vec<Uuid> = sqlx::query_scalar(
            "SELECT qdrant_point_id FROM faces WHERE user_id = $1 AND media_id = ANY($2)",
        )
        .bind(user_id)
        .bind(&missing_media_ids)
        .fetch_all(pg.pool())
        .await
        .unwrap_or_default();
        for chunk in media_face_qids.chunks(200) {
            let _ = qdrant.delete_points_by_ids(chunk).await;
        }
        sqlx::query("DELETE FROM faces WHERE user_id = $1 AND media_id = ANY($2)")
            .bind(user_id)
            .bind(&missing_media_ids)
            .execute(pg.pool())
            .await?;
        sqlx::query("DELETE FROM media_files WHERE user_id = $1 AND id = ANY($2)")
            .bind(user_id)
            .bind(&missing_media_ids)
            .execute(pg.pool())
            .await?;
    }

    // Repair persons.primary_face_path when its crop row was deleted
    let repaired_primary_faces = sqlx::query(
        r#"
        UPDATE persons p
        SET primary_face_path = (
                SELECT f.crop_path
                FROM faces f
                WHERE f.person_id = p.id AND f.user_id = $1
                ORDER BY f.quality_score DESC, f.created_at DESC
                LIMIT 1
            ),
            updated_at = NOW()
        WHERE p.user_id = $1
          AND p.primary_face_path IS NOT NULL
          AND NOT EXISTS (
              SELECT 1 FROM faces f
              WHERE f.person_id = p.id
                AND f.user_id = $1
                AND f.crop_path = p.primary_face_path
          )
        "#,
    )
    .bind(user_id)
    .execute(pg.pool())
    .await?
    .rows_affected();

    // Recalculate persons.face_count accurately
    let fixed_face_counts = sqlx::query(
        r#"
        UPDATE persons p
        SET face_count = (SELECT COUNT(*)::INT FROM faces f WHERE f.person_id = p.id AND f.user_id = $1),
            updated_at = NOW()
        WHERE p.user_id = $1
          AND p.face_count != (SELECT COUNT(*)::INT FROM faces f WHERE f.person_id = p.id AND f.user_id = $1)
        "#,
    )
    .bind(user_id)
    .execute(pg.pool())
    .await?
    .rows_affected();

    Ok(json!({
        "deleted_orphan_vectors": deleted_orphan_vectors,
        "deleted_missing_faces": deleted_missing_faces,
        "deleted_missing_media": deleted_missing_media,
        "deleted_orphan_files": deleted_orphan_files,
        "repaired_primary_faces": repaired_primary_faces,
        "fixed_face_counts": fixed_face_counts
    }))
}

/// POST /api/v1/admin/integrity/repair
/// Repairs out-of-sync person face_count values, deletes orphaned Qdrant vectors,
/// removes face rows whose crop files no longer exist on disk, and deletes orphan crop files.
pub async fn repair_integrity(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let res = run_integrity_repair_for_user(
        &state.pg,
        &state.qdrant,
        &state.config.storage_root,
        user_id,
    )
    .await?;
    Ok(Json(res))
}

/// GET /api/v1/admin/audit-log
/// Returns recent forensic audit log entries for compliance & investigation review.
pub async fn get_audit_log(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    #[derive(Serialize, sqlx::FromRow)]
    struct AuditRow {
        id: i64,
        user_id: String,
        actor_ip: Option<String>,
        action: String,
        target_type: Option<String>,
        target_id: Option<Uuid>,
        metadata: Value,
        created_at: chrono::DateTime<chrono::Utc>,
    }

    let rows = sqlx::query_as::<_, AuditRow>(
        r#"
        SELECT id, user_id, actor_ip, action, target_type, target_id, metadata, created_at
        FROM audit_log
        ORDER BY id DESC
        LIMIT 200
        "#,
    )
    .fetch_all(state.pg.pool())
    .await?;

    Ok(Json(json!({ "entries": rows })))
}

/// POST /api/v1/admin/recompute-centroids
/// Computes quality-weighted L2-normalized mean centroid vectors for every unlinked person
/// directly from existing Qdrant embeddings (no image re-scan required).
pub async fn recompute_centroids(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let rows: Vec<(Uuid, Uuid, f32)> = sqlx::query_as(
        r#"
        SELECT f.person_id, f.qdrant_point_id, f.quality_score
        FROM faces f
        JOIN persons p ON p.id = f.person_id AND p.user_id = f.user_id
        WHERE f.user_id = $1 AND p.linked_to_person_id IS NULL
        ORDER BY f.person_id
        "#,
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let mut grouped: std::collections::HashMap<Uuid, Vec<(Uuid, f32)>> =
        std::collections::HashMap::new();
    for (person_id, qid, qual) in rows {
        grouped.entry(person_id).or_default().push((qid, qual));
    }

    let total_persons = grouped.len();
    let mut updated_centroids = 0usize;
    for (person_id, points) in grouped {
        if state
            .qdrant
            .upsert_person_centroid(user_id, person_id, &points)
            .await?
        {
            updated_centroids += 1;
        }
    }

    Ok(Json(json!({
        "total_persons": total_persons,
        "updated_centroids": updated_centroids
    })))
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct RescanProgress {
    pub status: String,
    pub total: usize,
    pub processed: usize,
    pub updated: usize,
    pub failed: usize,
    pub model_version: String,
    pub stale_count: i64,
    pub error: Option<String>,
}

fn rescan_store() -> &'static tokio::sync::RwLock<std::collections::HashMap<Uuid, RescanProgress>> {
    static STORE: std::sync::OnceLock<
        tokio::sync::RwLock<std::collections::HashMap<Uuid, RescanProgress>>,
    > = std::sync::OnceLock::new();
    STORE.get_or_init(|| tokio::sync::RwLock::new(std::collections::HashMap::new()))
}

async fn count_stale_faces(pool: &sqlx::PgPool, user_id: Uuid, model_version: &str) -> i64 {
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM faces WHERE user_id = $1 AND model_version IS DISTINCT FROM $2",
    )
    .bind(user_id)
    .bind(model_version)
    .fetch_one(pool)
    .await
    .unwrap_or(0)
}

pub async fn get_qdrant_rescan_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let active_model = state.ml.model_version().to_string();
    let stale_count = count_stale_faces(state.pg.pool(), user_id, &active_model).await;
    let guard = rescan_store().read().await;
    let mut progress = guard.get(&user_id).cloned().unwrap_or_else(|| RescanProgress {
        status: "idle".to_string(),
        ..Default::default()
    });
    progress.model_version = active_model;
    progress.stale_count = stale_count;
    Ok(Json(json!(progress)))
}

#[derive(Debug, Deserialize, Default)]
pub struct RescanQuery {
    pub only_stale: Option<bool>,
}

pub async fn start_qdrant_rescan(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<RescanQuery>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let active_model = state.ml.model_version().to_string();
    let only_stale = query.only_stale.unwrap_or(false);

    {
        let guard = rescan_store().read().await;
        if let Some(curr) = guard.get(&user_id) {
            if curr.status == "running" {
                return Ok(Json(json!(curr)));
            }
        }
    }

    let rows: Vec<(Uuid, Uuid, Uuid, Uuid, String)> = if only_stale {
        sqlx::query_as(
            "SELECT id, qdrant_point_id, person_id, media_id, crop_path FROM faces WHERE user_id = $1 AND model_version IS DISTINCT FROM $2 ORDER BY created_at ASC",
        )
        .bind(user_id)
        .bind(&active_model)
        .fetch_all(state.pg.pool())
        .await?
    } else {
        sqlx::query_as(
            "SELECT id, qdrant_point_id, person_id, media_id, crop_path FROM faces WHERE user_id = $1 ORDER BY created_at ASC",
        )
        .bind(user_id)
        .fetch_all(state.pg.pool())
        .await?
    };

    let total = rows.len();
    let stale_count = count_stale_faces(state.pg.pool(), user_id, &active_model).await;
    let initial = RescanProgress {
        status: if total == 0 {
            "completed".to_string()
        } else {
            "running".to_string()
        },
        total,
        processed: 0,
        updated: 0,
        failed: 0,
        model_version: active_model.clone(),
        stale_count,
        error: None,
    };

    {
        let mut guard = rescan_store().write().await;
        guard.insert(user_id, initial.clone());
    }

    if total == 0 {
        return Ok(Json(json!(initial)));
    }

    let state_bg = state.clone();
    tokio::spawn(async move {
        let storage_root = state_bg.config.storage_root.clone();
        let mut join_set = tokio::task::JoinSet::new();
        let concurrency = 4usize;
        let mut iter = rows.into_iter();

        let spawn_one = |join_set: &mut tokio::task::JoinSet<bool>,
                         row: (Uuid, Uuid, Uuid, Uuid, String)| {
            let state_w = state_bg.clone();
            let sr = storage_root.clone();
            let model_v = active_model.clone();
            join_set.spawn(async move {
                let (face_id, qdrant_point_id, person_id, media_id, crop_path) = row;
                let full_path = sr.join(&crop_path);
                let ml = state_w.ml.clone();
                let emb_res = tokio::task::spawn_blocking(move || -> AppResult<Vec<f32>> {
                    let bytes = std::fs::read(&full_path)
                        .map_err(|e| AppError::Ml(format!("Read crop failed: {e}")))?;
                    let img = image::load_from_memory(&bytes)
                        .map_err(|e| AppError::Ml(format!("Decode crop failed: {e}")))?;
                    ml.embed_crop_image(&img)
                })
                .await;

                match emb_res {
                    Ok(Ok(embedding)) => {
                        let upserted = state_w
                            .qdrant
                            .upsert_face(qdrant_point_id, user_id, person_id, media_id, embedding)
                            .await
                            .is_ok();
                        if upserted {
                            let _ = sqlx::query(
                                "UPDATE faces SET model_version = $1 WHERE id = $2 AND user_id = $3",
                            )
                            .bind(&model_v)
                            .bind(face_id)
                            .bind(user_id)
                            .execute(state_w.pg.pool())
                            .await;
                        }
                        upserted
                    }
                    _ => false,
                }
            });
        };

        for _ in 0..concurrency {
            if let Some(row) = iter.next() {
                spawn_one(&mut join_set, row);
            }
        }

        while let Some(res) = join_set.join_next().await {
            let ok = res.unwrap_or(false);
            if let Some(row) = iter.next() {
                spawn_one(&mut join_set, row);
            }
            let mut guard = rescan_store().write().await;
            if let Some(p) = guard.get_mut(&user_id) {
                p.processed += 1;
                if ok {
                    p.updated += 1;
                    if p.stale_count > 0 {
                        p.stale_count -= 1;
                    }
                } else {
                    p.failed += 1;
                }
            }
        }

        let remaining_stale = count_stale_faces(state_bg.pg.pool(), user_id, &active_model).await;
        let mut guard = rescan_store().write().await;
        if let Some(p) = guard.get_mut(&user_id) {
            p.stale_count = remaining_stale;
            p.status = "completed".to_string();
        }
    });

    Ok(Json(json!(initial)))
}

pub async fn reembed_single_face(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(face_id): axum::extract::Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let active_model = state.ml.model_version().to_string();

    let row: Option<(Uuid, Uuid, Uuid, String)> = sqlx::query_as(
        "SELECT qdrant_point_id, person_id, media_id, crop_path FROM faces WHERE id = $1 AND user_id = $2",
    )
    .bind(face_id)
    .bind(user_id)
    .fetch_optional(state.pg.pool())
    .await?;

    let (qdrant_point_id, person_id, media_id, crop_path) =
        row.ok_or_else(|| AppError::NotFound("Face record not found".to_string()))?;

    let full_path = state.config.storage_root.join(&crop_path);
    let ml = state.ml.clone();
    let embedding = tokio::task::spawn_blocking(move || -> AppResult<Vec<f32>> {
        let bytes = std::fs::read(&full_path)
            .map_err(|e| AppError::Ml(format!("Read crop failed: {e}")))?;
        let img = image::load_from_memory(&bytes)
            .map_err(|e| AppError::Ml(format!("Decode crop failed: {e}")))?;
        ml.embed_crop_image(&img)
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))??;

    state
        .qdrant
        .upsert_face(qdrant_point_id, user_id, person_id, media_id, embedding)
        .await?;

    sqlx::query("UPDATE faces SET model_version = $1 WHERE id = $2 AND user_id = $3")
        .bind(&active_model)
        .bind(face_id)
        .bind(user_id)
        .execute(state.pg.pool())
        .await?;

    Ok(Json(json!({
        "face_id": face_id,
        "model_version": active_model,
        "updated": true
    })))
}

