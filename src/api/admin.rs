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
/// Exact disk usage breakdown per category for the active user + shared models/migrations.
pub async fn get_storage_usage(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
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

    let missing_disk_files = tokio::task::spawn_blocking(move || {
        db_faces
            .into_iter()
            .filter(|(_, _, crop)| !storage_root.join(crop).exists())
            .count()
    })
    .await
    .map_err(|e| AppError::Internal(e.into()))?;

    Ok(Json(json!({
        "healthy": orphaned_qdrant_vectors == 0
            && missing_qdrant_vectors == 0
            && missing_disk_files == 0
            && face_count_mismatches == 0,
        "db_faces_checked": db_point_set.len(),
        "qdrant_vectors_checked": qdrant_point_set.len(),
        "orphaned_qdrant_vectors": orphaned_qdrant_vectors,
        "missing_qdrant_vectors": missing_qdrant_vectors,
        "missing_disk_files": missing_disk_files,
        "face_count_mismatches": face_count_mismatches
    })))
}

/// POST /api/v1/admin/integrity/repair
/// Repairs out-of-sync person face_count values, deletes orphaned Qdrant vectors,
/// and removes face rows whose crop files no longer exist on disk.
pub async fn repair_integrity(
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

    let db_point_set: HashSet<Uuid> = db_faces.iter().map(|(_, q, _)| *q).collect();
    let qdrant_points = state.qdrant.list_user_point_ids(user_id).await?;
    let orphan_qids: Vec<Uuid> = qdrant_points
        .into_iter()
        .filter(|qid| !db_point_set.contains(qid))
        .collect();

    let deleted_orphan_vectors = orphan_qids.len();
    for chunk in orphan_qids.chunks(200) {
        state.qdrant.delete_points_by_ids(chunk).await?;
    }

    let missing_rows: Vec<(Uuid, Uuid)> = tokio::task::spawn_blocking(move || {
        db_faces
            .into_iter()
            .filter(|(_, _, crop)| !storage_root.join(crop).exists())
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
            .execute(state.pg.pool())
            .await?;
        for chunk in missing_qids.chunks(200) {
            let _ = state.qdrant.delete_points_by_ids(chunk).await;
        }
    }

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
    .execute(state.pg.pool())
    .await?
    .rows_affected();

    Ok(Json(json!({
        "deleted_orphan_vectors": deleted_orphan_vectors,
        "deleted_missing_faces": deleted_missing_faces,
        "fixed_face_counts": fixed_face_counts
    })))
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

