use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use serde_json::json;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use uuid::Uuid;

use crate::api::persons::SocialLink;
use crate::db::{PostgresRepo, VectorRepo};
use crate::error::{AppError, AppResult};
use crate::ml::exif::open_oriented_image;
use crate::ml::{FacePipeline, PipelineOptions};
use crate::storage::StorageService;

#[derive(Debug, Clone)]
struct CsvRow {
    name: String,
    gender: String,
    birth_year: Option<i32>,
    photo_taken_year: Option<i32>,
    age_at_photo: Option<i32>,
    image_path: String,
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::with_capacity(6);
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == ',' {
            fields.push(cur.trim().to_string());
            cur.clear();
        } else {
            cur.push(c);
        }
    }
    fields.push(cur.trim().to_string());
    fields
}

fn read_clean_csv(path: &Path) -> AppResult<Vec<CsvRow>> {
    let file = File::open(path).map_err(|e| {
        AppError::BadRequest(format!("Failed to open CSV {}: {}", path.display(), e))
    })?;
    let reader = BufReader::new(file);
    let mut rows = Vec::new();
    let mut lines = reader.lines();

    let header_line = match lines.next() {
        Some(Ok(h)) => h,
        _ => return Ok(rows),
    };
    let headers: Vec<String> = parse_csv_line(&header_line)
        .into_iter()
        .map(|h| h.to_lowercase())
        .collect();
    let idx = |col: &str| headers.iter().position(|h| h == col);

    let i_name = idx("name").unwrap_or(0);
    let i_gender = idx("gender").unwrap_or(1);
    let i_birth = idx("birth_year").unwrap_or(2);
    let i_photo = idx("photo_taken_year").unwrap_or(3);
    let i_age = idx("age_at_photo").unwrap_or(4);
    let i_path = idx("image_path").unwrap_or(5);

    for line_res in lines {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => continue,
        };
        if line.trim().is_empty() {
            continue;
        }
        let cols = parse_csv_line(&line);
        let get = |i: usize| cols.get(i).map(|s| s.trim()).unwrap_or("");
        let name = get(i_name).to_string();
        let image_path = get(i_path).to_string();
        if name.is_empty() || image_path.is_empty() {
            continue;
        }
        rows.push(CsvRow {
            name,
            gender: get(i_gender).to_string(),
            birth_year: get(i_birth).parse::<i32>().ok(),
            photo_taken_year: get(i_photo).parse::<i32>().ok(),
            age_at_photo: get(i_age).parse::<i32>().ok(),
            image_path,
        });
    }

    Ok(rows)
}

fn extract_imdb_nm_url(image_path: &str) -> Option<SocialLink> {
    let fname = Path::new(image_path).file_name()?.to_str()?;
    let prefix = fname.split('_').next()?;
    if prefix.starts_with("nm") && prefix.len() >= 7 && prefix[2..].chars().all(|c| c.is_ascii_digit()) {
        Some(SocialLink {
            platform: "IMDb".to_string(),
            url: format!("https://www.imdb.com/name/{prefix}/"),
            handle: Some(prefix.to_string()),
        })
    } else {
        None
    }
}

pub async fn run_imdb_wiki_import(
    pg: PostgresRepo,
    qdrant: VectorRepo,
    storage: StorageService,
    ml: Arc<FacePipeline>,
    dataset_dir: &Path,
    external_user_id: &str,
    only: Option<&str>,
    fast_mode: bool,
    concurrency: usize,
) -> AppResult<()> {
    let user_id = pg.ensure_user(external_user_id).await?.id;
    tracing::info!(
        "Starting IMDB-WIKI import from {:?} for user '{}' ({}) | fast_mode={} | concurrency={}",
        dataset_dir,
        external_user_id,
        user_id,
        fast_mode,
        concurrency
    );

    // 1. Load existing persons (LOWER(TRIM(name)) -> id) for deduplication/resume
    let existing_persons: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, name FROM persons WHERE user_id = $1 AND name IS NOT NULL AND linked_to_person_id IS NULL",
    )
    .bind(user_id)
    .fetch_all(pg.pool())
    .await?;

    let mut person_map: HashMap<String, Uuid> = HashMap::with_capacity(existing_persons.len() + 80_000);
    for (pid, pname) in existing_persons {
        person_map.insert(pname.trim().to_lowercase(), pid);
    }
    tracing::info!("Loaded {} existing person profiles for deduplication", person_map.len());

    // 2. Load already-imported media storage_path set for instant resume
    let existing_media: Vec<(String,)> = sqlx::query_as(
        "SELECT storage_path FROM media_files WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(pg.pool())
    .await?;
    let already_imported: HashSet<String> = existing_media.into_iter().map(|(p,)| p).collect();
    tracing::info!("Loaded {} already-imported media paths (will skip on resume)", already_imported.len());

    let mut sources: Vec<(&str, PathBuf, PathBuf)> = Vec::new();
    if only.is_none() || only == Some("wiki") {
        sources.push((
            "WIKI",
            dataset_dir.join("wiki_clean.csv"),
            dataset_dir.join("extracted_wiki"),
        ));
    }
    if only.is_none() || only == Some("imdb") {
        sources.push((
            "IMDB",
            dataset_dir.join("imdb_clean.csv"),
            dataset_dir.join("extracted_imdb"),
        ));
    }

    let mut touched_persons: HashSet<Uuid> = HashSet::new();
    let sem = Arc::new(Semaphore::new(concurrency.max(1)));

    for (label, csv_path, img_root) in sources {
        if !csv_path.is_file() {
            tracing::warn!("[{}] CSV not found at {:?}, skipping", label, csv_path);
            continue;
        }
        let rows = read_clean_csv(&csv_path)?;
        tracing::info!("[{}] Loaded {} rows from {:?}", label, rows.len(), csv_path);

        // Step A: Upsert unique person profiles for this CSV
        let mut created_persons = 0usize;
        let mut row_jobs: Vec<(Uuid, CsvRow, PathBuf)> = Vec::with_capacity(rows.len());

        for r in rows {
            let abs_path = img_root.join(&r.image_path);
            let abs_str = abs_path.to_string_lossy().to_string();
            if already_imported.contains(&abs_str) {
                continue;
            }
            if !abs_path.is_file() {
                continue;
            }

            let key = r.name.trim().to_lowercase();
            let person_id = if let Some(&pid) = person_map.get(&key) {
                pid
            } else {
                let new_id = Uuid::new_v4();
                let mut social_links = Vec::new();
                if let Some(imdb_link) = extract_imdb_nm_url(&r.image_path) {
                    social_links.push(imdb_link);
                }
                let social_json = serde_json::to_string(&social_links).unwrap_or_else(|_| "[]".to_string());
                let birth_str = r
                    .birth_year
                    .map_or_else(|| "Unknown".to_string(), |y| y.to_string());
                let bio = format!("Gender: {} | Birth Year: {}", r.gender, birth_str);
                let custom_fields = json!({
                    "gender": r.gender,
                    "birth_year": r.birth_year,
                    "age_at_photo": r.age_at_photo,
                    "photo_taken_year": r.photo_taken_year,
                    "source": format!("IMDB-WIKI ({})", label),
                });

                sqlx::query(
                    r#"
                    INSERT INTO persons (id, user_id, name, bio, social_links, custom_fields, primary_face_path, face_count)
                    VALUES ($1, $2, $3, $4, $5, $6, '', 0)
                    "#,
                )
                .bind(new_id)
                .bind(user_id)
                .bind(&r.name)
                .bind(&bio)
                .bind(&social_json)
                .bind(&custom_fields)
                .execute(pg.pool())
                .await?;

                person_map.insert(key, new_id);
                created_persons += 1;
                new_id
            };

            row_jobs.push((person_id, r, abs_path));
        }

        let total_pending = row_jobs.len();
        tracing::info!(
            "[{}] Created {} new profiles; {} pending images to vectorize",
            label,
            created_persons,
            total_pending
        );

        // Step B: Parallel ONNX inference + PG/Qdrant persistence in chunks of 200
        let t_start = Instant::now();
        let mut processed = 0usize;
        let mut indexed_faces = 0usize;
        let mut zero_faces = 0usize;

        for chunk in row_jobs.chunks(200) {
            let mut join_set = JoinSet::new();

            for (person_id, row, abs_path) in chunk.iter().cloned() {
                let permit = Arc::clone(&sem).acquire_owned().await.map_err(|e| {
                    AppError::Internal(anyhow::anyhow!("Semaphore closed: {e}"))
                })?;
                let ml_ref = Arc::clone(&ml);

                join_set.spawn(async move {
                    let _permit = permit;
                    let abs_clone = abs_path.clone();
                    let res = tokio::task::spawn_blocking(move || {
                        let img = open_oriented_image(&abs_clone)
                            .map_err(|e| format!("Decode error: {e}"))?;
                        ml_ref
                            .process_image_full(
                                &img,
                                None,
                                PipelineOptions {
                                    crowd_mode: false,
                                    is_live_mode: fast_mode,
                                },
                            )
                            .map_err(|e| format!("ML error: {e}"))
                    })
                    .await;

                    (person_id, row, abs_path, res)
                });
            }

            while let Some(joined) = join_set.join_next().await {
                processed += 1;
                let (person_id, row, abs_path, ml_res) = match joined {
                    Ok(v) => v,
                    Err(_) => continue,
                };

                let faces = match ml_res {
                    Ok(Ok(f)) => f,
                    _ => continue,
                };

                let abs_str = abs_path.to_string_lossy().to_string();
                let filename = Path::new(&row.image_path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("face.jpg");

                // Keep only the highest-confidence/largest face in a cropped portrait
                let best_face = faces.into_iter().max_by(|a, b| {
                    let area_a = (a.bbox[2] - a.bbox[0]).max(0.0) * (a.bbox[3] - a.bbox[1]).max(0.0);
                    let area_b = (b.bbox[2] - b.bbox[0]).max(0.0) * (b.bbox[3] - b.bbox[1]).max(0.0);
                    area_a
                        .partial_cmp(&area_b)
                        .unwrap_or(std::cmp::Ordering::Equal)
                });

                let face_count = if best_face.is_some() { 1 } else { 0 };
                let media = match pg
                    .create_completed_media(
                        user_id,
                        "image",
                        filename,
                        "image/jpeg",
                        &abs_str,
                        face_count,
                    )
                    .await
                {
                    Ok(m) => m,
                    Err(e) => {
                        tracing::warn!("DB media insert failed for {}: {}", abs_str, e);
                        continue;
                    }
                };

                if let Some(face) = best_face {
                    let face_id = Uuid::new_v4();
                    let qdrant_point_id = Uuid::new_v4();
                    let crop_key = match storage
                        .save_face_crop(user_id, person_id, face_id, &face.crop_jpeg)
                        .await
                    {
                        Ok(k) => k,
                        Err(_) => continue,
                    };

                    // PG-first write + Qdrant upsert with compensating delete on failure
                    let inserted = pg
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
                            ml.model_version(),
                        )
                        .await;

                    match inserted {
                        Ok(saved_face) => {
                            if let Err(qe) = qdrant
                                .upsert_face(
                                    qdrant_point_id,
                                    user_id,
                                    person_id,
                                    media.id,
                                    face.embedding,
                                )
                                .await
                            {
                                tracing::warn!("Qdrant upsert failed, rolling back face {}: {}", saved_face.id, qe);
                                let _ = sqlx::query("DELETE FROM faces WHERE id = $1")
                                    .bind(saved_face.id)
                                    .execute(pg.pool())
                                    .await;
                            } else {
                                indexed_faces += 1;
                                touched_persons.insert(person_id);
                            }
                        }
                        Err(e) => {
                            tracing::warn!("PG insert_face failed: {}", e);
                        }
                    }
                } else {
                    zero_faces += 1;
                }
            }

            if processed % 1000 == 0 || processed == total_pending {
                let elapsed = t_start.elapsed().as_secs_f64().max(0.001);
                let rate = processed as f64 / elapsed;
                let eta_secs = ((total_pending.saturating_sub(processed)) as f64 / rate) as u64;
                tracing::info!(
                    "[{}] {}/{} ({:.1}%) | {:.1} img/s | faces={} | zero={} | ETA {}m {}s",
                    label,
                    processed,
                    total_pending,
                    (processed as f64 / total_pending.max(1) as f64) * 100.0,
                    rate,
                    indexed_faces,
                    zero_faces,
                    eta_secs / 60,
                    eta_secs % 60
                );
            }
        }
    }

    tracing::info!(
        "Recomputing Qdrant centroids for {} updated person profiles...",
        touched_persons.len()
    );
    for pid in touched_persons {
        if let Ok(points) = sqlx::query_as::<_, (Uuid, f32)>(
            "SELECT qdrant_point_id, quality_score FROM faces WHERE user_id = $1 AND person_id = $2",
        )
        .bind(user_id)
        .bind(pid)
        .fetch_all(pg.pool())
        .await
        {
            let _ = qdrant.upsert_person_centroid(user_id, pid, &points).await;
        }
    }

    tracing::info!("IMDB-WIKI import complete!");
    Ok(())
}
