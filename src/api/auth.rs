use std::sync::Arc;

use axum::{
    body::Body,
    extract::{Multipart, State},
    http::{header, HeaderMap, Request},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::api::{resolve_user, AppState};
use crate::db::PostgresRepo;
use crate::error::{AppError, AppResult};
use crate::ml::{exif::load_oriented_image, ExtractedFace};

const SESSION_COOKIE_NAME: &str = "mv_session";
const SESSION_TTL_SECS: i64 = 7 * 24 * 3600; // 7 days
const ADMIN_FACE_MATCH_THRESHOLD: f32 = 0.60;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct AuthConfigRow {
    pub admin_name: String,
    pub auth_mode: String,
    pub password_hash: Option<String>,
    pub admin_face_embedding: Option<Vec<f32>>,
    pub admin_face_preview: Option<String>,
    pub admin_person_id: Option<Uuid>,
}

/// Ensures `auth_config` row (`id = 1`) exists and seeds initial password hash from
/// `ADMIN_INITIAL_PASSWORD` environment variable if no password hash is set yet.
pub async fn ensure_admin_auth_seeded(
    pg: &PostgresRepo,
    initial_password: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        r#"
        INSERT INTO auth_config (id, admin_name, auth_mode)
        VALUES (1, 'Admin', 'face_or_password')
        ON CONFLICT (id) DO NOTHING
        "#,
    )
    .execute(pg.pool())
    .await?;

    if let Some(pw) = initial_password.map(str::trim).filter(|s| !s.is_empty()) {
        sqlx::query(
            r#"
            UPDATE auth_config
            SET password_hash = crypt($1, gen_salt('bf', 12)),
                updated_at = NOW()
            WHERE id = 1 AND (password_hash IS NULL OR password_hash = '')
            "#,
        )
        .bind(pw)
        .execute(pg.pool())
        .await?;
    }

    Ok(())
}

fn extract_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let cookie_hdr = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in cookie_hdr.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val);
                }
            }
        }
    }
    None
}

fn extract_session_token(headers: &HeaderMap) -> Option<&str> {
    if let Some(c) = extract_cookie(headers, SESSION_COOKIE_NAME) {
        return Some(c);
    }
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(tok) = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            let t = tok.trim();
            if !t.is_empty() {
                return Some(t);
            }
        }
    }
    None
}

fn build_session_cookie(token: &str, max_age_secs: i64) -> String {
    format!(
        "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age_secs}"
    )
}

async fn is_session_valid(pg: &PostgresRepo, token: &str) -> bool {
    let row: Option<(i32,)> = sqlx::query_as(
        r#"
        SELECT 1
        FROM auth_sessions
        WHERE token_hash = encode(digest($1, 'sha256'), 'hex')
          AND expires_at > NOW()
        LIMIT 1
        "#,
    )
    .bind(token)
    .fetch_optional(pg.pool())
    .await
    .unwrap_or(None);

    row.is_some()
}

async fn create_session(pg: &PostgresRepo) -> AppResult<String> {
    let raw_token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    sqlx::query(
        r#"
        INSERT INTO auth_sessions (token_hash, expires_at)
        VALUES (encode(digest($1, 'sha256'), 'hex'), NOW() + ($2 || ' seconds')::INTERVAL)
        "#,
    )
    .bind(&raw_token)
    .bind(SESSION_TTL_SECS)
    .execute(pg.pool())
    .await?;

    // Best-effort cleanup of expired sessions
    let _ = sqlx::query("DELETE FROM auth_sessions WHERE expires_at <= NOW()")
        .execute(pg.pool())
        .await;

    Ok(raw_token)
}

async fn create_preauth_challenge(pg: &PostgresRepo, kind: &str) -> AppResult<Uuid> {
    let id = Uuid::new_v4();
    sqlx::query(
        r#"
        INSERT INTO auth_face_challenges (id, instruction, expires_at, used)
        VALUES ($1, $2, NOW() + INTERVAL '120 seconds', FALSE)
        "#,
    )
    .bind(id)
    .bind(kind)
    .execute(pg.pool())
    .await?;
    Ok(id)
}

async fn consume_preauth_token(pg: &PostgresRepo, token_str: &str, expected_kind: &str) -> bool {
    let Ok(id) = Uuid::parse_str(token_str.trim()) else {
        return false;
    };
    let res = sqlx::query(
        r#"
        UPDATE auth_face_challenges
        SET used = TRUE
        WHERE id = $1
          AND instruction = $2
          AND used = FALSE
          AND expires_at > NOW()
        "#,
    )
    .bind(id)
    .bind(expected_kind)
    .execute(pg.pool())
    .await;

    matches!(res, Ok(r) if r.rows_affected() == 1)
}

async fn check_rate_limit(pg: &PostgresRepo, key: &str) -> AppResult<()> {
    let locked: Option<(bool,)> = sqlx::query_as(
        r#"
        SELECT (locked_until IS NOT NULL AND locked_until > NOW()) AS is_locked
        FROM auth_rate_limits
        WHERE ip_key = $1
        "#,
    )
    .bind(key)
    .fetch_optional(pg.pool())
    .await?;

    if matches!(locked, Some((true,))) {
        return Err(AppError::TooManyRequests(
            "Too many failed login attempts. Wait 60 seconds and try again.".to_string(),
        ));
    }
    Ok(())
}

async fn record_auth_failure(pg: &PostgresRepo, key: &str) {
    let _ = sqlx::query(
        r#"
        INSERT INTO auth_rate_limits (ip_key, failed_count, locked_until, updated_at)
        VALUES ($1, 1, NULL, NOW())
        ON CONFLICT (ip_key) DO UPDATE SET
            failed_count = CASE
                WHEN auth_rate_limits.locked_until IS NOT NULL AND auth_rate_limits.locked_until <= NOW()
                    THEN 1
                ELSE auth_rate_limits.failed_count + 1
            END,
            locked_until = CASE
                WHEN (CASE
                    WHEN auth_rate_limits.locked_until IS NOT NULL AND auth_rate_limits.locked_until <= NOW()
                        THEN 1
                    ELSE auth_rate_limits.failed_count + 1
                END) >= 5 THEN NOW() + INTERVAL '60 seconds'
                ELSE NULL
            END,
            updated_at = NOW()
        "#,
    )
    .bind(key)
    .execute(pg.pool())
    .await;
}

async fn clear_auth_failures(pg: &PostgresRepo, key: &str) {
    let _ = sqlx::query("DELETE FROM auth_rate_limits WHERE ip_key = $1")
        .bind(key)
        .execute(pg.pool())
        .await;
}

fn rate_key_from_connect(addr: &std::net::SocketAddr, headers: &HeaderMap) -> String {
    if addr.ip().is_loopback() {
        if let Some(forwarded) = headers
            .get("x-real-ip")
            .or_else(|| headers.get("x-forwarded-for"))
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(',').next().unwrap_or("").trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return forwarded;
        }
    }
    addr.ip().to_string()
}

async fn load_auth_config(pg: &PostgresRepo) -> AppResult<AuthConfigRow> {
    let row = sqlx::query_as::<_, AuthConfigRow>(
        r#"
        SELECT admin_name, auth_mode, password_hash, admin_face_embedding, admin_face_preview, admin_person_id
        FROM auth_config
        WHERE id = 1
        "#,
    )
    .fetch_one(pg.pool())
    .await?;
    Ok(row)
}

fn cosine_sim(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for (&x, &y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom > 0.0 {
        (dot / denom).clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Axum middleware enforcing authentication on ALL protected `/api/v1/*` and `/storage/*` routes.
pub async fn require_auth(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Result<Response, AppError> {
    let token = extract_session_token(req.headers())
        .ok_or_else(|| AppError::Unauthorized("Authentication required".to_string()))?;

    if !is_session_valid(&state.pg, token).await {
        return Err(AppError::Unauthorized(
            "Session expired or invalid. Please sign in.".to_string(),
        ));
    }

    Ok(next.run(req).await)
}

/// GET /api/v1/auth/status (Public)
pub async fn auth_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let cfg = load_auth_config(&state.pg).await?;
    let authenticated = match extract_session_token(&headers) {
        Some(tok) => is_session_valid(&state.pg, tok).await,
        None => false,
    };

    Ok(Json(json!({
        "authenticated": authenticated,
        "admin_name": cfg.admin_name,
        "auth_mode": cfg.auth_mode,
        "has_face_enrolled": cfg.admin_face_embedding.as_ref().map_or(false, |v| v.len() == 512),
        "has_password": cfg.password_hash.as_ref().map_or(false, |s| !s.is_empty()),
        "needs_initial_setup": cfg.password_hash.as_ref().map_or(true, |s| s.is_empty())
    })))
}

#[derive(Debug, Deserialize)]
pub struct PasswordLoginBody {
    pub password: String,
    pub preauth_token: Option<String>,
}

/// POST /api/v1/auth/login-password (Public)
pub async fn login_password(
    State(state): State<AppState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<PasswordLoginBody>,
) -> AppResult<Response> {
    let rkey = rate_key_from_connect(&addr, &headers);
    check_rate_limit(&state.pg, &rkey).await?;

    let cfg = load_auth_config(&state.pg).await?;
    if cfg.auth_mode == "face_only" {
        return Err(AppError::Unauthorized(
            "Password login is disabled (Admin set Face Scan Only).".to_string(),
        ));
    }

    let valid: Option<(bool,)> = sqlx::query_as(
        r#"
        SELECT (password_hash IS NOT NULL AND password_hash = crypt($1, password_hash)) AS ok
        FROM auth_config
        WHERE id = 1
        "#,
    )
    .bind(&body.password)
    .fetch_optional(state.pg.pool())
    .await?;

    if !matches!(valid, Some((true,))) {
        record_auth_failure(&state.pg, &rkey).await;
        return Err(AppError::Unauthorized("Invalid admin password.".to_string()));
    }

    clear_auth_failures(&state.pg, &rkey).await;

    // If 2FA (`face_and_password`) is active, check if face factor was already passed via preauth_token
    if cfg.auth_mode == "face_and_password" {
        let face_done = match body.preauth_token.as_deref() {
            Some(tok) => consume_preauth_token(&state.pg, tok, "PREAUTH_FACE_DONE").await,
            None => false,
        };
        if !face_done {
            let preauth_id = create_preauth_challenge(&state.pg, "PREAUTH_PW_DONE").await?;
            return Ok(Json(json!({
                "authenticated": false,
                "requires_second_factor": "face",
                "preauth_token": preauth_id.to_string(),
                "admin_name": cfg.admin_name
            }))
            .into_response());
        }
    }

    let token = create_session(&state.pg).await?;
    let mut resp = Json(json!({
        "authenticated": true,
        "admin_name": cfg.admin_name,
        "auth_mode": cfg.auth_mode
    }))
    .into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        build_session_cookie(&token, SESSION_TTL_SECS)
            .parse()
            .map_err(|_| AppError::Internal(anyhow::anyhow!("Invalid cookie header")))?,
    );
    Ok(resp)
}

/// POST /api/v1/auth/face/challenge (Public)
/// Issues a single-use 30-second liveness challenge for Admin Face Scan login.
pub async fn issue_face_challenge(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let instructions = [
        "Turn your head slightly left, then look at the camera",
        "Turn your head slightly right, then look at the camera",
        "Move slightly closer to the camera while looking ahead",
    ];
    let idx = (Uuid::new_v4().as_u128() % instructions.len() as u128) as usize;
    let instruction = instructions[idx];
    let challenge_id = Uuid::new_v4();

    sqlx::query(
        r#"
        INSERT INTO auth_face_challenges (id, instruction, expires_at, used)
        VALUES ($1, $2, NOW() + INTERVAL '45 seconds', FALSE)
        "#,
    )
    .bind(challenge_id)
    .bind(instruction)
    .execute(state.pg.pool())
    .await?;

    Ok(Json(json!({
        "challenge_id": challenge_id.to_string(),
        "instruction": instruction,
        "expires_in_secs": 45
    })))
}

/// POST /api/v1/auth/login-face (Public)
/// Verifies Admin Face across 2+ live webcam frames with liveness motion check + high similarity (>= 0.60).
pub async fn login_face(
    State(state): State<AppState>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> AppResult<Response> {
    let rkey = rate_key_from_connect(&addr, &headers);
    check_rate_limit(&state.pg, &rkey).await?;

    let cfg = load_auth_config(&state.pg).await?;
    if cfg.auth_mode == "password_only" {
        return Err(AppError::Unauthorized(
            "Face login is disabled (Admin set Password Only).".to_string(),
        ));
    }

    let admin_emb = cfg.admin_face_embedding.clone().ok_or_else(|| {
        AppError::Unauthorized("No Admin face enrolled yet. Sign in with password first.".to_string())
    })?;

    // Collect all reference embeddings: centroid + every indexed face of linked admin_person_id
    let mut ref_embeddings: Vec<Vec<f32>> = vec![admin_emb];
    if let Some(pid) = cfg.admin_person_id {
        if let Ok(point_rows) = sqlx::query_as::<_, (Uuid,)>(
            "SELECT qdrant_point_id FROM faces WHERE person_id = $1 LIMIT 100",
        )
        .bind(pid)
        .fetch_all(state.pg.pool())
        .await
        {
            let ids: Vec<Uuid> = point_rows.into_iter().map(|(id,)| id).collect();
            if let Ok(vec_map) = state.qdrant.get_vectors_by_ids(&ids).await {
                for v in vec_map.into_values() {
                    if v.len() == 512 {
                        ref_embeddings.push(v);
                    }
                }
            }
        }
    }

    let mut challenge_id_str = String::new();
    let mut preauth_token: Option<String> = None;
    let mut frame_bytes_list: Vec<Vec<u8>> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        match field.name() {
            Some("challenge_id") => {
                challenge_id_str = field.text().await.unwrap_or_default();
            }
            Some("preauth_token") => {
                let txt = field.text().await.unwrap_or_default();
                if !txt.trim().is_empty() {
                    preauth_token = Some(txt.trim().to_string());
                }
            }
            Some("frames") | Some("frame") | Some("file") => {
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Failed reading frame: {e}")))?;
                if !bytes.is_empty() {
                    frame_bytes_list.push(bytes.to_vec());
                }
            }
            _ => {}
        }
    }

    let challenge_id = Uuid::parse_str(challenge_id_str.trim())
        .map_err(|_| AppError::Unauthorized("Missing or invalid liveness challenge_id.".to_string()))?;

    // Atomically consume single-use challenge
    let consumed = sqlx::query(
        r#"
        UPDATE auth_face_challenges
        SET used = TRUE
        WHERE id = $1 AND used = FALSE AND expires_at > NOW()
        "#,
    )
    .bind(challenge_id)
    .execute(state.pg.pool())
    .await?;

    if consumed.rows_affected() != 1 {
        return Err(AppError::Unauthorized(
            "Liveness challenge expired or already used. Please try again.".to_string(),
        ));
    }

    if frame_bytes_list.len() < 2 {
        return Err(AppError::BadRequest(
            "At least 2 live camera frames are required for liveness verification.".to_string(),
        ));
    }

    struct FrameCheck {
        width: u32,
        cx: f32,
        cy: f32,
        box_w: f32,
        similarity: f32,
        liveness_score: Option<f32>,
    }

    let mut checks: Vec<FrameCheck> = Vec::with_capacity(frame_bytes_list.len());
    for raw in frame_bytes_list.into_iter().take(4) {
        let ml = Arc::clone(&state.ml);
        let (w, best, liveness_score) = tokio::task::spawn_blocking(
            move || -> AppResult<(u32, ExtractedFace, Option<f32>)> {
                let img = load_oriented_image(&raw)?;
                let w = img.width().max(1);
                let found = ml.process_image(&img)?;
                let best = found
                    .into_iter()
                    .max_by(|a, b| {
                        a.confidence
                            .partial_cmp(&b.confidence)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .ok_or_else(|| {
                        AppError::Unauthorized(
                            "Face not clearly visible in all liveness frames.".to_string(),
                        )
                    })?;
                let liveness_score = ml.check_liveness(&img, &best.bbox);
                Ok((w, best, liveness_score))
            },
        )
        .await
        .map_err(|e| AppError::Ml(format!("Task join error: {e}")))??;

        let sim = ref_embeddings
            .iter()
            .map(|ref_e| cosine_sim(&best.embedding, ref_e))
            .fold(0.0f32, f32::max);
        let cx = (best.bbox[0] + best.bbox[2]) * 0.5;
        let cy = (best.bbox[1] + best.bbox[3]) * 0.5;
        let box_w = (best.bbox[2] - best.bbox[0]).max(1.0);
        checks.push(FrameCheck {
            width: w,
            cx,
            cy,
            box_w,
            similarity: sim,
            liveness_score,
        });
    }

    let min_sim = checks
        .iter()
        .map(|c| c.similarity)
        .fold(f32::INFINITY, f32::min);
    let max_sim = checks
        .iter()
        .map(|c| c.similarity)
        .fold(0.0f32, f32::max);

    if min_sim < ADMIN_FACE_MATCH_THRESHOLD {
        record_auth_failure(&state.pg, &rkey).await;
        return Err(AppError::Unauthorized(format!(
            "Face did not match Admin (similarity {:.1}%, required >= {:.0}%).",
            max_sim * 100.0,
            ADMIN_FACE_MATCH_THRESHOLD * 100.0
        )));
    }

    // Liveness motion check across frames (blocks static printed photos / image replay)
    let f0 = &checks[0];
    let mut max_rel_move = 0.0f32;
    let mut max_scale_delta = 0.0f32;
    for c in checks.iter().skip(1) {
        let dist = ((c.cx - f0.cx).powi(2) + (c.cy - f0.cy).powi(2)).sqrt();
        let rel_move = dist / f0.width as f32;
        let scale_delta = (c.box_w - f0.box_w).abs() / f0.box_w;
        if rel_move > max_rel_move {
            max_rel_move = rel_move;
        }
        if scale_delta > max_scale_delta {
            max_scale_delta = scale_delta;
        }
    }

    if max_rel_move < 0.008 && max_scale_delta < 0.015 {
        record_auth_failure(&state.pg, &rkey).await;
        return Err(AppError::Unauthorized(
            "Liveness check failed: no natural head movement detected across frames (static image blocked).".to_string(),
        ));
    }

    if state.ml.has_liveness() {
        let scores: Vec<f32> = checks.iter().filter_map(|c| c.liveness_score).collect();
        let avg_liveness = if scores.is_empty() {
            0.0
        } else {
            scores.iter().sum::<f32>() / scores.len() as f32
        };
        if avg_liveness < 0.50 {
            record_auth_failure(&state.pg, &rkey).await;
            return Err(AppError::Unauthorized(format!(
                "Passive anti-spoofing check failed (live score {:.1}%, required >= 50%).",
                avg_liveness * 100.0
            )));
        }
    }

    clear_auth_failures(&state.pg, &rkey).await;

    if cfg.auth_mode == "face_and_password" {
        let pw_done = match preauth_token.as_deref() {
            Some(tok) => consume_preauth_token(&state.pg, tok, "PREAUTH_PW_DONE").await,
            None => false,
        };
        if !pw_done {
            let next_preauth = create_preauth_challenge(&state.pg, "PREAUTH_FACE_DONE").await?;
            return Ok(Json(json!({
                "authenticated": false,
                "requires_second_factor": "password",
                "preauth_token": next_preauth.to_string(),
                "similarity": max_sim,
                "admin_name": cfg.admin_name
            }))
            .into_response());
        }
    }

    let token = create_session(&state.pg).await?;
    let mut resp = Json(json!({
        "authenticated": true,
        "similarity": max_sim,
        "admin_name": cfg.admin_name,
        "auth_mode": cfg.auth_mode
    }))
    .into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        build_session_cookie(&token, SESSION_TTL_SECS)
            .parse()
            .map_err(|_| AppError::Internal(anyhow::anyhow!("Invalid cookie header")))?,
    );
    Ok(resp)
}

/// POST /api/v1/auth/logout (Public)
pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> AppResult<Response> {
    if let Some(tok) = extract_session_token(&headers) {
        let _ = sqlx::query(
            "DELETE FROM auth_sessions WHERE token_hash = encode(digest($1, 'sha256'), 'hex')",
        )
        .bind(tok)
        .execute(state.pg.pool())
        .await;
    }

    let mut resp = Json(json!({ "ok": true })).into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        build_session_cookie("", 0)
            .parse()
            .map_err(|_| AppError::Internal(anyhow::anyhow!("Invalid cookie header")))?,
    );
    Ok(resp)
}

/// GET /api/v1/auth/config (Protected)
pub async fn get_auth_config(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let cfg = load_auth_config(&state.pg).await?;
    Ok(Json(json!({
        "admin_name": cfg.admin_name,
        "auth_mode": cfg.auth_mode,
        "has_face_enrolled": cfg.admin_face_embedding.as_ref().map_or(false, |v| v.len() == 512),
        "admin_face_preview": cfg.admin_face_preview,
        "admin_person_id": cfg.admin_person_id,
        "has_password": cfg.password_hash.as_ref().map_or(false, |s| !s.is_empty()),
    })))
}

#[derive(Debug, Deserialize)]
pub struct UpdateAuthConfigBody {
    pub admin_name: Option<String>,
    pub auth_mode: Option<String>,
    pub current_password: Option<String>,
    pub new_password: Option<String>,
}

/// PUT /api/v1/auth/config (Protected)
pub async fn update_auth_config(
    State(state): State<AppState>,
    Json(body): Json<UpdateAuthConfigBody>,
) -> AppResult<Json<Value>> {
    let cfg = load_auth_config(&state.pg).await?;
    let has_face = cfg.admin_face_embedding.as_ref().map_or(false, |v| v.len() == 512);

    let next_name = body
        .admin_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cfg.admin_name)
        .to_string();

    let next_mode = if let Some(m) = body.auth_mode.as_deref() {
        match m {
            "password_only" | "face_only" | "face_or_password" | "face_and_password" => {
                if m != "password_only" && !has_face {
                    return Err(AppError::BadRequest(
                        "Enroll an Admin face first before enabling Face Scan authentication."
                            .to_string(),
                    ));
                }
                m.to_string()
            }
            _ => return Err(AppError::BadRequest("Invalid auth_mode".to_string())),
        }
    } else {
        cfg.auth_mode.clone()
    };

    if let Some(new_pw) = body.new_password.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if new_pw.len() < 6 {
            return Err(AppError::BadRequest(
                "New password must be at least 6 characters.".to_string(),
            ));
        }
        if cfg.password_hash.as_ref().map_or(false, |s| !s.is_empty()) {
            let cur = body.current_password.as_deref().unwrap_or("");
            let valid: Option<(bool,)> = sqlx::query_as(
                "SELECT (password_hash = crypt($1, password_hash)) FROM auth_config WHERE id = 1",
            )
            .bind(cur)
            .fetch_optional(state.pg.pool())
            .await?;
            if !matches!(valid, Some((true,))) {
                return Err(AppError::Unauthorized(
                    "Current password is incorrect.".to_string(),
                ));
            }
        }
        sqlx::query(
            r#"
            UPDATE auth_config
            SET admin_name = $1,
                auth_mode = $2,
                password_hash = crypt($3, gen_salt('bf', 12)),
                updated_at = NOW()
            WHERE id = 1
            "#,
        )
        .bind(&next_name)
        .bind(&next_mode)
        .bind(new_pw)
        .execute(state.pg.pool())
        .await?;
    } else {
        sqlx::query(
            r#"
            UPDATE auth_config
            SET admin_name = $1,
                auth_mode = $2,
                updated_at = NOW()
            WHERE id = 1
            "#,
        )
        .bind(&next_name)
        .bind(&next_mode)
        .execute(state.pg.pool())
        .await?;
    }

    get_auth_config(State(state)).await
}

/// POST /api/v1/auth/enroll-face (Protected)
pub async fn enroll_admin_face(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let mut file_bytes: Option<Vec<u8>> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        if matches!(field.name(), Some("file") | Some("image")) {
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(format!("Failed reading file: {e}")))?;
            if !bytes.is_empty() {
                file_bytes = Some(bytes.to_vec());
            }
        }
    }

    let raw = file_bytes.ok_or_else(|| AppError::BadRequest("Missing 'file' image".to_string()))?;
    let ml = Arc::clone(&state.ml);
    let faces = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
        let img = load_oriented_image(&raw)?;
        ml.process_image(&img)
    })
    .await
    .map_err(|e| AppError::Ml(format!("Task join error: {e}")))??;

    if faces.is_empty() {
        return Err(AppError::BadRequest(
            "No face detected in the uploaded image. Use a clear frontal photo.".to_string(),
        ));
    }
    if faces.len() > 1 {
        return Err(AppError::BadRequest(format!(
            "Detected {} faces. Please upload a photo showing ONLY the Admin.",
            faces.len()
        )));
    }

    let face = &faces[0];
    let rel_dir = std::path::PathBuf::from("auth");
    let abs_dir = state.config.storage_root.join(&rel_dir);
    tokio::fs::create_dir_all(&abs_dir).await?;
    let filename = format!("admin_{}.jpg", Uuid::new_v4().simple());
    let rel_path = format!("auth/{filename}");
    tokio::fs::write(state.config.storage_root.join(&rel_path), &face.crop_jpeg).await?;

    sqlx::query(
        r#"
        UPDATE auth_config
        SET admin_face_embedding = $1,
            admin_face_preview = $2,
            admin_person_id = NULL,
            updated_at = NOW()
        WHERE id = 1
        "#,
    )
    .bind(&face.embedding)
    .bind(&rel_path)
    .execute(state.pg.pool())
    .await?;

    get_auth_config(State(state)).await
}

#[derive(Debug, Deserialize)]
pub struct EnrollFromPersonBody {
    pub person_id: Uuid,
}

/// POST /api/v1/auth/enroll-from-person (Protected)
/// Enrolls an existing Person Profile (all their indexed face embeddings + primary portrait)
/// as the Admin face for authentication.
pub async fn enroll_admin_from_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<EnrollFromPersonBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let person = state
        .pg
        .get_resolved_person(body.person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {} not found", body.person_id)))?;

    let faces = state
        .pg
        .list_faces_for_person(person.id, user_id, 200, 0)
        .await?;
    if faces.is_empty() {
        return Err(AppError::BadRequest(
            "Selected person profile has no indexed face photos yet.".to_string(),
        ));
    }

    let point_ids: Vec<Uuid> = faces.iter().map(|f| f.qdrant_point_id).collect();
    let vec_map = state.qdrant.get_vectors_by_ids(&point_ids).await?;

    let mut acc = vec![0.0f32; 512];
    let mut used = 0usize;
    for f in &faces {
        if let Some(v) = vec_map.get(&f.qdrant_point_id) {
            if v.len() == 512 {
                let w = f.quality_score.clamp(0.1, 2.0);
                for (i, val) in v.iter().enumerate() {
                    acc[i] += val * w;
                }
                used += 1;
            }
        }
    }
    if used == 0 {
        return Err(AppError::NotFound(
            "No Qdrant embeddings found for this person profile.".to_string(),
        ));
    }
    let norm: f32 = acc.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for x in &mut acc {
            *x /= norm;
        }
    }

    // Copy primary face image into auth/ folder so admin preview stays intact
    let src_rel = if !person.primary_face_path.is_empty() {
        person.primary_face_path.clone()
    } else {
        faces[0].crop_path.clone()
    };
    let mut saved_preview = src_rel.clone();
    let src_abs = state.config.storage_root.join(&src_rel);
    if let Ok(bytes) = tokio::fs::read(&src_abs).await {
        let abs_dir = state.config.storage_root.join("auth");
        let _ = tokio::fs::create_dir_all(&abs_dir).await;
        let rel = format!("auth/admin_person_{}.jpg", Uuid::new_v4().simple());
        if tokio::fs::write(state.config.storage_root.join(&rel), &bytes)
            .await
            .is_ok()
        {
            saved_preview = rel;
        }
    }

    sqlx::query(
        r#"
        UPDATE auth_config
        SET admin_face_embedding = $1,
            admin_face_preview = $2,
            admin_person_id = $3,
            admin_name = CASE
                WHEN admin_name = 'Admin' AND $4 IS NOT NULL AND $4 <> '' THEN $4
                ELSE admin_name
            END,
            updated_at = NOW()
        WHERE id = 1
        "#,
    )
    .bind(&acc)
    .bind(&saved_preview)
    .bind(person.id)
    .bind(person.name.as_deref())
    .execute(state.pg.pool())
    .await?;

    get_auth_config(State(state)).await
}

/// DELETE /api/v1/auth/enroll-face (Protected)
pub async fn clear_admin_face(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let cfg = load_auth_config(&state.pg).await?;
    if cfg.auth_mode != "password_only" {
        return Err(AppError::BadRequest(
            "Switch authentication mode to Password Only before removing the Admin face.".to_string(),
        ));
    }

    sqlx::query(
        r#"
        UPDATE auth_config
        SET admin_face_embedding = NULL,
            admin_face_preview = NULL,
            admin_person_id = NULL,
            updated_at = NOW()
        WHERE id = 1
        "#,
    )
    .execute(state.pg.pool())
    .await?;

    get_auth_config(State(state)).await
}
