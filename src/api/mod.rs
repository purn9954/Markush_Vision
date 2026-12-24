pub mod admin;
pub mod auth;
pub mod cctv;
pub mod db_admin;
pub mod health;
pub mod investigations;
pub mod jobs;
pub mod media;
pub mod osint;
pub mod persons;
pub mod search;
pub mod web_archive;
pub mod ws;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, HeaderName, Method, Request},
    middleware::{self, Next},
    response::Response,
    routing::{delete, get, patch, post},
    Router,
};
use serde_json::{json, Value};
use tokio::sync::RwLock;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::limit::RequestBodyLimitLayer;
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
    pub storage_usage_cache: Arc<RwLock<HashMap<Uuid, (Instant, Value)>>>,
    pub cctv: Arc<crate::cctv::CctvManager>,
}

fn classify_audit_action(method: &Method, path: &str) -> Option<(&'static str, Option<&'static str>)> {
    if path.starts_with("/api/v1/search/face") || path.starts_with("/api/v1/search/compare") {
        return Some(("search", Some("face")));
    }
    if method == Method::GET && path.starts_with("/api/v1/persons/") && path.matches('/').count() == 4 {
        return Some(("view_person", Some("person")));
    }
    if path.contains("/merge/") {
        return Some(("merge", Some("person")));
    }
    if method == Method::DELETE && path.starts_with("/api/v1/") {
        return Some(("delete", None));
    }
    if path.starts_with("/api/v1/admin/export-data") {
        return Some(("export", Some("database")));
    }
    if path.starts_with("/api/v1/investigations") && method == Method::POST {
        return Some(("investigation_action", Some("investigation")));
    }
    None
}

async fn audit_middleware(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let user_ext = req
        .headers()
        .get("x-user-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("user_1")
        .to_string();
    let actor_ip = req
        .headers()
        .get("x-forwarded-for")
        .or_else(|| req.headers().get("x-real-ip"))
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or("").trim().to_string())
        .filter(|s| !s.is_empty());

    let classified = classify_audit_action(&method, &path);
    let resp = next.run(req).await;

    if resp.status().is_success() {
        if let Some((action, target_type)) = classified {
            let pool = state.pg.pool().clone();
            let target_id = path
                .split('/')
                .filter_map(|seg| Uuid::parse_str(seg).ok())
                .next();
            let meta = json!({ "method": method.as_str(), "path": path });
            tokio::spawn(async move {
                let _ = sqlx::query(
                    r#"
                    INSERT INTO audit_log (user_id, actor_ip, action, target_type, target_id, metadata)
                    VALUES ($1, $2, $3, $4, $5, $6)
                    "#,
                )
                .bind(user_ext)
                .bind(actor_ip)
                .bind(action)
                .bind(target_type)
                .bind(target_id)
                .bind(meta)
                .execute(&pool)
                .await;
            });
        }
    }

    resp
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
        .allow_origin(AllowOrigin::mirror_request())
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::COOKIE,
            HeaderName::from_static("x-user-id"),
        ]);

    let storage_root = state.config.storage_root.clone();

    let public_routes = Router::new()
        .route("/health", get(health::health))
        .route("/ready", get(health::ready))
        .route("/api/v1/system/info", get(health::system_info))
        .route("/api/v1/osint/health", get(osint::osint_health))
        .route("/api/v1/auth/status", get(auth::auth_status))
        .route("/api/v1/auth/login-password", post(auth::login_password))
        .route("/api/v1/auth/face/challenge", post(auth::issue_face_challenge))
        .route("/api/v1/auth/login-face", post(auth::login_face))
        .route("/api/v1/auth/logout", post(auth::logout));

    let protected_routes = Router::new()
        .route(
            "/api/v1/auth/config",
            get(auth::get_auth_config).put(auth::update_auth_config),
        )
        .route(
            "/api/v1/auth/enroll-face",
            post(auth::enroll_admin_face).delete(auth::clear_admin_face),
        )
        .route(
            "/api/v1/auth/enroll-from-person",
            post(auth::enroll_admin_from_person),
        )
        .route("/api/v1/media", get(media::list_media))
        .route("/api/v1/media/upload", post(media::upload_media))
        .route("/api/v1/media/preview", post(media::preview_media))
        .route(
            "/api/v1/osint/investigations",
            get(osint::list_investigations).post(osint::create_investigation),
        )
        .route(
            "/api/v1/osint/investigations/:id",
            get(osint::get_investigation).delete(osint::delete_investigation),
        )
        .route("/api/v1/osint/investigations/:id/sources", post(osint::add_source))
        .route("/api/v1/osint/investigations/:id/results", get(osint::get_results))
        .route("/api/v1/osint/jobs", post(osint::start_job))
        .route("/api/v1/osint/jobs/:id", get(osint::get_job))
        .route("/api/v1/osint/jobs/:id/cancel", post(osint::cancel_job))
        .route("/api/v1/osint/connectors", get(osint::list_connectors))
        .route("/api/v1/osint/connectors/:platform", get(osint::get_connector))
        .route("/api/v1/osint/search", post(osint::search_records))
        .route("/api/v1/osint/export/:investigation_id", get(osint::export_investigation))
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
        .route("/api/v1/media/:id/verify-hash", post(media::verify_media_hash))
        .route(
            "/api/v1/persons",
            get(persons::list_persons).post(persons::create_person_manual),
        )
        .route("/api/v1/persons/pinned", get(persons::list_pinned_persons))
        .route("/api/v1/persons/:id/pin", post(persons::set_person_pinned))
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
        .route("/api/v1/persons/:id/graph", get(persons::get_person_graph))
        .route("/api/v1/persons/:id/timeline", get(persons::get_person_timeline))
        .route(
            "/api/v1/persons/:id",
            get(persons::get_person_detail)
                .patch(persons::update_person)
                .delete(persons::delete_person),
        )
        .route("/api/v1/persons/:id/update", post(persons::update_person))
        .route("/api/v1/persons/bulk-delete", post(persons::bulk_delete_persons))
        .route("/api/v1/persons/bulk-merge", post(persons::bulk_merge_persons))
        .route(
            "/api/v1/settings/custom-fields",
            get(persons::get_custom_field_schema).post(persons::set_custom_field_schema),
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
            "/api/v1/investigations/unknown-clusters",
            get(investigations::list_unknown_clusters),
        )
        .route(
            "/api/v1/investigations/cluster-unknowns",
            post(investigations::cluster_unknowns),
        )
        .route(
            "/api/v1/investigations/unknown-clusters/:cluster_id/merge",
            post(investigations::merge_unknown_cluster),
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
        .route("/api/v1/faces/:id/reembed", post(admin::reembed_single_face))
        .route("/api/v1/ws", get(ws::ws_handler))
        .route("/api/v1/cameras", get(cctv::list_cameras).post(cctv::create_camera))
        .route("/api/v1/cameras/:id/toggle", patch(cctv::toggle_camera))
        .route("/api/v1/cameras/:id/snapshot", get(cctv::get_camera_snapshot))
        .route("/api/v1/cameras/:id", delete(cctv::delete_camera))
        .route("/api/v1/watchlists", get(cctv::list_watchlists).post(cctv::create_watchlist))
        .route("/api/v1/watchlists/:id", delete(cctv::delete_watchlist))
        .route("/api/v1/watchlists/:id/members", post(cctv::add_watchlist_member))
        .route(
            "/api/v1/watchlists/:id/members/:person_id",
            delete(cctv::remove_watchlist_member),
        )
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
        .route("/api/v1/admin/rescan-qdrant", post(admin::start_qdrant_rescan))
        .route("/api/v1/admin/rescan-qdrant/status", get(admin::get_qdrant_rescan_status))
        .route("/api/v1/admin/recompute-centroids", post(admin::recompute_centroids))
        .route("/api/v1/admin/audit-log", get(admin::get_audit_log))
        .route("/api/v1/admin/db/overview", get(db_admin::get_db_overview))
        .route("/api/v1/admin/db/maintenance/run", post(db_admin::run_db_maintenance))
        .route("/api/v1/admin/db/cleanup-unnamed-empty", post(db_admin::cleanup_unnamed_empty))
        .route("/api/v1/admin/db/backup", post(db_admin::create_db_backup))
        .route("/api/v1/admin/db/backups", get(db_admin::list_db_backups))
        .route("/api/v1/admin/db/backups/:filename", delete(db_admin::delete_db_backup))
        .route("/api/v1/admin/db/restore", post(db_admin::restore_db_backup))
        .route("/api/v1/admin/reset-all", delete(admin::reset_all_data))
        .nest_service("/storage", ServeDir::new(storage_root))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            audit_middleware,
        ))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth::require_auth,
        ));

    public_routes
        .merge(protected_routes)
        .layer(RequestBodyLimitLayer::new(max_body))
        .layer(DefaultBodyLimit::max(max_body))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

