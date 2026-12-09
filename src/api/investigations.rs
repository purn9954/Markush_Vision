use std::path::Path as FsPath;
use std::sync::Arc;

use axum::{
    extract::{Multipart, Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::api::{resolve_user, AppState, StagedUpload};
use crate::error::{AppError, AppResult};
use crate::ml::detector::DetectConfig;
use crate::ml::exif::{load_oriented_image, open_oriented_image};
use crate::ml::ExtractedFace;
use crate::video::{extract_frame_paths, upsert_best_video_track, VideoFaceTrack};

#[derive(Debug, Deserialize)]
pub struct CreateInvestigationBody {
    pub case_number: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub lead_officer: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateInvestigationBody {
    pub title: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub lead_officer: Option<String>,
    pub status: Option<String>,
    pub diagram_json: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ApprovedFaceItem {
    pub index: usize,
    pub face_indices: Option<Vec<usize>>,
    pub name: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ApproveInvestigationFacesBody {
    pub staging_id: Uuid,
    pub approved_items: Vec<ApprovedFaceItem>,
    pub keep_staging: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct LinkInvestigationPersonBody {
    pub person_id: Uuid,
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateNoteBody {
    pub title: String,
    pub content: String,
    pub linked_person_id: Option<Uuid>,
}

fn is_video_file(filename: &str, mime_type: &str) -> bool {
    if mime_type.to_lowercase().starts_with("video/") {
        return true;
    }
    let ext = FsPath::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    matches!(ext.as_str(), "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v")
}

/// GET /api/v1/investigations
pub async fn list_investigations(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let investigations = state.pg.list_investigations(user_id).await?;
    Ok(Json(json!({ "investigations": investigations })))
}

/// POST /api/v1/investigations
pub async fn create_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateInvestigationBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let title = body.title.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Investigation title is required".to_string()));
    }
    let case_number = body
        .case_number
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let short = &Uuid::new_v4().to_string()[..6].to_uppercase();
            format!("INV-{}", short)
        });

    let status = match body.status.as_deref() {
        Some("review") => "review",
        Some("closed") => "closed",
        _ => "active",
    };

    let inv = state
        .pg
        .create_investigation(
            user_id,
            &case_number,
            title,
            body.description.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            body.location.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            body.lead_officer.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            status,
        )
        .await?;

    let _ = state
        .pg
        .insert_investigation_event(
            user_id,
            inv.id,
            "case_created",
            &format!("Investigation {} ({}) created", inv.case_number, inv.title),
            "{}",
        )
        .await;

    Ok((StatusCode::CREATED, Json(json!({ "investigation": inv }))))
}

/// GET /api/v1/investigations/:id
pub async fn get_investigation_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let investigation = state
        .pg
        .get_investigation(inv_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Investigation {inv_id} not found")))?;

    let persons = state.pg.list_investigation_persons(inv_id, user_id).await?;
    let documents = state.pg.list_investigation_documents(inv_id, user_id).await?;
    let notes = state.pg.list_investigation_notes(inv_id, user_id).await?;
    let media = state.pg.list_investigation_media(inv_id, user_id).await?;
    let events = state.pg.list_investigation_events(inv_id, user_id).await?;

    Ok(Json(json!({
        "investigation": investigation,
        "persons": persons,
        "documents": documents,
        "notes": notes,
        "media": media,
        "events": events
    })))
}

/// PATCH /api/v1/investigations/:id
pub async fn update_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
    Json(body): Json<UpdateInvestigationBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let status = body.status.as_deref().and_then(|s| match s {
        "active" | "review" | "closed" => Some(s),
        _ => None,
    });

    let updated = state
        .pg
        .update_investigation(
            inv_id,
            user_id,
            body.title.as_deref().map(str::trim),
            body.description.as_deref().map(str::trim),
            body.location.as_deref().map(str::trim),
            body.lead_officer.as_deref().map(str::trim),
            status,
            body.diagram_json.as_deref(),
        )
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Investigation {inv_id} not found")))?;

    Ok(Json(json!({ "investigation": updated })))
}

/// DELETE /api/v1/investigations/:id
pub async fn delete_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let doc_paths = state
        .pg
        .delete_investigation(inv_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Investigation {inv_id} not found")))?;

    for p in doc_paths {
        let _ = state.storage.delete_file(&p).await;
    }

    Ok(Json(json!({ "deleted_investigation_id": inv_id })))
}

/// POST /api/v1/investigations/:id/analyze
/// Upload a batch of photos and/or videos for an investigation:
/// - Matches detected faces against Qdrant; matched persons are immediately linked to the investigation.
/// - Unmatched faces are either auto-approved into new profiles (if `auto_approve=true`)
///   or staged for selective user approval.
pub async fn analyze_investigation_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    state
        .pg
        .get_investigation(inv_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Investigation {inv_id} not found")))?;

    let mut auto_approve = false;
    let mut scan_only = false;
    let mut files: Vec<(String, String, Vec<u8>)> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        match field.name() {
            Some("auto_approve") => {
                let v = field.text().await.unwrap_or_default();
                auto_approve = v.trim() == "true" || v.trim() == "1";
            }
            Some("scan_only") => {
                let v = field.text().await.unwrap_or_default();
                scan_only = v.trim() == "true" || v.trim() == "1";
            }
            Some("file") | Some("files") => {
                let filename = field
                    .file_name()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "evidence.jpg".to_string());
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
                    files.push((filename, mime_type, bytes.to_vec()));
                }
            }
            _ => {}
        }
    }

    if scan_only {
        auto_approve = false;
    }

    if files.is_empty() {
        return Err(AppError::BadRequest("No photo or video files provided".to_string()));
    }

    let (detect_cfg, match_threshold, sample_fps, dedup_threshold, crowd_mode) = {
        let s = state.settings.read().await;
        (
            DetectConfig {
                conf_threshold: s.face_det_threshold,
                nms_threshold: s.face_nms_threshold,
                min_face_size: s.min_face_size_px,
            },
            s.face_match_threshold,
            s.video_sample_fps,
            s.video_intra_dedup_threshold,
            s.crowd_recall_mode,
        )
    };

    let mut matched_results = Vec::new();
    let mut auto_created_results = Vec::new();
    let mut staged_faces_all: Vec<ExtractedFace> = Vec::new();
    let mut staged_previews = Vec::new();
    let staging_id = Uuid::new_v4();

    for (filename, mime_type, bytes) in files {
        let is_video = is_video_file(&filename, &mime_type);
        let ext = FsPath::new(&filename)
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(if is_video { "mp4" } else { "jpg" });

        let media_id = Uuid::new_v4();
        let raw_key = state
            .storage
            .save_raw_media(user_id, media_id, ext, &bytes)
            .await?;

        let evidence_id = Uuid::new_v4();
        let evidence_path = state
            .storage
            .save_investigation_file(user_id, inv_id, evidence_id, ext, &bytes)
            .await?;

        let mut frame_dims: Option<(u32, u32)> = None;
        let extracted: Vec<(ExtractedFace, Option<i64>, Vec<crate::video::TrackObservation>)> = if is_video {
            let mut temp_video = tempfile::Builder::new()
                .suffix(&format!(".{ext}"))
                .tempfile()
                .map_err(|e| AppError::Video(format!("Temp video error: {e}")))?;
            std::io::Write::write_all(&mut temp_video, &bytes)?;
            let (_dir, frame_paths) = extract_frame_paths(temp_video.path(), sample_fps).await?;

            let mut tracks: Vec<VideoFaceTrack> = Vec::new();
            for (ts, fp) in frame_paths {
                let ml = Arc::clone(&state.ml);
                let cfg_clone = detect_cfg.clone();
                let fp_clone = fp.clone();
                let (w, h, faces) =
                    tokio::task::spawn_blocking(move || -> AppResult<(u32, u32, Vec<ExtractedFace>)> {
                        let img = open_oriented_image(&fp_clone)?;
                        let (w, h) = (img.width(), img.height());
                        let found = ml.process_image_with_options(&img, Some(&cfg_clone), crowd_mode)?;
                        Ok((w, h, found))
                    })
                    .await
                    .map_err(|e| AppError::Internal(e.into()))??;

                if frame_dims.is_none() {
                    frame_dims = Some((w, h));
                }
                for f in faces {
                    upsert_best_video_track(&mut tracks, f, ts, &fp, dedup_threshold);
                }
            }
            tracks
                .into_iter()
                .map(|t| {
                    let mean_emb = t.track_mean_embedding();
                    let mut best_face = t.best_face;
                    best_face.embedding = mean_emb;
                    (best_face, Some(t.best_timestamp_ms), t.observations)
                })
                .collect()
        } else {
            let ml = Arc::clone(&state.ml);
            let cfg_clone = detect_cfg.clone();
            let raw_clone = bytes.clone();
            let (w, h, faces) =
                tokio::task::spawn_blocking(move || -> AppResult<(u32, u32, Vec<ExtractedFace>)> {
                    let img = load_oriented_image(&raw_clone)?;
                    let (w, h) = (img.width(), img.height());
                    let found = ml.process_image_with_options(&img, Some(&cfg_clone), crowd_mode)?;
                    Ok((w, h, found))
                })
                .await
                .map_err(|e| AppError::Internal(e.into()))??;
            frame_dims = Some((w, h));
            faces.into_iter().map(|f| (f, None, Vec::new())).collect()
        };

        let media = state
            .pg
            .create_completed_media(
                user_id,
                if is_video { "video" } else { "image" },
                &filename,
                &mime_type,
                &raw_key,
                extracted.len() as i32,
            )
            .await?;

        let mut file_detections = Vec::new();

        for (face, timestamp_ms, observations) in extracted {
            let matches = state
                .qdrant
                .search_user_faces(user_id, face.embedding.clone(), 1, match_threshold)
                .await?;

            if let Some(best) = matches.first() {
                if let Some(person) = state.pg.get_resolved_person(best.person_id, user_id).await? {
                    let crop_key = if scan_only {
                        let preview_idx = 100_000 + matched_results.len();
                        state
                            .storage
                            .save_staging_crop(user_id, staging_id, preview_idx, &face.crop_jpeg)
                            .await?
                    } else {
                        let face_id = Uuid::new_v4();
                        let qdrant_point_id = Uuid::new_v4();
                        let crop_key = state
                            .storage
                            .save_face_crop(user_id, person.id, face_id, &face.crop_jpeg)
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
                                &crop_key,
                                face.bbox,
                                face.confidence,
                                Some(best.similarity),
                                timestamp_ms,
                                None,
                                face.quality_score,
                            )
                            .await?;
                        crop_key
                    };
                    state
                        .pg
                        .upsert_investigation_person(
                            user_id,
                            inv_id,
                            person.id,
                            "matched",
                            Some(best.similarity),
                            Some(&filename),
                            None,
                        )
                        .await?;

                    file_detections.push(json!({
                        "bbox": face.bbox,
                        "det_confidence": face.confidence,
                        "timestamp_ms": timestamp_ms,
                        "observations": observations,
                        "frame_width": frame_dims.map(|d| d.0),
                        "frame_height": frame_dims.map(|d| d.1),
                        "crop_path": crop_key,
                        "status": "matched",
                        "person_id": person.id,
                        "person_name": person.name,
                        "similarity": best.similarity,
                        "is_watchlist": person.is_watchlist,
                        "watchlist_reason": person.watchlist_reason
                    }));

                    matched_results.push(json!({
                        "person": person,
                        "similarity": best.similarity,
                        "source_filename": filename,
                        "crop_path": crop_key,
                        "timestamp_ms": timestamp_ms
                    }));
                    continue;
                }
            }

            // Unmatched face
            if auto_approve {
                let new_pid = Uuid::new_v4();
                let face_id = Uuid::new_v4();
                let qdrant_point_id = Uuid::new_v4();
                let crop_key = state
                    .storage
                    .save_face_crop(user_id, new_pid, face_id, &face.crop_jpeg)
                    .await?;
                let person = state.pg.create_person_with_id(new_pid, user_id, &crop_key).await?;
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
                        timestamp_ms,
                        None,
                        face.quality_score,
                    )
                    .await?;
                state
                    .pg
                    .upsert_investigation_person(
                        user_id,
                        inv_id,
                        person.id,
                        "approved_new",
                        None,
                        Some(&filename),
                        None,
                    )
                    .await?;

                file_detections.push(json!({
                    "bbox": face.bbox,
                    "det_confidence": face.confidence,
                    "timestamp_ms": timestamp_ms,
                    "observations": observations,
                    "frame_width": frame_dims.map(|d| d.0),
                    "frame_height": frame_dims.map(|d| d.1),
                    "crop_path": crop_key,
                    "status": "auto_created",
                    "person_id": person.id,
                    "person_name": person.name
                }));

                auto_created_results.push(json!({
                    "person": person,
                    "source_filename": filename,
                    "crop_path": crop_key,
                    "timestamp_ms": timestamp_ms
                }));
            } else {
                let idx = staged_faces_all.len();
                let preview_path = state
                    .storage
                    .save_staging_crop(user_id, staging_id, idx, &face.crop_jpeg)
                    .await?;
                file_detections.push(json!({
                    "bbox": face.bbox,
                    "det_confidence": face.confidence,
                    "timestamp_ms": timestamp_ms,
                    "observations": observations,
                    "frame_width": frame_dims.map(|d| d.0),
                    "frame_height": frame_dims.map(|d| d.1),
                    "crop_path": preview_path,
                    "status": "unmatched"
                }));
                staged_previews.push(json!({
                    "index": idx,
                    "preview_path": preview_path,
                    "source_filename": filename,
                    "det_confidence": face.confidence,
                    "quality_score": face.quality_score,
                    "timestamp_ms": timestamp_ms
                }));
                staged_faces_all.push(face);
            }
        }

        let det_json = serde_json::to_string(&file_detections).unwrap_or_else(|_| "[]".to_string());
        let _ = state
            .pg
            .insert_investigation_media(
                evidence_id,
                user_id,
                inv_id,
                &filename,
                if is_video { "video" } else { "image" },
                &mime_type,
                &evidence_path,
                &det_json,
            )
            .await;

        let _ = state
            .pg
            .insert_investigation_event(
                user_id,
                inv_id,
                "media_scan",
                &format!(
                    "Scanned {} ({} face(s) detected{})",
                    filename,
                    file_detections.len(),
                    if scan_only { ", scan-only" } else { "" }
                ),
                "{}",
            )
            .await;
    }

    // Cluster repeated unmatched faces across photos/videos into "Unknown Subject A/B/..."
    let cluster_threshold = match_threshold.max(0.46);
    struct TempCluster {
        indices: Vec<usize>,
        best_idx: usize,
        best_quality: f32,
        rep_embedding: Vec<f32>,
    }
    let mut clusters: Vec<TempCluster> = Vec::new();
    for (idx, face) in staged_faces_all.iter().enumerate() {
        let mut matched_cluster: Option<usize> = None;
        let mut best_sim = cluster_threshold;
        for (cid, cl) in clusters.iter().enumerate() {
            let sim = crate::ml::embedder::cosine_similarity(&face.embedding, &cl.rep_embedding);
            if sim >= best_sim {
                best_sim = sim;
                matched_cluster = Some(cid);
            }
        }
        if let Some(cid) = matched_cluster {
            let cl = &mut clusters[cid];
            cl.indices.push(idx);
            if face.quality_score > cl.best_quality {
                cl.best_quality = face.quality_score;
                cl.best_idx = idx;
                cl.rep_embedding = face.embedding.clone();
            }
        } else {
            clusters.push(TempCluster {
                indices: vec![idx],
                best_idx: idx,
                best_quality: face.quality_score,
                rep_embedding: face.embedding.clone(),
            });
        }
    }

    clusters.sort_by(|a, b| b.indices.len().cmp(&a.indices.len()));
    let unmatched_clusters: Vec<Value> = clusters
        .into_iter()
        .enumerate()
        .map(|(cid, cl)| {
            let letter = if cid < 26 {
                String::from((b'A' + cid as u8) as char)
            } else {
                format!("{}{}", (b'A' + ((cid / 26 - 1) % 26) as u8) as char, (b'A' + (cid % 26) as u8) as char)
            };
            let rep_preview = staged_previews
                .get(cl.best_idx)
                .and_then(|v| v["preview_path"].as_str())
                .unwrap_or("")
                .to_string();
            let previews: Vec<Value> = cl
                .indices
                .iter()
                .filter_map(|&i| staged_previews.get(i).cloned())
                .collect();
            json!({
                "cluster_id": cid,
                "label": format!("Unknown Subject {}", letter),
                "occurrence_count": cl.indices.len(),
                "representative_index": cl.best_idx,
                "representative_preview": rep_preview,
                "face_indices": cl.indices,
                "previews": previews
            })
        })
        .collect();

    let returned_staging_id = if !staged_faces_all.is_empty() {
        state.staging.write().await.insert(
            staging_id,
            StagedUpload {
                user_id,
                filename: format!("investigation_{}", inv_id),
                mime_type: "image/jpeg".to_string(),
                raw_storage_key: String::new(),
                faces: staged_faces_all,
            },
        );
        Some(staging_id)
    } else {
        None
    };

    Ok(Json(json!({
        "matched": matched_results,
        "auto_created": auto_created_results,
        "staging_id": returned_staging_id,
        "unmatched_staged": staged_previews,
        "unmatched_clusters": unmatched_clusters
    })))
}

/// POST /api/v1/investigations/:id/approve
/// Approves selected unmatched faces from an investigation analysis batch, creating person profiles
/// and linking them to the investigation.
pub async fn approve_investigation_faces(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
    Json(body): Json<ApproveInvestigationFacesBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    state
        .pg
        .get_investigation(inv_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Investigation {inv_id} not found")))?;

    let keep_staging = body.keep_staging.unwrap_or(false);
    let staged = if keep_staging {
        state
            .staging
            .read()
            .await
            .get(&body.staging_id)
            .cloned()
            .ok_or_else(|| AppError::NotFound("Staged investigation batch not found".to_string()))?
    } else {
        state
            .staging
            .write()
            .await
            .remove(&body.staging_id)
            .ok_or_else(|| AppError::NotFound("Staged investigation batch not found".to_string()))?
    };

    if staged.user_id != user_id {
        return Err(AppError::BadRequest("User mismatch".to_string()));
    }

    if !keep_staging {
        let _ = state.storage.delete_staging_dir(user_id, body.staging_id).await;
    }

    let mut approved_count = 0usize;
    let mut created_persons = Vec::new();
    let media = state
        .pg
        .create_completed_media(
            user_id,
            "image",
            "investigation_approved_batch",
            "image/jpeg",
            "investigation_batch",
            body.approved_items.len() as i32,
        )
        .await?;

    for item in body.approved_items {
        let mut indices = item.face_indices.clone().unwrap_or_else(|| vec![item.index]);
        if indices.is_empty() {
            indices.push(item.index);
        }
        let valid_faces: Vec<&ExtractedFace> = indices
            .iter()
            .filter_map(|&idx| staged.faces.get(idx))
            .collect();
        let Some(first_face) = valid_faces.first() else {
            continue;
        };

        let new_pid = Uuid::new_v4();
        let first_face_id = Uuid::new_v4();
        let primary_crop_key = state
            .storage
            .save_face_crop(user_id, new_pid, first_face_id, &first_face.crop_jpeg)
            .await?;

        let person = state
            .pg
            .create_manual_person(
                new_pid,
                user_id,
                item.name.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                None,
                None,
                None,
                &["investigation".to_string()],
                &primary_crop_key,
            )
            .await?;

        for (i, face) in valid_faces.into_iter().enumerate() {
            let face_id = if i == 0 { first_face_id } else { Uuid::new_v4() };
            let qdrant_point_id = Uuid::new_v4();
            let crop_key = if i == 0 {
                primary_crop_key.clone()
            } else {
                state
                    .storage
                    .save_face_crop(user_id, new_pid, face_id, &face.crop_jpeg)
                    .await?
            };

            state
                .qdrant
                .upsert_face(qdrant_point_id, user_id, person.id, media.id, face.embedding.clone())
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
                )
                .await?;
        }

        state
            .pg
            .upsert_investigation_person(
                user_id,
                inv_id,
                person.id,
                "approved_new",
                None,
                None,
                item.note.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            )
            .await?;

        created_persons.push(json!({
            "index": item.index,
            "person": person
        }));
        approved_count += 1;
    }

    if approved_count > 0 {
        let _ = state
            .pg
            .insert_investigation_event(
                user_id,
                inv_id,
                "faces_approved",
                &format!("Approved and created {approved_count} new subject profile(s)"),
                "{}",
            )
            .await;
    }

    Ok(Json(json!({
        "approved_count": approved_count,
        "created_persons": created_persons
    })))
}

/// POST /api/v1/investigations/:id/persons
pub async fn link_person_to_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
    Json(body): Json<LinkInvestigationPersonBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    state
        .pg
        .upsert_investigation_person(
            user_id,
            inv_id,
            body.person_id,
            "linked",
            None,
            None,
            body.note.as_deref().map(str::trim),
        )
        .await?;
    let persons = state.pg.list_investigation_persons(inv_id, user_id).await?;
    let _ = state
        .pg
        .insert_investigation_event(
            user_id,
            inv_id,
            "person_linked",
            &format!("Linked existing subject profile {}", body.person_id),
            "{}",
        )
        .await;
    Ok(Json(json!({ "persons": persons })))
}

/// DELETE /api/v1/investigations/:id/persons/:person_id
pub async fn unlink_person_from_investigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((inv_id, person_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    state
        .pg
        .remove_investigation_person(inv_id, person_id, user_id)
        .await?;
    let _ = state
        .pg
        .insert_investigation_event(
            user_id,
            inv_id,
            "person_unlinked",
            &format!("Unlinked subject profile {person_id}"),
            "{}",
        )
        .await;
    Ok(Json(json!({ "removed": true })))
}

/// POST /api/v1/investigations/:id/documents
pub async fn upload_investigation_document(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    state
        .pg
        .get_investigation(inv_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Investigation {inv_id} not found")))?;

    let mut description: Option<String> = None;
    let mut linked_person_id: Option<Uuid> = None;
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut filename = String::from("document.bin");
    let mut mime_type = String::from("application/octet-stream");

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        match field.name() {
            Some("description") => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    description = Some(v.trim().to_string());
                }
            }
            Some("linked_person_id") => {
                let v = field.text().await.unwrap_or_default();
                if let Ok(pid) = Uuid::parse_str(v.trim()) {
                    linked_person_id = Some(pid);
                }
            }
            Some("file") => {
                if let Some(n) = field.file_name() {
                    if !n.trim().is_empty() {
                        filename = n.trim().to_string();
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

    let bytes = file_bytes.ok_or_else(|| AppError::BadRequest("Missing 'file'".to_string()))?;
    let ext = FsPath::new(&filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("bin")
        .to_lowercase();

    let doc_id = Uuid::new_v4();
    let storage_path = state
        .storage
        .save_investigation_file(user_id, inv_id, doc_id, &ext, &bytes)
        .await?;

    let doc = state
        .pg
        .insert_investigation_document(
            doc_id,
            user_id,
            inv_id,
            linked_person_id,
            &filename,
            &mime_type,
            bytes.len() as i64,
            &storage_path,
            description.as_deref(),
        )
        .await?;

    let _ = state
        .pg
        .insert_investigation_event(
            user_id,
            inv_id,
            "document_uploaded",
            &format!("Uploaded document \"{}\"", doc.original_filename),
            "{}",
        )
        .await;

    Ok((StatusCode::CREATED, Json(json!({ "document": doc }))))
}

/// DELETE /api/v1/investigations/:id/documents/:doc_id
pub async fn delete_investigation_document(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((inv_id, doc_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let path = state
        .pg
        .delete_investigation_document(doc_id, inv_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound("Document not found".to_string()))?;
    let _ = state.storage.delete_file(&path).await;
    Ok(Json(json!({ "deleted_document_id": doc_id })))
}

/// POST /api/v1/investigations/:id/notes
pub async fn create_investigation_note(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
    Json(body): Json<CreateNoteBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let title = body.title.trim();
    let content = body.content.trim();
    if title.is_empty() || content.is_empty() {
        return Err(AppError::BadRequest("Title and content are required".to_string()));
    }
    let note = state
        .pg
        .insert_investigation_note(user_id, inv_id, body.linked_person_id, title, content)
        .await?;
    let _ = state
        .pg
        .insert_investigation_event(
            user_id,
            inv_id,
            "note_added",
            &format!("Added note \"{}\"", note.title),
            "{}",
        )
        .await;
    Ok((StatusCode::CREATED, Json(json!({ "note": note }))))
}

/// DELETE /api/v1/investigations/:id/notes/:note_id
pub async fn delete_investigation_note(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((inv_id, note_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    state
        .pg
        .delete_investigation_note(note_id, inv_id, user_id)
        .await?;
    Ok(Json(json!({ "deleted_note_id": note_id })))
}
