use std::sync::Arc;

use axum::{
    extract::{Multipart, Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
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
}

#[derive(Debug, Deserialize)]
pub struct UpdatePersonBody {
    pub name: Option<String>,
    pub bio: Option<String>,
    pub location: Option<String>,
    pub occupation: Option<String>,
    pub tags: Option<Vec<String>>,
}

/// GET /api/v1/persons?q=...&limit=...&offset=...
pub async fn list_persons(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<PersonsQuery>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let offset = query.offset.unwrap_or(0).max(0);

    let persons = state
        .pg
        .list_persons(user_id, query.q.as_deref(), limit, offset)
        .await?;
    Ok(Json(json!({ "persons": persons })))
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

        let face = faces
            .into_iter()
            .next()
            .ok_or_else(|| AppError::BadRequest("No face detected in uploaded photo".to_string()))?;

        let face_id = Uuid::new_v4();
        let qdrant_point_id = Uuid::new_v4();
        let media_id = Uuid::new_v4();
        let raw_key = state
            .storage
            .save_raw_media(user_id, media_id, "jpg", &bytes)
            .await?;

        let (media, _) = state
            .pg
            .create_media_and_job(user_id, "image", "manual_profile.jpg", "image/jpeg", &raw_key)
            .await?;

        primary_face_path = state
            .storage
            .save_face_crop(user_id, person_id, face_id, &face.crop_jpeg)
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
                &primary_face_path,
                face.bbox,
                face.confidence,
                None,
                None,
                None,
                face.quality_score,
            )
            .await?;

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
        .get_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    let limit = page.limit.unwrap_or(100).clamp(1, 500);
    let offset = page.offset.unwrap_or(0).max(0);
    let faces = state
        .pg
        .list_faces_for_person(person_id, user_id, limit, offset)
        .await?;
    let links = state.pg.list_linked_persons(user_id, person_id).await?;

    Ok(Json(json!({
        "person": person,
        "faces": faces,
        "links": links
    })))
}

/// PATCH /api/v1/persons/:id
/// Update name and/or human past details (bio, location, occupation, tags).
pub async fn update_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(person_id): Path<Uuid>,
    Json(body): Json<UpdatePersonBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    let updated = state
        .pg
        .update_person_details(
            person_id,
            user_id,
            body.name.as_deref().map(str::trim),
            body.bio.as_deref().map(str::trim),
            body.location.as_deref().map(str::trim),
            body.occupation.as_deref().map(str::trim),
            body.tags.as_deref(),
        )
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    Ok(Json(json!({ "person": updated })))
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

    let (qdrant_point_id, crop_path) = state
        .pg
        .delete_face(face_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Face {face_id} not found")))?;

    state.qdrant.delete_points_by_ids(&[qdrant_point_id]).await?;
    let _ = state.storage.delete_file(&crop_path).await;

    Ok(Json(json!({ "deleted_face_id": face_id })))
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
    let match_thresh = state.settings.read().await.face_match_threshold;

    let min_sim = body
        .as_ref()
        .and_then(|b| b.min_similarity)
        .unwrap_or(0.35)
        .clamp(0.20, 0.90);
    let max_sim = body
        .as_ref()
        .and_then(|b| b.max_similarity)
        .unwrap_or(match_thresh.max(0.45))
        .clamp(min_sim, 0.99);

    let samples = state.pg.list_person_sample_points(user_id, 200).await?;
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
