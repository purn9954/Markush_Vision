use std::sync::Arc;

use axum::{
    extract::{Multipart, Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::api::{resolve_user, AppState};
use crate::error::{AppError, AppResult};
use crate::ml::exif::load_oriented_image;
use crate::ml::ExtractedFace;

#[derive(Debug, Deserialize)]
pub struct PersonsQuery {
    pub q: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub cursor: Option<String>,
}

fn parse_cursor(raw: Option<&str>) -> Option<(chrono::DateTime<chrono::Utc>, Uuid)> {
    let s = raw?.trim();
    let (ts_str, id_str) = s.split_once('|')?;
    let ts = chrono::DateTime::parse_from_rfc3339(ts_str).ok()?.with_timezone(&chrono::Utc);
    let id = Uuid::parse_str(id_str).ok()?;
    Some((ts, id))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SocialLink {
    pub platform: String,
    pub url: String,
    pub handle: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdatePersonBody {
    pub name: Option<String>,
    pub bio: Option<String>,
    pub about: Option<String>,
    pub location: Option<String>,
    pub occupation: Option<String>,
    pub tags: Option<Vec<String>>,
    pub social_links: Option<Vec<SocialLink>>,
    pub custom_fields: Option<Value>,
}

/// GET /api/v1/persons?q=...&limit=...&offset=...&cursor=...
pub async fn list_persons(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<PersonsQuery>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let offset = query.offset.unwrap_or(0).max(0);
    let parsed_cursor = parse_cursor(query.cursor.as_deref());

    let persons = if parsed_cursor.is_some() || query.offset.is_none() {
        state
            .pg
            .list_persons_cursor(user_id, query.q.as_deref(), limit, parsed_cursor)
            .await?
    } else {
        state
            .pg
            .list_persons(user_id, query.q.as_deref(), limit, offset)
            .await?
    };

    let next_cursor = if persons.len() as i64 == limit {
        persons
            .last()
            .map(|p| format!("{}|{}", p.updated_at.to_rfc3339(), p.id))
    } else {
        None
    };

    Ok(Json(json!({ "persons": persons, "next_cursor": next_cursor })))
}

/// POST /api/v1/persons
/// Optional manual person creation (multipart: optional `file` + `name`, `bio`, `location`, `occupation`, `tags`).
pub async fn create_person_manual(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let mut name: Option<String> = None;
    let mut bio: Option<String> = None;
    let mut location: Option<String> = None;
    let mut occupation: Option<String> = None;
    let mut tags: Vec<String> = Vec::new();
    let mut photo_bytes: Option<Vec<u8>> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        match field.name() {
            Some("name") => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    name = Some(v.trim().to_string());
                }
            }
            Some("bio") => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    bio = Some(v.trim().to_string());
                }
            }
            Some("location") => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    location = Some(v.trim().to_string());
                }
            }
            Some("occupation") => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    occupation = Some(v.trim().to_string());
                }
            }
            Some("tags") => {
                let v = field.text().await.unwrap_or_default();
                tags = v
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            Some("file") => {
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Failed reading file: {e}")))?;
                if !bytes.is_empty() {
                    photo_bytes = Some(bytes.to_vec());
                }
            }
            _ => {}
        }
    }

    if name.is_none() && photo_bytes.is_none() {
        return Err(AppError::BadRequest(
            "Provide at least a name or a face photo".to_string(),
        ));
    }

    let person_id = Uuid::new_v4();
    let mut primary_face_path = String::new();

    if let Some(bytes) = photo_bytes {
        let ml = Arc::clone(&state.ml);
        let raw_bytes = bytes.clone();
        let faces = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
            let img = load_oriented_image(&raw_bytes)?;
            ml.process_image(&img)
        })
        .await
        .map_err(|e| AppError::Internal(e.into()))??;

        if faces.is_empty() {
            return Err(AppError::BadRequest("No face detected in uploaded photo".to_string()));
        }

        let media_id = Uuid::new_v4();
        let raw_key = state
            .storage
            .save_raw_media(user_id, media_id, "jpg", &bytes)
            .await?;

        let media = state
            .pg
            .create_completed_media(
                user_id,
                "image",
                "manual_profile.jpg",
                "image/jpeg",
                &raw_key,
                faces.len() as i32,
            )
            .await?;

        let first_face_id = Uuid::new_v4();
        primary_face_path = state
            .storage
            .save_face_crop(user_id, person_id, first_face_id, &faces[0].crop_jpeg)
            .await?;

        let person = state
            .pg
            .create_manual_person(
                person_id,
                user_id,
                name.as_deref(),
                bio.as_deref(),
                location.as_deref(),
                occupation.as_deref(),
                &tags,
                &primary_face_path,
            )
            .await?;

        for (idx, face) in faces.into_iter().enumerate() {
            let face_id = if idx == 0 { first_face_id } else { Uuid::new_v4() };
            let qdrant_point_id = Uuid::new_v4();
            let crop_key = if idx == 0 {
                primary_face_path.clone()
            } else {
                state
                    .storage
                    .save_face_crop(user_id, person_id, face_id, &face.crop_jpeg)
                    .await?
            };

            state
                .qdrant
                .upsert_face(qdrant_point_id, user_id, person.id, media.id, face.embedding)
                .await?;

            state
                .pg
                .insert_face(
                    user_id,
                    person.id,
                    media.id,
                    qdrant_point_id,
                    &crop_key,
                    face.bbox,
                    face.confidence,
                    None,
                    None,
                    None,
                    face.quality_score,
                    state.ml.model_version(),
                )
                .await?;
        }

        let refreshed = state
            .pg
            .get_person(person.id, user_id)
            .await?
            .unwrap_or(person);

        return Ok((StatusCode::CREATED, Json(json!({ "person": refreshed }))));
    }

    let person = state
        .pg
        .create_manual_person(
            person_id,
            user_id,
            name.as_deref(),
            bio.as_deref(),
            location.as_deref(),
            occupation.as_deref(),
            &tags,
            &primary_face_path,
        )
        .await?;

    Ok((StatusCode::CREATED, Json(json!({ "person": person }))))
}

/// GET /api/v1/persons/:id
pub async fn get_person_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    Query(page): Query<PersonsQuery>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let person = state
        .pg
        .get_resolved_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    let limit = page.limit.unwrap_or(100).clamp(1, 500);
    let offset = page.offset.unwrap_or(0).max(0);
    let faces = state
        .pg
        .list_faces_for_person(person.id, user_id, limit, offset)
        .await?;
    let links = state.pg.list_linked_persons(user_id, person.id).await?;
    let files = state.pg.list_person_files(person.id, user_id).await?;
    let investigations = state.pg.list_person_investigations(person.id, user_id).await?;

    Ok(Json(json!({
        "person": person,
        "faces": faces,
        "links": links,
        "files": files,
        "investigations": investigations
    })))
}

/// PATCH /api/v1/persons/:id
/// Update name and/or human past details (bio, about, location, occupation, tags, social_links).
/// Automatically extracts any URLs from details into social_links and archives IMDb/Wikipedia/Wikimedia pages.
pub async fn update_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    Json(body): Json<UpdatePersonBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let existing = state
        .pg
        .get_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    if let Some(ref cf) = body.custom_fields {
        if cf.is_object() {
            state
                .pg
                .update_person_custom_fields(person_id, user_id, cf)
                .await?;
        } else {
            return Err(AppError::BadRequest(
                "custom_fields must be a JSON object".to_string(),
            ));
        }
    }

    let prev_links: Vec<SocialLink> = serde_json::from_str(&existing.social_links).unwrap_or_default();
    let prev_wiki_urls: std::collections::HashSet<String> = prev_links
        .iter()
        .map(|s| s.url.trim().trim_end_matches('/').to_lowercase())
        .filter(|u| u.contains(".wikipedia.org/"))
        .collect();

    let base_links: Vec<SocialLink> = match body.social_links.clone() {
        Some(list) => list,
        None => prev_links,
    };

    let merged_links = crate::api::web_archive::merge_extracted_urls(
        base_links,
        &[
            body.about.as_deref(),
            body.bio.as_deref(),
            body.location.as_deref(),
            body.occupation.as_deref(),
        ],
    );

    let social_links_json = serde_json::to_string(&merged_links)
        .map_err(|e| AppError::BadRequest(format!("Invalid social_links: {e}")))?;

    let updated = state
        .pg
        .update_person_details(
            person_id,
            user_id,
            body.name.as_deref().map(str::trim),
            body.bio.as_deref().map(str::trim),
            body.about.as_deref().map(str::trim),
            body.location.as_deref().map(str::trim),
            body.occupation.as_deref().map(str::trim),
            body.tags.as_deref(),
            Some(&social_links_json),
        )
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    // Auto-sync any newly added Wikipedia URL without prompting the user
    for link in &merged_links {
        let norm = link.url.trim().trim_end_matches('/').to_lowercase();
        if norm.contains(".wikipedia.org/") && !prev_wiki_urls.contains(&norm) {
            if let Err(e) = crate::api::web_archive::import_wikipedia_into_person(
                &state,
                user_id,
                person_id,
                &link.url,
                true,
            )
            .await
            {
                tracing::warn!("Auto Wikipedia sync failed for {}: {}", link.url, e);
            }
        }
    }

    let refreshed = state
        .pg
        .get_person(person_id, user_id)
        .await?
        .unwrap_or(updated);

    Ok(Json(json!({ "person": refreshed })))
}

#[derive(Debug, Deserialize)]
pub struct ImportWikipediaBody {
    pub url: String,
    pub force: Option<bool>,
}

/// POST /api/v1/persons/:id/import-wikipedia
/// Fetches structured profile details & photos via official MediaWiki API + REST summary,
/// performs person-article detection, refines HTML, and saves details + faces to the profile.
pub async fn import_wikipedia_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    Json(body): Json<ImportWikipediaBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let report = crate::api::web_archive::import_wikipedia_into_person(
        &state,
        user_id,
        person_id,
        body.url.trim(),
        body.force.unwrap_or(false),
    )
    .await?;

    let refreshed = state.pg.get_person(person_id, user_id).await?;

    Ok(Json(json!({
        "report": report,
        "person": refreshed
    })))
}

/// POST /api/v1/persons/:id/faces
/// Upload one or more photos for a specific person; scans each photo with SCRFD + ArcFace
/// and saves detected face crops & 512-D embeddings directly into this person's Appearances.
pub async fn add_person_face_photos(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    state
        .pg
        .get_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    let mut uploaded_files: Vec<(String, String, Vec<u8>)> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        if matches!(field.name(), Some("file") | Some("files")) {
            let filename = field
                .file_name()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "person_photo.jpg".to_string());
            let mime_type = field
                .content_type()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "image/jpeg".to_string());
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(format!("Failed reading file: {e}")))?;
            if !bytes.is_empty() {
                uploaded_files.push((filename, mime_type, bytes.to_vec()));
            }
        }
    }

    if uploaded_files.is_empty() {
        return Err(AppError::BadRequest("No photo file provided".to_string()));
    }

    let mut faces_added = 0usize;
    let mut created_faces = Vec::new();

    for (filename, mime_type, bytes) in uploaded_files {
        let ml = Arc::clone(&state.ml);
        let raw_bytes = bytes.clone();
        let faces = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
            let img = load_oriented_image(&raw_bytes)?;
            let mut found = ml.process_image(&img)?;
            if found.is_empty() {
                let relaxed = crate::ml::detector::DetectConfig {
                    conf_threshold: 0.25,
                    nms_threshold: 0.45,
                    min_face_size: 10,
                };
                found = ml.process_image_with_config(&img, Some(&relaxed))?;
            }
            Ok(found)
        })
        .await
        .map_err(|e| AppError::Internal(e.into()))??;

        if faces.is_empty() {
            continue;
        }

        let ext = std::path::Path::new(&filename)
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("jpg");

        let media_id = Uuid::new_v4();
        let raw_key = state
            .storage
            .save_raw_media(user_id, media_id, ext, &bytes)
            .await?;

        let media = state
            .pg
            .create_completed_media(
                user_id,
                "image",
                &filename,
                &mime_type,
                &raw_key,
                faces.len() as i32,
            )
            .await?;

        for face in faces {
            let face_id = Uuid::new_v4();
            let qdrant_point_id = Uuid::new_v4();
            let crop_key = state
                .storage
                .save_face_crop(user_id, person_id, face_id, &face.crop_jpeg)
                .await?;

            state
                .qdrant
                .upsert_face(qdrant_point_id, user_id, person_id, media.id, face.embedding)
                .await?;

            let rec = state
                .pg
                .insert_face(
                    user_id,
                    person_id,
                    media.id,
                    qdrant_point_id,
                    &crop_key,
                    face.bbox,
                    face.confidence,
                    None,
                    None,
                    None,
                    face.quality_score,
                    state.ml.model_version(),
                )
                .await?;

            created_faces.push(rec);
            faces_added += 1;
        }
    }

    if faces_added == 0 {
        return Err(AppError::BadRequest(
            "No faces were detected in the uploaded photo(s)".to_string(),
        ));
    }

    let refreshed = state.pg.get_person(person_id, user_id).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "faces_added": faces_added,
            "faces": created_faces,
            "person": refreshed
        })),
    ))
}

/// POST /api/v1/persons/:id/files
/// Upload a related file/document/attachment to a person profile.
pub async fn upload_person_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    state
        .pg
        .get_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    let mut description: Option<String> = None;
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut filename = String::from("attachment.bin");
    let mut mime_type = String::from("application/octet-stream");

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        match field.name() {
            Some("description") => {
                let text = field.text().await.unwrap_or_default();
                if !text.trim().is_empty() {
                    description = Some(text.trim().to_string());
                }
            }
            Some("file") => {
                if let Some(name) = field.file_name() {
                    if !name.trim().is_empty() {
                        filename = name.trim().to_string();
                    }
                }
                if let Some(ct) = field.content_type() {
                    if !ct.trim().is_empty() {
                        mime_type = ct.trim().to_string();
                    }
                }
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Failed reading file: {e}")))?;
                if !bytes.is_empty() {
                    file_bytes = Some(bytes.to_vec());
                }
            }
            _ => {}
        }
    }

    let bytes = file_bytes
        .ok_or_else(|| AppError::BadRequest("Missing non-empty 'file' field".to_string()))?;

    let ext = std::path::Path::new(&filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("bin")
        .to_lowercase();

    let file_id = Uuid::new_v4();
    let storage_path = state
        .storage
        .save_person_file(user_id, person_id, file_id, &ext, &bytes)
        .await?;

    let record = state
        .pg
        .insert_person_file(
            file_id,
            user_id,
            person_id,
            &filename,
            &mime_type,
            bytes.len() as i64,
            &storage_path,
            description.as_deref(),
        )
        .await?;

    Ok((StatusCode::CREATED, Json(json!({ "file": record }))))
}

/// DELETE /api/v1/persons/:id/files/:file_id
pub async fn delete_person_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((person_id, file_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let storage_path = state
        .pg
        .delete_person_file(file_id, person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("File {file_id} not found")))?;

    let _ = state.storage.delete_file(&storage_path).await;

    Ok(Json(json!({ "deleted_file_id": file_id })))
}

/// DELETE /api/v1/persons/:id
/// Delete an entire person profile, all its face crops on disk, and all Qdrant embeddings.
pub async fn delete_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let (point_ids, crop_paths) = state
        .pg
        .delete_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    state.qdrant.delete_points_by_ids(&point_ids).await?;
    for path in crop_paths {
        let _ = state.storage.delete_file(&path).await;
    }

    Ok(Json(json!({ "deleted_person_id": person_id })))
}

/// DELETE /api/v1/faces/:id
/// Delete a single face appearance from a person profile, Qdrant, and disk.
pub async fn delete_face(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(face_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let owner_person: Option<(Uuid,)> = sqlx::query_as(
        "SELECT person_id FROM faces WHERE id = $1 AND user_id = $2",
    )
    .bind(face_id)
    .bind(user_id)
    .fetch_optional(state.pg.pool())
    .await?;

    let (qdrant_point_id, crop_path) = state
        .pg
        .delete_face(face_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Face {face_id} not found")))?;

    state.qdrant.delete_points_by_ids(&[qdrant_point_id]).await?;
    let _ = state.storage.delete_file(&crop_path).await;

    if let Some((pid,)) = owner_person {
        spawn_recompute_centroid(state.pg.clone(), state.qdrant.clone(), user_id, pid);
    }

    Ok(Json(json!({ "deleted_face_id": face_id })))
}

fn spawn_recompute_centroid(
    pg: crate::db::PostgresRepo,
    qdrant: crate::db::VectorRepo,
    user_id: Uuid,
    person_id: Uuid,
) {
    tokio::spawn(async move {
        if let Ok(points) = sqlx::query_as::<_, (Uuid, f32)>(
            "SELECT qdrant_point_id, quality_score FROM faces WHERE user_id = $1 AND person_id = $2",
        )
        .bind(user_id)
        .bind(person_id)
        .fetch_all(pg.pool())
        .await
        {
            let _ = qdrant
                .upsert_person_centroid(user_id, person_id, &points)
                .await;
        }
    });
}

#[derive(Debug, Deserialize)]
pub struct LinkPersonBody {
    pub target_person_id: Uuid,
    pub relation: Option<String>,
}

/// POST /api/v1/persons/:id/links
/// Link another person profile to this person using their Person ID.
pub async fn link_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    Json(body): Json<LinkPersonBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    if person_id == body.target_person_id {
        return Err(AppError::BadRequest(
            "Cannot link a person profile to itself".to_string(),
        ));
    }

    let relation = body
        .relation
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("related");

    if relation.eq_ignore_ascii_case("Same Person") {
        let point_ids = state
            .pg
            .merge_person_into(user_id, person_id, body.target_person_id)
            .await?
            .ok_or_else(|| {
                AppError::NotFound(
                    "One or both person IDs were not found for this user".to_string(),
                )
            })?;
        state
            .qdrant
            .reassign_points_person(&point_ids, person_id)
            .await?;
        spawn_recompute_centroid(state.pg.clone(), state.qdrant.clone(), user_id, person_id);
        let _ = state.qdrant.delete_person_centroid(body.target_person_id).await;
    } else {
        let linked = state
            .pg
            .link_persons(user_id, person_id, body.target_person_id, relation)
            .await?;

        if !linked {
            return Err(AppError::NotFound(
                "One or both person IDs were not found for this user".to_string(),
            ));
        }
    }

    let links = state.pg.list_linked_persons(user_id, person_id).await?;
    Ok((StatusCode::CREATED, Json(json!({ "links": links }))))
}

/// DELETE /api/v1/persons/:id/links/:target_id
pub async fn unlink_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((person_id, target_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let target_points = state
        .pg
        .unlink_persons(user_id, person_id, target_id)
        .await?;
    state
        .qdrant
        .reassign_points_person(&target_points, target_id)
        .await?;
    Ok(Json(json!({ "unlinked_person_id": target_id })))
}

/// POST /api/v1/persons/:main_id/merge/:child_id
/// Drag-and-drop merge: hides `child_id` from the main list, surfaces all its faces under `main_id`,
/// and reassigns Qdrant embeddings so future uploads & searches treat them as the same person.
pub async fn merge_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((main_id, child_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    if main_id == child_id {
        return Err(AppError::BadRequest(
            "Cannot merge a person profile into itself".to_string(),
        ));
    }

    let point_ids = state
        .pg
        .merge_person_into(user_id, main_id, child_id)
        .await?
        .ok_or_else(|| AppError::NotFound("One or both person profiles were not found".to_string()))?;

    state
        .qdrant
        .reassign_points_person(&point_ids, main_id)
        .await?;
    spawn_recompute_centroid(state.pg.clone(), state.qdrant.clone(), user_id, main_id);
    let _ = state.qdrant.delete_person_centroid(child_id).await;

    Ok(Json(json!({
        "main_person_id": main_id,
        "merged_person_id": child_id
    })))
}

#[derive(Debug, Deserialize)]
pub struct SuggestDuplicatesBody {
    pub min_similarity: Option<f32>,
    pub max_similarity: Option<f32>,
}

/// POST /api/v1/persons/suggest-duplicates
/// On-demand scan of Qdrant vectors to find pairs of distinct main profiles that may be the same person.
pub async fn suggest_duplicates(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<SuggestDuplicatesBody>>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let min_sim = body
        .as_ref()
        .and_then(|b| b.min_similarity)
        .unwrap_or(0.65)
        .clamp(0.20, 0.98);
    let max_sim = body
        .as_ref()
        .and_then(|b| b.max_similarity)
        .unwrap_or(0.99)
        .clamp(min_sim, 1.0);

    let samples = state.pg.list_person_sample_points(user_id, 500).await?;
    if samples.len() < 2 {
        return Ok(Json(json!({ "suggestions": [] })));
    }

    let point_ids: Vec<Uuid> = samples.iter().map(|(_, pid)| *pid).collect();
    let vectors = state.qdrant.get_vectors_by_ids(&point_ids).await?;

    let person_map: std::collections::HashMap<Uuid, crate::db::postgres::PersonRecord> =
        samples.iter().map(|(p, _)| (p.id, p.clone())).collect();

    let mut seen_pairs: std::collections::HashSet<(Uuid, Uuid)> = std::collections::HashSet::new();
    let mut suggestions = Vec::new();

    for (person_a, point_id) in &samples {
        let Some(vec) = vectors.get(point_id) else {
            continue;
        };

        let matches = state
            .qdrant
            .search_user_faces(user_id, vec.clone(), 5, min_sim)
            .await?;

        for m in matches {
            if m.similarity > max_sim {
                continue;
            }
            let Some(resolved_b) = state.pg.get_resolved_person(m.person_id, user_id).await? else {
                continue;
            };
            if resolved_b.id == person_a.id {
                continue;
            }
            if !person_map.contains_key(&resolved_b.id) {
                continue;
            }

            let pair = if person_a.id < resolved_b.id {
                (person_a.id, resolved_b.id)
            } else {
                (resolved_b.id, person_a.id)
            };

            if seen_pairs.insert(pair) {
                suggestions.push(json!({
                    "similarity": m.similarity,
                    "person_a": person_a,
                    "person_b": resolved_b
                }));
            }
        }
    }

    suggestions.sort_by(|a, b| {
        let sa = a["similarity"].as_f64().unwrap_or(0.0);
        let sb = b["similarity"].as_f64().unwrap_or(0.0);
        sb.total_cmp(&sa)
    });
    suggestions.truncate(30);

    Ok(Json(json!({ "suggestions": suggestions })))
}

/// PATCH /api/v1/persons/:id/avatar/:face_id
/// Manually set any detected face crop as the person's primary avatar.
pub async fn set_primary_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((person_id, face_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let updated = state
        .pg
        .set_primary_avatar(person_id, user_id, face_id)
        .await?
        .ok_or_else(|| AppError::NotFound("Person or face not found".to_string()))?;

    Ok(Json(json!({ "person": updated })))
}

#[derive(Debug, Deserialize)]
pub struct SetWatchlistBody {
    pub is_watchlist: bool,
    pub watchlist_reason: Option<String>,
}

/// PATCH /api/v1/persons/:id/watchlist
/// Toggle watchlist / priority alert status for a person profile.
pub async fn set_watchlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    Json(body): Json<SetWatchlistBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let reason = body
        .watchlist_reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let updated = state
        .pg
        .set_person_watchlist(person_id, user_id, body.is_watchlist, reason)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    Ok(Json(json!({ "person": updated })))
}

#[derive(Debug, sqlx::FromRow)]
struct CoAppearanceRow {
    person_a_id: Uuid,
    person_b_id: Uuid,
    shared_media_count: i64,
    sample_filenames: Vec<String>,
    already_linked: bool,
}

async fn query_co_appearances(
    state: &AppState,
    user_id: Uuid,
    filter_person_id: Option<Uuid>,
    limit: i64,
) -> AppResult<Vec<Value>> {
    let rows = sqlx::query_as::<_, CoAppearanceRow>(
        r#"
        WITH resolved_faces AS (
            SELECT DISTINCT
                f.media_id,
                m.original_filename,
                COALESCE(p.linked_to_person_id, p.id) AS main_person_id
            FROM faces f
            JOIN persons p ON p.id = f.person_id AND p.user_id = f.user_id
            JOIN media_files m ON m.id = f.media_id AND m.user_id = f.user_id
            WHERE f.user_id = $1
        ),
        pairs AS (
            SELECT
                a.main_person_id AS person_a_id,
                b.main_person_id AS person_b_id,
                COUNT(DISTINCT a.media_id)::BIGINT AS shared_media_count,
                (ARRAY_AGG(DISTINCT a.original_filename))[1:5] AS sample_filenames
            FROM resolved_faces a
            JOIN resolved_faces b
              ON a.media_id = b.media_id
             AND a.main_person_id < b.main_person_id
            WHERE ($2::UUID IS NULL OR a.main_person_id = $2 OR b.main_person_id = $2)
            GROUP BY a.main_person_id, b.main_person_id
        )
        SELECT
            pr.person_a_id,
            pr.person_b_id,
            pr.shared_media_count,
            COALESCE(pr.sample_filenames, '{}') AS sample_filenames,
            EXISTS (
                SELECT 1 FROM person_links pl
                WHERE pl.user_id = $1
                  AND pl.person_id = pr.person_a_id
                  AND pl.linked_person_id = pr.person_b_id
            ) AS already_linked
        FROM pairs pr
        ORDER BY pr.shared_media_count DESC
        LIMIT $3
        "#,
    )
    .bind(user_id)
    .bind(filter_person_id)
    .bind(limit)
    .fetch_all(state.pg.pool())
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let Some(pa) = state.pg.get_resolved_person(r.person_a_id, user_id).await? else {
            continue;
        };
        let Some(pb) = state.pg.get_resolved_person(r.person_b_id, user_id).await? else {
            continue;
        };
        out.push(json!({
            "person_a": pa,
            "person_b": pb,
            "shared_media_count": r.shared_media_count,
            "sample_filenames": r.sample_filenames,
            "already_linked": r.already_linked
        }));
    }
    Ok(out)
}

/// GET /api/v1/persons/co-appearances
pub async fn discover_co_appearances(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let pairs = query_co_appearances(&state, user_id, None, 100).await?;
    Ok(Json(json!({ "pairs": pairs })))
}

/// GET /api/v1/persons/:id/co-appearances
pub async fn get_person_co_appearances(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let pairs = query_co_appearances(&state, user_id, Some(person_id), 50).await?;
    Ok(Json(json!({ "pairs": pairs })))
}

#[derive(Debug, Deserialize)]
pub struct AutoLinkCoAppearancesBody {
    pub min_shared_media: Option<i64>,
}

/// POST /api/v1/persons/co-appearances/auto-link
pub async fn auto_link_co_appearances(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<AutoLinkCoAppearancesBody>>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let min_shared = body
        .and_then(|b| b.min_shared_media)
        .unwrap_or(1)
        .max(1);

    let pairs = query_co_appearances(&state, user_id, None, 200).await?;
    let mut linked_count = 0usize;

    for item in pairs {
        let shared = item["shared_media_count"].as_i64().unwrap_or(0);
        let already = item["already_linked"].as_bool().unwrap_or(false);
        if shared < min_shared || already {
            continue;
        }
        let Some(id_a) = item["person_a"]["id"].as_str().and_then(|s| Uuid::parse_str(s).ok()) else {
            continue;
        };
        let Some(id_b) = item["person_b"]["id"].as_str().and_then(|s| Uuid::parse_str(s).ok()) else {
            continue;
        };
        if state
            .pg
            .link_persons(user_id, id_a, id_b, "Co-Appears With")
            .await?
        {
            linked_count += 1;
        }
    }

    Ok(Json(json!({ "linked_pairs_count": linked_count })))
}

#[derive(Debug, Deserialize)]
pub struct SetPinBody {
    pub pinned: bool,
}

/// GET /api/v1/persons/pinned
/// Returns up to 6 pinned person profiles for the current tenant (synced across desktop & phone).
pub async fn list_pinned_persons(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let rows = sqlx::query_as::<_, crate::db::postgres::PersonRecord>(
        r#"
        SELECT id, user_id, name, bio, about, location, occupation, tags, social_links,
               primary_face_path, face_count, is_watchlist, watchlist_reason, created_at, updated_at
        FROM persons
        WHERE user_id = $1
          AND is_pinned = TRUE
          AND linked_to_person_id IS NULL
        ORDER BY pinned_at ASC NULLS LAST, updated_at DESC
        LIMIT 6
        "#,
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let count = rows.len();
    Ok(Json(json!({
        "persons": rows,
        "count": count,
        "max": 6
    })))
}

/// POST /api/v1/persons/:id/pin
/// Pins or unpins a person profile to the Dashboard (max 6 allowed per tenant).
pub async fn set_person_pinned(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    Json(body): Json<SetPinBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let person = state
        .pg
        .get_resolved_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    if body.pinned {
        let already: Option<(bool,)> = sqlx::query_as(
            "SELECT is_pinned FROM persons WHERE id = $1 AND user_id = $2",
        )
        .bind(person.id)
        .bind(user_id)
        .fetch_optional(state.pg.pool())
        .await?;

        if !matches!(already, Some((true,))) {
            let (cnt,): (i64,) = sqlx::query_as(
                "SELECT COUNT(*)::BIGINT FROM persons WHERE user_id = $1 AND is_pinned = TRUE AND linked_to_person_id IS NULL",
            )
            .bind(user_id)
            .fetch_one(state.pg.pool())
            .await?;

            if cnt >= 6 {
                return Err(AppError::BadRequest(
                    "Maximum 6 pinned profiles allowed. Unpin one first.".to_string(),
                ));
            }
        }

        sqlx::query(
            "UPDATE persons SET is_pinned = TRUE, pinned_at = COALESCE(pinned_at, NOW()) WHERE id = $1 AND user_id = $2",
        )
        .bind(person.id)
        .bind(user_id)
        .execute(state.pg.pool())
        .await?;
    } else {
        sqlx::query(
            "UPDATE persons SET is_pinned = FALSE, pinned_at = NULL WHERE id = $1 AND user_id = $2",
        )
        .bind(person.id)
        .bind(user_id)
        .execute(state.pg.pool())
        .await?;
    }

    let pinned_rows: Vec<(Uuid,)> = sqlx::query_as(
        r#"
        SELECT id FROM persons
        WHERE user_id = $1 AND is_pinned = TRUE AND linked_to_person_id IS NULL
        ORDER BY pinned_at ASC NULLS LAST, updated_at DESC
        LIMIT 6
        "#,
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let pinned_ids: Vec<Uuid> = pinned_rows.into_iter().map(|(id,)| id).collect();
    Ok(Json(json!({
        "pinned": body.pinned,
        "count": pinned_ids.len(),
        "max": 6,
        "pinned_ids": pinned_ids
    })))
}

#[derive(Debug, serde::Serialize)]
pub struct GraphNodeDto {
    pub id: Uuid,
    pub name: String,
    pub photo: String,
}

#[derive(Debug, serde::Serialize)]
pub struct GraphLinkDto {
    pub source: Uuid,
    pub target: Uuid,
    pub weight: i64,
}

/// GET /api/v1/persons/:id/graph
/// Returns a force-directed graph of all persons co-appearing in the same media_id as the target person.
pub async fn get_person_graph(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let center = state
        .pg
        .get_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    let rows: Vec<(Uuid, Option<String>, String, i64)> = sqlx::query_as(
        r#"
        SELECT p.id, p.name, p.primary_face_path, COUNT(DISTINCT f1.media_id)::bigint AS weight
        FROM faces f1
        JOIN faces f2 ON f1.media_id = f2.media_id
        JOIN persons p ON p.id = f2.person_id
        WHERE f1.person_id = $1
          AND f2.person_id <> $1
          AND f1.user_id = $2
          AND p.linked_to_person_id IS NULL
        GROUP BY p.id, p.name, p.primary_face_path
        ORDER BY weight DESC
        LIMIT 60
        "#,
    )
    .bind(person_id)
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let to_photo_url = |path: &str| -> String {
        if path.is_empty() {
            String::new()
        } else {
            format!("/api/v1/storage/{path}")
        }
    };

    let mut nodes = Vec::with_capacity(rows.len() + 1);
    nodes.push(GraphNodeDto {
        id: center.id,
        name: center.name.unwrap_or_else(|| "Unnamed Subject".to_string()),
        photo: to_photo_url(&center.primary_face_path),
    });

    let mut links = Vec::with_capacity(rows.len());
    for (other_id, other_name, other_photo, weight) in rows {
        nodes.push(GraphNodeDto {
            id: other_id,
            name: other_name.unwrap_or_else(|| "Unnamed Subject".to_string()),
            photo: to_photo_url(&other_photo),
        });
        links.push(GraphLinkDto {
            source: center.id,
            target: other_id,
            weight,
        });
    }

    Ok(Json(json!({
        "nodes": nodes,
        "links": links
    })))
}

#[derive(Debug, Deserialize)]
pub struct BulkDeleteBody {
    pub ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct BulkMergeBody {
    pub ids: Vec<Uuid>,
    pub target_id: Uuid,
}

#[derive(Debug, Deserialize)]
pub struct CustomFieldSchemaBody {
    pub fields: Vec<String>,
}

/// POST /api/v1/persons/bulk-delete
pub async fn bulk_delete_persons(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BulkDeleteBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let (deleted_count, point_ids, crop_paths) =
        state.pg.bulk_delete_persons(user_id, &body.ids).await?;

    if !point_ids.is_empty() {
        let _ = state.qdrant.delete_points_by_ids(&point_ids).await;
    }
    for id in &body.ids {
        let _ = state.qdrant.delete_person_centroid(*id).await;
    }
    for path in crop_paths {
        let _ = state.storage.delete_file(&path).await;
    }

    Ok(Json(json!({
        "deleted": deleted_count
    })))
}

/// POST /api/v1/persons/bulk-merge
pub async fn bulk_merge_persons(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BulkMergeBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let point_ids = state
        .pg
        .bulk_merge_persons(user_id, &body.ids, body.target_id)
        .await?;

    if !point_ids.is_empty() {
        state
            .qdrant
            .reassign_points_person(&point_ids, body.target_id)
            .await?;
    }
    for id in &body.ids {
        if *id != body.target_id {
            let _ = state.qdrant.delete_person_centroid(*id).await;
        }
    }
    spawn_recompute_centroid(state.pg.clone(), state.qdrant.clone(), user_id, body.target_id);

    Ok(Json(json!({
        "target_id": body.target_id,
        "merged_count": body.ids.iter().filter(|id| **id != body.target_id).count()
    })))
}

/// GET /api/v1/settings/custom-fields
pub async fn get_custom_field_schema(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    let fields = state.pg.get_custom_field_schema().await?;
    Ok(Json(json!({ "fields": fields })))
}

/// POST /api/v1/settings/custom-fields
pub async fn set_custom_field_schema(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CustomFieldSchemaBody>,
) -> AppResult<Json<Value>> {
    let _user_id = resolve_user(&headers, &state.pg).await?;
    let fields = state.pg.set_custom_field_schema(&body.fields).await?;
    Ok(Json(json!({ "fields": fields })))
}

/// GET /api/v1/persons/:id/timeline
/// Unified chronological timeline across investigations, uploaded media/video, and RTSP CCTV cameras.
pub async fn get_person_timeline(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let media_rows: Vec<(
        Uuid,
        String,
        String,
        String,
        Option<f32>,
        f32,
        Option<i64>,
        chrono::DateTime<chrono::Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT f.media_id, m.media_type, m.original_filename, f.crop_path,
               f.match_similarity, f.quality_score, f.frame_timestamp_ms, f.created_at
        FROM faces f
        JOIN media_files m ON m.id = f.media_id
        JOIN persons p ON p.id = f.person_id
        WHERE f.user_id = $1 AND (p.id = $2 OR p.linked_to_person_id = $2)
        ORDER BY f.created_at DESC
        LIMIT 200
        "#,
    )
    .bind(user_id)
    .bind(person_id)
    .fetch_all(state.pg.pool())
    .await?;

    let inv_rows: Vec<(
        Uuid,
        String,
        Option<String>,
        String,
        Option<f32>,
        Option<String>,
        Option<String>,
        chrono::DateTime<chrono::Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT i.id, i.title, i.case_number, ip.match_status, ip.similarity,
               ip.source_filename, ip.note, ip.created_at
        FROM investigation_persons ip
        JOIN investigations i ON i.id = ip.investigation_id
        JOIN persons p ON p.id = ip.person_id
        WHERE ip.user_id = $1 AND (p.id = $2 OR p.linked_to_person_id = $2)
        ORDER BY ip.created_at DESC
        LIMIT 200
        "#,
    )
    .bind(user_id)
    .bind(person_id)
    .fetch_all(state.pg.pool())
    .await?;

    let cctv_rows: Vec<(
        Uuid,
        String,
        f32,
        Option<String>,
        chrono::DateTime<chrono::Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT c.camera_id, c.camera_name, c.similarity, c.snapshot_url, c.seen_at
        FROM cctv_sightings c
        JOIN persons p ON p.id = c.person_id
        WHERE c.user_id = $1 AND (p.id = $2 OR p.linked_to_person_id = $2)
        ORDER BY c.seen_at DESC
        LIMIT 200
        "#,
    )
    .bind(user_id)
    .bind(person_id)
    .fetch_all(state.pg.pool())
    .await?;

    let mut events: Vec<(chrono::DateTime<chrono::Utc>, Value)> = Vec::new();

    for (media_id, media_type, filename, crop_path, sim, qual, ts_ms, created_at) in media_rows {
        events.push((
            created_at,
            json!({
                "kind": "media",
                "timestamp": created_at,
                "title": format!("{} Appearance: {}", media_type.to_uppercase(), filename),
                "subtitle": ts_ms.map(|ms| format!("Video @ {:.1}s", ms as f64 / 1000.0)).unwrap_or_else(|| "Image Upload".to_string()),
                "media_id": media_id,
                "crop_path": crop_path,
                "similarity": sim,
                "quality_score": qual,
                "frame_timestamp_ms": ts_ms,
            }),
        ));
    }

    for (inv_id, title, case_number, match_status, sim, src_file, note, created_at) in inv_rows {
        events.push((
            created_at,
            json!({
                "kind": "investigation",
                "timestamp": created_at,
                "title": format!("Case: {}", title),
                "subtitle": format!("{}{} · {}", case_number.as_deref().unwrap_or("CASE"), src_file.as_deref().map(|s| format!(" · {s}")).unwrap_or_default(), match_status.to_uppercase()),
                "investigation_id": inv_id,
                "similarity": sim,
                "note": note,
            }),
        ));
    }

    for (cam_id, cam_name, sim, snap_url, seen_at) in cctv_rows {
        events.push((
            seen_at,
            json!({
                "kind": "cctv",
                "timestamp": seen_at,
                "title": format!("CCTV Camera: {}", cam_name),
                "subtitle": format!("Live RTSP Match ({:.1}%)", sim * 100.0),
                "camera_id": cam_id,
                "similarity": sim,
                "snapshot_url": snap_url,
            }),
        ));
    }

    events.sort_by(|a, b| b.0.cmp(&a.0));
    let sorted: Vec<Value> = events.into_iter().map(|(_, v)| v).collect();

    Ok(Json(json!({
        "person_id": person_id,
        "events": sorted
    })))
}
