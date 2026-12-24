mod actors_import;
mod api;
mod cctv;
mod config;
mod db;
mod error;
mod imdb_wiki_import;
mod ml;
mod osint;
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
    api::auth::ensure_admin_auth_seeded(
        &pg,
        std::env::var("ADMIN_INITIAL_PASSWORD").ok().as_deref(),
    )
    .await?;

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

    let settings = Arc::new(RwLock::new(RuntimeSettings::load_or_default(&cfg)));

    let args: Vec<String> = std::env::args().collect();
    if let Some(pos) = args.iter().position(|a| a == "--import-actors") {
        let raw_dir = args
            .get(pos + 1)
            .map(String::as_str)
            .unwrap_or("/home/purn/datasets/movie/India_Actors_Dataset");
        let external_user_id = args
            .iter()
            .position(|a| a == "--user-id")
            .and_then(|i| args.get(i + 1))
            .map(String::as_str)
            .unwrap_or("user_1");
        let sync_wiki = args.iter().any(|a| a == "--sync-wiki");

        let app_state_opt = if sync_wiki {
            Some(AppState {
                config: cfg.clone(),
                settings: Arc::clone(&settings),
                pg: pg.clone(),
                qdrant: qdrant.clone(),
                storage: storage.clone(),
                ml: Arc::clone(&ml),
                staging: Arc::new(RwLock::new(HashMap::new())),
                storage_usage_cache: Arc::new(RwLock::new(HashMap::new())),
                cctv: Arc::new(cctv::CctvManager::new(
                    pg.clone(),
                    qdrant.clone(),
                    Arc::clone(&ml),
                    Arc::clone(&settings),
                )),
            })
        } else {
            None
        };

        actors_import::run_actors_import(
            pg,
            qdrant,
            storage,
            ml,
            std::path::Path::new(raw_dir),
            external_user_id,
            sync_wiki,
            app_state_opt,
        )
        .await?;
        return Ok(());
    }

    if let Some(pos) = args.iter().position(|a| a == "--import-imdb-wiki") {
        let raw_dir = args
            .get(pos + 1)
            .map(String::as_str)
            .unwrap_or("/home/purn/datasets/deepseek");
        let external_user_id = args
            .iter()
            .position(|a| a == "--user-id")
            .and_then(|i| args.get(i + 1))
            .map(String::as_str)
            .unwrap_or("user_1");
        let only = args
            .iter()
            .position(|a| a == "--only")
            .and_then(|i| args.get(i + 1))
            .map(String::as_str);
        let accurate = args.iter().any(|a| a == "--accurate");

        imdb_wiki_import::run_imdb_wiki_import(
            pg,
            qdrant,
            storage,
            ml,
            std::path::Path::new(raw_dir),
            external_user_id,
            only,
            !accurate,
            cfg.worker_concurrency,
        )
        .await?;
        return Ok(());
    }

    let worker_ctx = Arc::new(WorkerContext {
        config: cfg.clone(),
        settings: Arc::clone(&settings),
        pg: pg.clone(),
        qdrant: qdrant.clone(),
        storage: storage.clone(),
        ml: Arc::clone(&ml),
    });
    spawn_worker_pool(worker_ctx, cfg.worker_concurrency);

    // Background database maintenance & backup automation scheduler (checks every 15m)
    let sweep_pg = pg.clone();
    let sweep_qdrant = qdrant.clone();
    let sweep_cfg = cfg.clone();
    let sweep_settings = Arc::clone(&settings);
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(15 * 60));
        // Skip immediate startup tick
        interval.tick().await;
        let mut last_maint = std::time::Instant::now();
        let mut last_backup = std::time::Instant::now();
        loop {
            interval.tick().await;
            let cur_settings = sweep_settings.read().await.clone();

            if cur_settings.auto_maintenance_enabled {
                let due_secs = cur_settings.maintenance_interval_hours.clamp(1, 168) * 3600;
                if last_maint.elapsed().as_secs() >= due_secs {
                    match api::db_admin::run_maintenance_internal(
                        &sweep_pg,
                        &sweep_qdrant,
                        &sweep_cfg.storage_root,
                        &cur_settings,
                        false,
                        "system_auto",
                    )
                    .await
                    {
                        Ok(val) => {
                            last_maint = std::time::Instant::now();
                            tracing::info!(?val, "Scheduled database maintenance completed");
                        }
                        Err(e) => {
                            api::db_admin::automation_status_store()
                                .write()
                                .await
                                .last_maintenance_error = Some(e.to_string());
                            tracing::warn!(error = %e, "Scheduled database maintenance failed");
                        }
                    }
                }
            }

            if cur_settings.auto_backup_enabled {
                let due_secs = cur_settings.backup_interval_hours.clamp(1, 168) * 3600;
                if last_backup.elapsed().as_secs() >= due_secs {
                    match api::db_admin::run_backup_internal(
                        &sweep_cfg,
                        &sweep_pg,
                        &cur_settings,
                        "system_auto",
                    )
                    .await
                    {
                        Ok(manifest) => {
                            last_backup = std::time::Instant::now();
                            tracing::info!(file = %manifest.db_file, "Scheduled database backup completed");
                        }
                        Err(e) => {
                            api::db_admin::automation_status_store()
                                .write()
                                .await
                                .last_backup_error = Some(e.to_string());
                            tracing::warn!(error = %e, "Scheduled database backup failed");
                        }
                    }
                }
            }
        }
    });

    let cctv_mgr = Arc::new(cctv::CctvManager::new(
        pg.clone(),
        qdrant.clone(),
        Arc::clone(&ml),
        Arc::clone(&settings),
    ));
    cctv_mgr.sync_active_cameras().await;

    let app_state = AppState {
        config: cfg.clone(),
        settings,
        pg,
        qdrant,
        storage,
        ml,
        staging: Arc::new(RwLock::new(HashMap::new())),
        storage_usage_cache: Arc::new(RwLock::new(HashMap::new())),
        cctv: cctv_mgr,
    };

    let router = build_router(app_state);
    let addr: SocketAddr = format!("{}:{}", cfg.server_host, cfg.server_port).parse()?;
    tracing::info!("Backend API listening on http://{}", addr);

    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;

    Ok(())
}

