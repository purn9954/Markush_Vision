use std::env;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const PATH_CONFIG_FILE: &str = "./data/system_paths.json";

fn project_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

pub fn resolve_path(raw: &str) -> PathBuf {
    let p = PathBuf::from(raw);
    if p.is_absolute() || p.exists() {
        return p;
    }
    let from_root = project_root().join(raw.trim_start_matches("./"));
    if from_root.exists() || project_root().exists() {
        return from_root;
    }
    p
}

fn active_path_config_file() -> PathBuf {
    let local = PathBuf::from(PATH_CONFIG_FILE);
    if local.exists() || project_root() == std::env::current_dir().unwrap_or_default().as_path() {
        return local;
    }
    project_root().join("data/system_paths.json")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedPathConfig {
    pub storage_root: String,
    pub migrations_path: String,
    pub models_path: String,
    pub database_url: String,
    pub qdrant_url: String,
}

impl PersistedPathConfig {
    pub fn from_env_defaults() -> Self {
        let det = env_or("DETECTOR_MODEL_PATH", "./models/det_10g.onnx".to_string());
        let models_dir = Path::new(&det)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "./models".to_string());

        Self {
            storage_root: env_or("STORAGE_ROOT", "./data/storage".to_string()),
            migrations_path: env_or("MIGRATIONS_PATH", "./migrations".to_string()),
            models_path: env_or("MODELS_PATH", models_dir),
            database_url: env::var("DATABASE_URL")
                .unwrap_or_else(|_| "postgres://face_user:face_pass@localhost:5433/face_db".to_string()),
            qdrant_url: env_or("QDRANT_URL", "http://localhost:6334".to_string()),
        }
    }

    pub fn load_or_default() -> Self {
        let defaults = Self::from_env_defaults();
        let cfg_file = active_path_config_file();
        if let Ok(raw) = std::fs::read_to_string(&cfg_file) {
            if let Ok(parsed) = serde_json::from_str::<PersistedPathConfig>(&raw) {
                return Self {
                    storage_root: if parsed.storage_root.trim().is_empty() { defaults.storage_root } else { parsed.storage_root },
                    migrations_path: if parsed.migrations_path.trim().is_empty() { defaults.migrations_path } else { parsed.migrations_path },
                    models_path: if parsed.models_path.trim().is_empty() { defaults.models_path } else { parsed.models_path },
                    database_url: if parsed.database_url.trim().is_empty() { defaults.database_url } else { parsed.database_url },
                    qdrant_url: if parsed.qdrant_url.trim().is_empty() { defaults.qdrant_url } else { parsed.qdrant_url },
                };
            }
        }
        defaults
    }

    pub fn save_to_disk(&self) -> std::io::Result<()> {
        let cfg_file = active_path_config_file();
        if let Some(parent) = cfg_file.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        std::fs::write(cfg_file, json)
    }
}

/// Typed application configuration loaded from environment variables (overridden by persisted UI paths if saved).
#[derive(Debug, Clone)]
pub struct AppConfig {
    pub server_host: String,
    pub server_port: u16,
    pub max_upload_size_bytes: usize,

    pub database_url: String,
    pub db_max_connections: u32,

    pub qdrant_url: String,
    pub qdrant_collection: String,

    pub storage_root: PathBuf,
    pub migrations_path: PathBuf,
    pub models_path: PathBuf,

    pub detector_model_path: PathBuf,
    pub embedder_model_path: PathBuf,
    pub face_det_threshold: f32,
    pub face_nms_threshold: f32,
    pub face_match_threshold: f32,
    pub min_face_size_px: u32,

    pub video_sample_fps: f32,
    pub video_intra_dedup_threshold: f32,

    pub worker_concurrency: usize,
}

impl AppConfig {
    pub fn from_env() -> anyhow::Result<Self> {
        if dotenvy::dotenv().is_err() {
            let _ = dotenvy::from_path(project_root().join(".env"));
        }

        let max_upload_mb: usize = env_or("MAX_UPLOAD_SIZE_MB", 500);
        let paths = PersistedPathConfig::load_or_default();

        let det_name = Path::new(&env_or("DETECTOR_MODEL_PATH", "./models/det_10g.onnx".to_string()))
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "det_10g.onnx".to_string());
        let emb_name = Path::new(&env_or("EMBEDDER_MODEL_PATH", "./models/glintr100.onnx".to_string()))
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "glintr100.onnx".to_string());

        let models_dir = resolve_path(&paths.models_path);

        Ok(Self {
            server_host: env_or("SERVER_HOST", "0.0.0.0".to_string()),
            server_port: env_or("SERVER_PORT", 8080),
            max_upload_size_bytes: max_upload_mb * 1024 * 1024,

            database_url: paths.database_url,
            db_max_connections: env_or("DB_MAX_CONNECTIONS", 50),

            qdrant_url: paths.qdrant_url,
            qdrant_collection: env_or("QDRANT_COLLECTION", "face_embeddings".to_string()),

            storage_root: resolve_path(&paths.storage_root),
            migrations_path: resolve_path(&paths.migrations_path),
            models_path: models_dir.clone(),

            detector_model_path: models_dir.join(det_name),
            embedder_model_path: models_dir.join(emb_name),
            face_det_threshold: env_or("FACE_DET_THRESHOLD", 0.45),
            face_nms_threshold: env_or("FACE_NMS_THRESHOLD", 0.40),
            face_match_threshold: env_or("FACE_MATCH_THRESHOLD", 0.45),
            min_face_size_px: env_or("MIN_FACE_SIZE_PX", 12),

            video_sample_fps: env_or("VIDEO_SAMPLE_FPS", 1.0),
            video_intra_dedup_threshold: env_or("VIDEO_INTRA_DEDUP_THRESHOLD", 0.70),

            worker_concurrency: env_or("WORKER_CONCURRENCY", 4),
        })
    }
}

fn env_or<T: std::str::FromStr>(key: &str, default: T) -> T {
    env::var(key)
        .ok()
        .and_then(|v| v.parse::<T>().ok())
        .unwrap_or(default)
}

