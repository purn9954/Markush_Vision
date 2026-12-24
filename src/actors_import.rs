use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use uuid::Uuid;

use crate::api::persons::SocialLink;
use crate::api::web_archive::{detect_platform_from_url, import_wikipedia_into_person};
use crate::api::AppState;
use crate::db::{PostgresRepo, VectorRepo};
use crate::error::{AppError, AppResult};
use crate::ml::detector::DetectConfig;
use crate::ml::exif::open_oriented_image;
use crate::ml::{ExtractedFace, FacePipeline};
use crate::storage::StorageService;

/// Parses RFC-4180 CSV text into rows of string fields.
fn parse_csv_records(content: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut current_row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = content.chars().peekable();

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                '"' => in_quotes = true,
                ',' => current_row.push(std::mem::take(&mut field)),
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    current_row.push(std::mem::take(&mut field));
                    if !(current_row.len() == 1 && current_row[0].is_empty()) {
                        rows.push(std::mem::take(&mut current_row));
                    } else {
                        current_row.clear();
                    }
                }
                '\n' => {
                    current_row.push(std::mem::take(&mut field));
                    if !(current_row.len() == 1 && current_row[0].is_empty()) {
                        rows.push(std::mem::take(&mut current_row));
                    } else {
                        current_row.clear();
                    }
                }
                _ => field.push(c),
            }
        }
    }

    if !field.is_empty() || !current_row.is_empty() {
        current_row.push(field);
        rows.push(current_row);
    }

    rows
}

fn non_unknown(s: &str) -> Option<String> {
    let t = s.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("unknown") || t.starts_with("Unknown (") {
        None
    } else {
        Some(t.to_string())
    }
}

fn build_social_links(get: &dyn Fn(&str) -> String) -> Vec<SocialLink> {
    let mut links = Vec::new();
    let mut seen = HashSet::new();

    let mut push_url = |platform_override: Option<&str>, raw: &str| {
        let u = raw.trim();
        if !u.starts_with("http://") && !u.starts_with("https://") {
            return;
        }
        let norm = u.trim_end_matches('/').to_lowercase();
        if seen.insert(norm) {
            let platform = platform_override
                .unwrap_or_else(|| detect_platform_from_url(u))
                .to_string();
            links.push(SocialLink {
                platform,
                url: u.to_string(),
                handle: None,
            });
        }
    };

    push_url(Some("Wikipedia"), &get("wikipedia_url"));
    push_url(Some("IMDb"), &get("imdb_url"));
    let qid = get("wikidata_qid");
    if !qid.trim().is_empty() {
        push_url(Some("Wikidata"), &format!("https://www.wikidata.org/wiki/{}", qid.trim()));
    }
    push_url(Some("Website"), &get("official_website"));

    for part in get("other_source_urls").split(';') {
        push_url(None, part);
    }

    links
}

/// Imports all 7,700 actor profiles from actors_master.csv and all 3,366 photos from image_metadata.csv.
pub async fn run_actors_import(
    pg: PostgresRepo,
    qdrant: VectorRepo,
    storage: StorageService,
    ml: Arc<FacePipeline>,
    dataset_dir: &Path,
    external_user_id: &str,
    sync_wiki: bool,
    state_for_wiki: Option<AppState>,
) -> AppResult<()> {
    let user = pg.ensure_user(external_user_id).await?;
    let user_id = user.id;

    let master_path = dataset_dir.join("actors_master.csv");
    let image_meta_path = dataset_dir.join("image_metadata.csv");
    let dataset_parent = dataset_dir.parent().unwrap_or(dataset_dir);

    let master_content = std::fs::read_to_string(&master_path)?;
    let master_rows = parse_csv_records(&master_content);
    if master_rows.is_empty() {
        return Err(AppError::BadRequest("actors_master.csv is empty".to_string()));
    }

    let hdr: HashMap<String, usize> = master_rows[0]
        .iter()
        .enumerate()
        .map(|(i, h)| (h.trim().to_string(), i))
        .collect();

    // Load existing persons by actor_id tag for idempotency
    let existing_persons: Vec<(Uuid, Vec<String>)> = sqlx::query_as(
        "SELECT id, tags FROM persons WHERE user_id = $1 AND 'indian-actor' = ANY(tags)",
    )
    .bind(user_id)
    .fetch_all(pg.pool())
    .await?;

    let mut actor_to_person: HashMap<String, Uuid> = HashMap::new();
    for (pid, tags) in existing_persons {
        for t in tags {
            if t.starts_with("IND_") {
                actor_to_person.insert(t, pid);
            }
        }
    }

    let mut created_profiles = 0usize;
    let mut skipped_profiles = 0usize;
    let mut wiki_urls: Vec<(Uuid, String)> = Vec::new();

    for row in master_rows.iter().skip(1) {
        let get = |col: &str| -> String {
            hdr.get(col)
                .and_then(|&i| row.get(i))
                .cloned()
                .unwrap_or_default()
        };

        let actor_id = get("actor_id").trim().to_string();
        if actor_id.is_empty() {
            continue;
        }
        let wiki_url = get("wikipedia_url").trim().to_string();

        if let Some(&existing_pid) = actor_to_person.get(&actor_id) {
            skipped_profiles += 1;
            if !wiki_url.is_empty() {
                wiki_urls.push((existing_pid, wiki_url));
            }
            continue;
        }

        let full_name = get("full_name").trim().to_string();
        let profession = non_unknown(&get("profession"));
        let primary_industry = non_unknown(&get("primary_industry"));
        let occupation = match (&profession, &primary_industry) {
            (Some(p), Some(i)) => Some(format!("{p} — {i}")),
            (Some(p), None) => Some(p.clone()),
            (None, Some(i)) => Some(i.clone()),
            (None, None) => None,
        };

        let birthplace = non_unknown(&get("birthplace"));
        let state_assoc = non_unknown(&get("state_association"));
        let location = match (&birthplace, &state_assoc) {
            (Some(b), Some(s)) if !b.eq_ignore_ascii_case(s) => Some(format!("{b}, {s}")),
            (Some(b), _) => Some(b.clone()),
            (None, Some(s)) => Some(s.clone()),
            (None, None) => None,
        };

        let gender = non_unknown(&get("gender"));
        let languages = non_unknown(&get("languages"));
        let alt_names = non_unknown(&get("alternate_names"));
        let all_industries = non_unknown(&get("all_industries"));
        let state_conn = non_unknown(&get("state_connection_type"));
        let imdb_id = non_unknown(&get("imdb_id"));
        let wikidata_qid = non_unknown(&get("wikidata_qid"));
        let licenses = non_unknown(&get("image_licenses"));
        let verif = non_unknown(&get("verification_status"));
        let coll_ts = non_unknown(&get("collection_timestamp"));

        let mut about_parts = Vec::new();
        about_parts.push(format!(
            "{} ({})",
            full_name,
            gender.as_deref().unwrap_or("Actor")
        ));
        if let Some(occ) = &occupation {
            about_parts.push(format!("Profession & Industry: {occ}"));
        }
        if let Some(loc) = &location {
            about_parts.push(format!("Origin: {loc}"));
        }
        if let Some(lang) = &languages {
            about_parts.push(format!("Languages: {lang}"));
        }
        let about = about_parts.join(" · ");

        let mut bio_lines = vec!["=== STRUCTURED PROFILE FACTS ===".to_string()];
        bio_lines.push(format!("Actor ID: {actor_id}"));
        bio_lines.push(format!("Slug: {}", get("actor_slug")));
        if let Some(v) = &alt_names {
            bio_lines.push(format!("Alternate Names: {v}"));
        }
        if let Some(v) = &gender {
            bio_lines.push(format!("Gender: {v}"));
        }
        if let Some(v) = &profession {
            bio_lines.push(format!("Profession: {v}"));
        }
        if let Some(v) = &primary_industry {
            bio_lines.push(format!("Primary Industry: {v}"));
        }
        if let Some(v) = &all_industries {
            bio_lines.push(format!("All Industries: {v}"));
        }
        if let Some(v) = &languages {
            bio_lines.push(format!("Languages: {v}"));
        }
        if let Some(v) = &state_assoc {
            bio_lines.push(format!("State Association: {v}"));
        }
        if let Some(v) = &state_conn {
            bio_lines.push(format!("State Connection: {v}"));
        }
        if let Some(v) = &birthplace {
            bio_lines.push(format!("Birthplace: {v}"));
        }
        if let Some(v) = &imdb_id {
            bio_lines.push(format!("IMDb ID: {v}"));
        }
        if let Some(v) = &wikidata_qid {
            bio_lines.push(format!("Wikidata QID: {v}"));
        }
        if let Some(v) = &verif {
            bio_lines.push(format!("Verification Status: {v}"));
        }
        if let Some(v) = &licenses {
            bio_lines.push(format!("Image Licenses: {v}"));
        }
        if let Some(v) = &coll_ts {
            bio_lines.push(format!("Collection Timestamp: {v}"));
        }
        let bio = bio_lines.join("\n");

        let mut tag_set = HashSet::new();
        tag_set.insert("indian-actor".to_string());
        tag_set.insert(actor_id.clone());
        if let Some(v) = &gender {
            tag_set.insert(v.clone());
        }
        if let Some(v) = &primary_industry {
            tag_set.insert(v.clone());
        }
        if let Some(v) = &state_assoc {
            tag_set.insert(v.clone());
        }
        if let Some(v) = &languages {
            for l in v.split(';').map(str::trim).filter(|s| !s.is_empty()) {
                tag_set.insert(l.to_string());
            }
        }
        let mut tags: Vec<String> = tag_set.into_iter().collect();
        tags.sort();

        let social_links = build_social_links(&get);
        let social_links_json = serde_json::to_string(&social_links)
            .unwrap_or_else(|_| "[]".to_string());

        let person_id = Uuid::new_v4();
        pg.create_manual_person(
            person_id,
            user_id,
            Some(&full_name),
            Some(&bio),
            location.as_deref(),
            occupation.as_deref(),
            &tags,
            "",
        )
        .await?;

        pg.update_person_details(
            person_id,
            user_id,
            None,
            None,
            Some(&about),
            None,
            None,
            None,
            Some(&social_links_json),
        )
        .await?;

        actor_to_person.insert(actor_id, person_id);
        created_profiles += 1;
        if !wiki_url.is_empty() {
            wiki_urls.push((person_id, wiki_url));
        }

        if created_profiles % 1000 == 0 {
            tracing::info!("Step 1 progress: created {} actor profiles...", created_profiles);
        }
    }

    tracing::info!(
        "Step 1 complete: created={}, skipped_existing={}, total_mapped={}",
        created_profiles,
        skipped_profiles,
        actor_to_person.len()
    );

    // Step 2: Import all indexed local photos from image_metadata.csv
    let img_content = std::fs::read_to_string(&image_meta_path)?;
    let img_rows = parse_csv_records(&img_content);
    let ihdr: HashMap<String, usize> = img_rows
        .first()
        .map(|r| {
            r.iter()
                .enumerate()
                .map(|(i, h)| (h.trim().to_string(), i))
                .collect()
        })
        .unwrap_or_default();

    let existing_media: Vec<String> =
        sqlx::query_scalar("SELECT storage_path FROM media_files WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(pg.pool())
            .await?;
    let existing_media_set: HashSet<String> = existing_media.into_iter().collect();

    let mut photos_processed = 0usize;
    let mut photos_skipped = 0usize;
    let mut faces_indexed = 0usize;
    let mut zero_face_photos = 0usize;

    for row in img_rows.iter().skip(1) {
        let iget = |col: &str| -> String {
            ihdr.get(col)
                .and_then(|&i| row.get(i))
                .cloned()
                .unwrap_or_default()
        };

        let actor_id = iget("actor_id").trim().to_string();
        let Some(&person_id) = actor_to_person.get(&actor_id) else {
            continue;
        };

        let rel_path = iget("local_path").trim().to_string();
        if rel_path.is_empty() {
            continue;
        }
        let abs_path: PathBuf = dataset_parent.join(&rel_path);
        if !abs_path.is_file() {
            continue;
        }
        let abs_str = abs_path.to_string_lossy().to_string();
        if existing_media_set.contains(&abs_str) {
            photos_skipped += 1;
            continue;
        }

        let filename = iget("local_filename");
        let mime_type = iget("mime_type");
        let mime = if mime_type.is_empty() { "image/jpeg" } else { mime_type.as_str() };

        let ml_clone = Arc::clone(&ml);
        let path_clone = abs_path.clone();
        let detected = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
            let img = open_oriented_image(&path_clone)?;
            let mut found = ml_clone.process_image(&img)?;
            if found.is_empty() {
                let relaxed = DetectConfig {
                    conf_threshold: 0.25,
                    nms_threshold: 0.45,
                    min_face_size: 10,
                };
                found = ml_clone.process_image_with_config(&img, Some(&relaxed))?;
            }
            Ok(found)
        })
        .await
        .map_err(|e| AppError::Internal(e.into()))?;

        let faces = match detected {
            Ok(f) => f,
            Err(e) => {
                tracing::warn!("Image decode failed for {}: {}", abs_str, e);
                continue;
            }
        };

        let media = pg
            .create_completed_media(
                user_id,
                "image",
                if filename.is_empty() { "actor.jpg" } else { &filename },
                mime,
                &abs_str,
                faces.len() as i32,
            )
            .await?;

        if faces.is_empty() {
            zero_face_photos += 1;
        } else {
            for face in faces {
                let face_id = Uuid::new_v4();
                let qdrant_point_id = Uuid::new_v4();
                let crop_key = storage
                    .save_face_crop(user_id, person_id, face_id, &face.crop_jpeg)
                    .await?;

                qdrant
                    .upsert_face(qdrant_point_id, user_id, person_id, media.id, face.embedding)
                    .await?;

                pg.insert_face(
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
                    ml.model_version(),
                )
                .await?;

                faces_indexed += 1;
            }
        }

        photos_processed += 1;
        if photos_processed % 250 == 0 {
            tracing::info!(
                "Step 2 progress: {} photos processed, {} faces indexed, {} zero-face",
                photos_processed,
                faces_indexed,
                zero_face_photos
            );
        }
    }

    tracing::info!(
        "Step 2 complete: photos_processed={}, skipped={}, faces_indexed={}, zero_face={}",
        photos_processed,
        photos_skipped,
        faces_indexed,
        zero_face_photos
    );

    // Step 3: Automatic Wikipedia syncing for all 7,700 actors (resumable: skips already synced)
    if sync_wiki {
        if let Some(state) = state_for_wiki {
            let mut synced = 0usize;
            let mut skipped_wiki = 0usize;
            let mut failed_wiki = 0usize;
            let total_wiki = wiki_urls.len();

            for (person_id, url) in wiki_urls {
                if let Ok(Some(p)) = pg.get_person(person_id, user_id).await {
                    if p.tags.iter().any(|t| t == "wikipedia") {
                        skipped_wiki += 1;
                        continue;
                    }
                }
                match import_wikipedia_into_person(&state, user_id, person_id, &url, true).await {
                    Ok(_) => synced += 1,
                    Err(e) => {
                        failed_wiki += 1;
                        tracing::warn!("Wiki sync failed for {}: {}", url, e);
                    }
                }
                if (synced + failed_wiki) % 50 == 0 {
                    tracing::info!(
                        "Step 3 Wikipedia sync progress: synced={}, skipped={}, failed={} / {}",
                        synced,
                        skipped_wiki,
                        failed_wiki,
                        total_wiki
                    );
                }
            }

            tracing::info!(
                "Step 3 Wikipedia sync complete: synced={}, skipped={}, failed={}",
                synced,
                skipped_wiki,
                failed_wiki
            );
        }
    }

    Ok(())
}

