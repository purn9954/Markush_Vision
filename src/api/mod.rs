pub mod admin;
pub mod health;
pub mod investigations;
pub mod jobs;
pub mod media;
pub mod persons;
pub mod search;
pub mod web_archive;

use std::collections::HashMap;
use std::sync::Arc;

use axum::{
    extract::DefaultBodyLimit,
    http::{HeaderMap, Method},
    routing::{delete, get, patch, post},
    Router,
};
use tokio::sync::RwLock;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;
use tower_http::trace::TraceLayer;
use uuid::Uuid;

use crate::api::admin::RuntimeSettings;
use crate::config::AppConfig;
use crate::db::{PostgresRepo, VectorRepo};
use crate::error::{AppError, AppResult};
use crate::ml::{ExtractedFace, FacePipeline};
use crate::storage::StorageService;

#[derive(Clone)]
pub struct StagedUpload {
    pub user_id: Uuid,
    pub filename: String,
    pub mime_type: String,
    pub raw_storage_key: String,
    pub faces: Vec<ExtractedFace>,
}

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub settings: Arc<RwLock<RuntimeSettings>>,
    pub pg: PostgresRepo,
    pub qdrant: VectorRepo,
    pub storage: StorageService,
    pub ml: Arc<FacePipeline>,
    pub staging: Arc<RwLock<HashMap<Uuid, StagedUpload>>>,
}

/// Extracts `X-User-Id` header from the decoupled frontend request and ensures
/// the user exists in PostgreSQL (supporting 500+ users seamlessly).
pub async fn resolve_user(headers: &HeaderMap, pg: &PostgresRepo) -> AppResult<uuid::Uuid> {
    let external_id = headers
        .get("x-user-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("Missing X-User-Id header".to_string()))?;

    let user = pg.ensure_user(external_id).await?;
    Ok(user.id)
}

pub fn build_router(state: AppState) -> Router {
    let max_body = state.config.max_upload_size_bytes;

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE])
        .allow_headers(Any);

    let storage_root = state.config.storage_root.clone();

    Router::new()
        .route("/health", get(health::health))
        .route("/ready", get(health::ready))
        .route("/api/v1/media", get(media::list_media))
        .route("/api/v1/media/upload", post(media::upload_media))
        .route("/api/v1/media/preview", post(media::preview_media))
        .route("/api/v1/media/commit-staged", post(media::commit_staged_media))
        .route("/api/v1/media/staged/:id", delete(media::discard_staged_media))
        .route("/api/v1/media/import-folder", post(media::import_folder))
        .route("/api/v1/media/summary", get(media::get_media_summary))
        .route("/api/v1/stats", get(media::get_dashboard_stats))
        .route(
            "/api/v1/media/:id",
            get(media::get_media_status).delete(media::delete_media),
        )
        .route("/api/v1/media/:id/file", get(media::serve_media_file))
        .route("/api/v1/media/:id/reprocess", post(media::reprocess_media))
        .route(
            "/api/v1/persons",
            get(persons::list_persons).post(persons::create_person_manual),
        )
        .route(
            "/api/v1/persons/suggest-duplicates",
            post(persons::suggest_duplicates),
        )
        .route(
            "/api/v1/persons/co-appearances",
            get(persons::discover_co_appearances),
        )
        .route(
            "/api/v1/persons/co-appearances/auto-link",
            post(persons::auto_link_co_appearances),
        )
        .route(
            "/api/v1/persons/:id/co-appearances",
            get(persons::get_person_co_appearances),
        )
        .route(
            "/api/v1/persons/:id",
            get(persons::get_person_detail)
                .patch(persons::update_person)
                .delete(persons::delete_person),
        )
        .route(
            "/api/v1/persons/:id/avatar/:face_id",
            patch(persons::set_primary_avatar),
        )
        .route("/api/v1/persons/:id/links", post(persons::link_person))
        .route(
            "/api/v1/persons/:id/links/:target_id",
            delete(persons::unlink_person),
        )
        .route("/api/v1/persons/:id/files", post(persons::upload_person_file))
        .route(
            "/api/v1/persons/:id/files/:file_id",
            delete(persons::delete_person_file),
        )
        .route("/api/v1/persons/:id/import-wikipedia", post(persons::import_wikipedia_profile))
        .route("/api/v1/persons/:id/faces", post(persons::add_person_face_photos))
        .route(
            "/api/v1/investigations",
            get(investigations::list_investigations).post(investigations::create_investigation),
        )
        .route(
            "/api/v1/investigations/:id",
            get(investigations::get_investigation_detail)
                .patch(investigations::update_investigation)
                .delete(investigations::delete_investigation),
        )
        .route(
            "/api/v1/investigations/:id/analyze",
            post(investigations::analyze_investigation_media),
        )
        .route(
            "/api/v1/investigations/:id/approve",
            post(investigations::approve_investigation_faces),
        )
        .route(
            "/api/v1/investigations/:id/persons",
            post(investigations::link_person_to_investigation),
        )
        .route(
            "/api/v1/investigations/:id/persons/:person_id",
            delete(investigations::unlink_person_from_investigation),
        )
        .route(
            "/api/v1/investigations/:id/documents",
            post(investigations::upload_investigation_document),
        )
        .route(
            "/api/v1/investigations/:id/documents/:doc_id",
            delete(investigations::delete_investigation_document),
        )
        .route(
            "/api/v1/investigations/:id/notes",
            post(investigations::create_investigation_note),
        )
        .route(
            "/api/v1/investigations/:id/notes/:note_id",
            delete(investigations::delete_investigation_note),
        )
        .route(
            "/api/v1/persons/:id/watchlist",
            patch(persons::set_watchlist),
        )
        .route(
            "/api/v1/persons/:id/web-search",
            post(web_archive::web_search_for_person),
        )
        .route(
            "/api/v1/persons/:id/web-apply",
            post(web_archive::apply_web_search_to_person),
        )
        .route(
            "/api/v1/persons/:main_id/merge/:child_id",
            post(persons::merge_person),
        )
        .route("/api/v1/faces/:id", delete(persons::delete_face))
        .route("/api/v1/search/face", post(search::search_by_face))
        .route("/api/v1/search/compare", post(search::compare_faces))
        .route("/api/v1/jobs", get(jobs::list_jobs))
        .route("/api/v1/jobs/retry-all-failed", post(jobs::retry_all_failed))
        .route("/api/v1/jobs/:media_id/retry", post(jobs::retry_job))
        .route("/api/v1/jobs/:job_id/cancel", post(jobs::cancel_job))
        .route("/api/v1/wiki-sync/status", get(web_archive::get_wiki_sync_status))
        .route("/api/v1/wiki-sync/start", post(web_archive::start_wiki_sync))
        .route("/api/v1/wiki-sync/pause", post(web_archive::pause_wiki_sync))
        .route("/api/v1/wiki-sync/stop", post(web_archive::stop_wiki_sync))
        .route("/api/v1/wiki-sync/retry-failed", post(web_archive::retry_failed_wiki_sync))
        .route(
            "/api/v1/settings",
            get(admin::get_settings).patch(admin::update_settings),
        )
        .route(
            "/api/v1/admin/paths",
            get(admin::get_paths).put(admin::save_paths),
        )
        .route("/api/v1/admin/paths/reset", post(admin::reset_paths))
        .route("/api/v1/admin/export-data", post(admin::export_data))
        .route("/api/v1/admin/storage-usage", get(admin::get_storage_usage))
        .route("/api/v1/admin/integrity", get(admin::check_integrity))
        .route("/api/v1/admin/integrity/repair", post(admin::repair_integrity))
        .route("/api/v1/admin/recompute-centroids", post(admin::recompute_centroids))
        .route("/api/v1/admin/reset-all", delete(admin::reset_all_data))
        .nest_service("/storage", ServeDir::new(storage_root))
        .layer(DefaultBodyLimit::max(max_body))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

