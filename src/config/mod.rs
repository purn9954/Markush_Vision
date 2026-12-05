use std::env;
use std::path::PathBuf;

/// Typed application configuration loaded from environment variables.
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
        let _ = dotenvy::dotenv();

        let max_upload_mb: usize = env_or("MAX_UPLOAD_SIZE_MB", 500);

        Ok(Self {
            server_host: env_or("SERVER_HOST", "0.0.0.0".to_string()),
            server_port: env_or("SERVER_PORT", 8080),
            max_upload_size_bytes: max_upload_mb * 1024 * 1024,

            database_url: env::var("DATABASE_URL")
                .unwrap_or_else(|_| "postgres://face_user:face_pass@localhost:5432/face_db".to_string()),
            db_max_connections: env_or("DB_MAX_CONNECTIONS", 50),

            qdrant_url: env_or("QDRANT_URL", "http://localhost:6334".to_string()),
            qdrant_collection: env_or("QDRANT_COLLECTION", "face_embeddings".to_string()),

            storage_root: PathBuf::from(env_or("STORAGE_ROOT", "./data/storage".to_string())),

            detector_model_path: PathBuf::from(env_or(
                "DETECTOR_MODEL_PATH",
                "./models/det_10g.onnx".to_string(),
            )),
            embedder_model_path: PathBuf::from(env_or(
                "EMBEDDER_MODEL_PATH",
                "./models/w600k_r50.onnx".to_string(),
            )),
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

