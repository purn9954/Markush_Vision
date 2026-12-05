mod api;
mod config;
mod db;
mod error;
mod ml;
mod storage;
mod video;
mod worker;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;

use tokio::sync::RwLock;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use api::{admin::RuntimeSettings, build_router, AppState};
use config::AppConfig;
use db::{PostgresRepo, VectorRepo};
use ml::FacePipeline;
use storage::StorageService;
use worker::{processor::WorkerContext, spawn_worker_pool};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "face_recognition_backend=info,tower_http=info".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let cfg = AppConfig::from_env()?;

    tracing::info!("Connecting to PostgreSQL (max_connections={})", cfg.db_max_connections);
    let pg = PostgresRepo::connect(&cfg.database_url, cfg.db_max_connections).await?;

    tracing::info!("Connecting to Qdrant at {}", cfg.qdrant_url);
    let qdrant = VectorRepo::connect(&cfg.qdrant_url, &cfg.qdrant_collection).await?;

    let storage = StorageService::new(cfg.storage_root.clone()).await?;

    tracing::info!(
        "Loading neural network models: detector={:?}, embedder={:?}",
        cfg.detector_model_path,
        cfg.embedder_model_path
    );
    let ml = Arc::new(FacePipeline::load(
        &cfg.detector_model_path,
        &cfg.embedder_model_path,
        cfg.face_det_threshold,
        cfg.face_nms_threshold,
        cfg.min_face_size_px,
    )?);

    let settings = Arc::new(RwLock::new(RuntimeSettings::from(&cfg)));

    let worker_ctx = Arc::new(WorkerContext {
        config: cfg.clone(),
        settings: Arc::clone(&settings),
        pg: pg.clone(),
        qdrant: qdrant.clone(),
        storage: storage.clone(),
        ml: Arc::clone(&ml),
    });
    spawn_worker_pool(worker_ctx, cfg.worker_concurrency);

    let app_state = AppState {
        config: cfg.clone(),
        settings,
        pg,
        qdrant,
        storage,
        ml,
        staging: Arc::new(RwLock::new(HashMap::new())),
    };

    let router = build_router(app_state);
    let addr: SocketAddr = format!("{}:{}", cfg.server_host, cfg.server_port).parse()?;
    tracing::info!("Backend API listening on http://{}", addr);

    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, router).await?;

    Ok(())
}

