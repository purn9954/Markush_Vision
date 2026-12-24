use std::collections::{HashMap, HashSet};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::FromRow;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{broadcast, Mutex, RwLock};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::api::admin::RuntimeSettings;
use crate::db::{PostgresRepo, VectorRepo};
use crate::ml::{FacePipeline, PipelineOptions};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type")]
pub enum AppEvent {
    #[serde(rename = "CCTV_ALERT")]
    CctvAlert {
        camera_id: Uuid,
        camera_name: String,
        person_id: Uuid,
        matched_person: String,
        similarity: f32,
        snapshot_url: String,
        snapshot_jpeg_b64: String,
        timestamp: DateTime<Utc>,
    },
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct CameraRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub rtsp_url: String,
    pub name: String,
    pub hls_url: Option<String>,
    pub watchlist_id: Option<Uuid>,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct WatchlistRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub name: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone)]
pub struct CctvManager {
    pg: PostgresRepo,
    qdrant: VectorRepo,
    ml: Arc<FacePipeline>,
    settings: Arc<RwLock<RuntimeSettings>>,
    event_tx: broadcast::Sender<AppEvent>,
    tasks: Arc<Mutex<HashMap<Uuid, JoinHandle<()>>>>,
    snapshots: Arc<RwLock<HashMap<Uuid, Vec<u8>>>>,
}

impl CctvManager {
    pub fn new(
        pg: PostgresRepo,
        qdrant: VectorRepo,
        ml: Arc<FacePipeline>,
        settings: Arc<RwLock<RuntimeSettings>>,
    ) -> Self {
        let (event_tx, _) = broadcast::channel(1024);
        Self {
            pg,
            qdrant,
            ml,
            settings,
            event_tx,
            tasks: Arc::new(Mutex::new(HashMap::new())),
            snapshots: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AppEvent> {
        self.event_tx.subscribe()
    }

    pub async fn get_snapshot(&self, camera_id: Uuid) -> Option<Vec<u8>> {
        self.snapshots.read().await.get(&camera_id).cloned()
    }

    /// Synchronize running RTSP tasks with `cameras WHERE is_active = TRUE`.
    pub async fn sync_active_cameras(&self) {
        let active_cams: Vec<CameraRecord> = match sqlx::query_as(
            "SELECT id, user_id, rtsp_url, name, hls_url, watchlist_id, is_active, created_at, updated_at FROM cameras WHERE is_active = TRUE",
        )
        .fetch_all(self.pg.pool())
        .await
        {
            Ok(rows) => rows,
            Err(e) => {
                tracing::warn!("Failed to query active cameras: {}", e);
                return;
            }
        };

        let active_ids: HashSet<Uuid> = active_cams.iter().map(|c| c.id).collect();
        let mut tasks = self.tasks.lock().await;

        // Stop cameras that are no longer active
        let to_stop: Vec<Uuid> = tasks
            .keys()
            .copied()
            .filter(|id| !active_ids.contains(id))
            .collect();
        for id in to_stop {
            if let Some(handle) = tasks.remove(&id) {
                handle.abort();
                self.snapshots.write().await.remove(&id);
                tracing::info!(camera_id = %id, "Stopped inactive RTSP camera worker");
            }
        }

        let max_cameras: usize = std::env::var("MAX_ACTIVE_CAMERAS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(4);

        // Start newly active cameras (capped at max_cameras to prevent CPU saturation)
        for cam in active_cams {
            if tasks.contains_key(&cam.id) {
                continue;
            }
            if tasks.len() >= max_cameras {
                tracing::warn!(
                    camera_id = %cam.id,
                    max_cameras,
                    "Skipping RTSP camera start: MAX_ACTIVE_CAMERAS limit reached"
                );
                continue;
            }
            let mgr = self.clone();
            let cam_id = cam.id;
            let handle = tokio::spawn(async move {
                mgr.run_camera_loop(cam).await;
            });
            tasks.insert(cam_id, handle);
            tracing::info!(camera_id = %cam_id, "Started RTSP camera worker");
        }
    }

    pub async fn stop_camera(&self, camera_id: Uuid) {
        let mut tasks = self.tasks.lock().await;
        if let Some(handle) = tasks.remove(&camera_id) {
            handle.abort();
        }
        self.snapshots.write().await.remove(&camera_id);
    }

    async fn run_camera_loop(self, cam: CameraRecord) {
        let mut backoff_secs = 2u64;
        loop {
            let still_active: bool = sqlx::query_scalar(
                "SELECT is_active FROM cameras WHERE id = $1",
            )
            .bind(cam.id)
            .fetch_optional(self.pg.pool())
            .await
            .ok()
            .flatten()
            .unwrap_or(false);

            if !still_active {
                break;
            }

            match self.stream_rtsp_once(&cam).await {
                Ok(()) => {
                    backoff_secs = 2;
                }
                Err(err) => {
                    tracing::warn!(
                        camera_id = %cam.id,
                        camera_name = %cam.name,
                        "RTSP stream ended/errored: {}; retrying in {}s",
                        err,
                        backoff_secs
                    );
                }
            }

            tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
            backoff_secs = (backoff_secs * 2).min(15);
        }
    }

    async fn stream_rtsp_once(&self, cam: &CameraRecord) -> Result<(), String> {
        let mut child = Command::new("ffmpeg")
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-rtsp_transport",
                "tcp",
                "-i",
                &cam.rtsp_url,
                "-vf",
                "fps=2",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "-q:v",
                "5",
                "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("Failed to spawn ffmpeg for RTSP: {e}"))?;

        let mut stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Missing ffmpeg stdout".to_string())?;

        let mut buf: Vec<u8> = Vec::with_capacity(256 * 1024);
        let mut chunk = [0u8; 16 * 1024];
        let mut last_processed = Instant::now() - Duration::from_millis(500);
        let mut last_alert_per_person: HashMap<Uuid, Instant> = HashMap::new();
        let mut cached_watchlist: Option<(Instant, HashSet<Uuid>)> = None;
        let mut frames_processed: u64 = 0;

        loop {
            let n = tokio::time::timeout(Duration::from_secs(10), stdout.read(&mut chunk))
                .await
                .map_err(|_| "RTSP read timeout (10s)".to_string())?
                .map_err(|e| format!("RTSP stdout read error: {e}"))?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);

            // Extract complete JPEG frames (SOI 0xFF 0xD8 .. EOI 0xFF 0xD9) from memory
            while let Some((start, end)) = find_jpeg_bounds(&buf) {
                let jpeg_bytes = buf[start..=end].to_vec();
                buf.drain(..=end);

                // Keep latest snapshot in RAM regardless of cadence
                self.snapshots.write().await.insert(cam.id, jpeg_bytes.clone());

                if last_processed.elapsed() < Duration::from_millis(500) {
                    continue;
                }
                last_processed = Instant::now();
                frames_processed += 1;

                // Periodically re-check is_active so toggling a camera off stops FFmpeg promptly
                if frames_processed % 30 == 0 {
                    let still_active: bool = sqlx::query_scalar(
                        "SELECT is_active FROM cameras WHERE id = $1",
                    )
                    .bind(cam.id)
                    .fetch_optional(self.pg.pool())
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or(false);
                    if !still_active {
                        let _ = child.kill().await;
                        return Ok(());
                    }
                }

                // Prune stale cooldown entries every ~30s
                if frames_processed % 60 == 0 {
                    last_alert_per_person.retain(|_, t| t.elapsed() < Duration::from_secs(300));
                }

                // Load watchlist filter with 30s TTL cache
                let watchlist_ids: HashSet<Uuid> = match &cached_watchlist {
                    Some((ts, set)) if ts.elapsed() < Duration::from_secs(30) => set.clone(),
                    _ => {
                        let fresh: HashSet<Uuid> = if let Some(wl_id) = cam.watchlist_id {
                            sqlx::query_scalar(
                                "SELECT person_id FROM watchlist_members WHERE watchlist_id = $1",
                            )
                            .bind(wl_id)
                            .fetch_all(self.pg.pool())
                            .await
                            .unwrap_or_default()
                            .into_iter()
                            .collect()
                        } else {
                            sqlx::query_scalar(
                                r#"
                                SELECT DISTINCT wm.person_id
                                FROM watchlist_members wm
                                JOIN watchlists w ON w.id = wm.watchlist_id
                                WHERE w.user_id = $1
                                "#,
                            )
                            .bind(cam.user_id)
                            .fetch_all(self.pg.pool())
                            .await
                            .unwrap_or_default()
                            .into_iter()
                            .collect()
                        };
                        cached_watchlist = Some((Instant::now(), fresh.clone()));
                        fresh
                    }
                };

                // Require at least one watchlist member before running face matching & alerts
                if watchlist_ids.is_empty() {
                    continue;
                }

                // Offload decoding + SCRFD + AdaFace to blocking thread pool (is_live_mode=true)
                let frame_for_alert = jpeg_bytes.clone();
                let ml = Arc::clone(&self.ml);
                let extracted = tokio::task::spawn_blocking(move || {
                    let img = image::load_from_memory(&jpeg_bytes)
                        .map_err(|e| format!("JPEG decode error: {e}"))?;
                    ml.process_image_full(
                        &img,
                        None,
                        PipelineOptions {
                            crowd_mode: false,
                            is_live_mode: true,
                        },
                    )
                    .map_err(|e| format!("ML pipeline error: {e}"))
                })
                .await
                .map_err(|e| format!("Join error: {e}"))?;

                let faces = match extracted {
                    Ok(f) => f,
                    Err(_) => continue,
                };
                if faces.is_empty() {
                    continue;
                }

                let cctv_threshold = self.settings.read().await.cctv_match_threshold;

                for face in faces {
                    let matches = self
                        .qdrant
                        .search_user_faces(cam.user_id, face.embedding, 10, cctv_threshold)
                        .await
                        .unwrap_or_default();

                    for m in matches {
                        if m.similarity < cctv_threshold {
                            continue;
                        }
                        if !watchlist_ids.contains(&m.person_id) {
                            continue;
                        }
                        // Cooldown 5s per person per camera so alert feed isn't flooded
                        if let Some(prev) = last_alert_per_person.get(&m.person_id) {
                            if prev.elapsed() < Duration::from_secs(5) {
                                continue;
                            }
                        }
                        last_alert_per_person.insert(m.person_id, Instant::now());

                        let person_name: String = sqlx::query_scalar(
                            "SELECT COALESCE(name, 'Unnamed Subject') FROM persons WHERE id = $1",
                        )
                        .bind(m.person_id)
                        .fetch_optional(self.pg.pool())
                        .await
                        .ok()
                        .flatten()
                        .unwrap_or_else(|| "Unnamed Subject".to_string());

                        let snap_url = format!("/api/v1/cameras/{}/snapshot", cam.id);
                        let _ = sqlx::query(
                            r#"
                            INSERT INTO cctv_sightings (user_id, camera_id, camera_name, person_id, similarity, snapshot_url)
                            VALUES ($1, $2, $3, $4, $5, $6)
                            "#,
                        )
                        .bind(cam.user_id)
                        .bind(cam.id)
                        .bind(&cam.name)
                        .bind(m.person_id)
                        .bind(m.similarity)
                        .bind(&snap_url)
                        .execute(self.pg.pool())
                        .await;

                        let snap_b64 = base64::engine::general_purpose::STANDARD.encode(&frame_for_alert);
                        let _ = self.event_tx.send(AppEvent::CctvAlert {
                            camera_id: cam.id,
                            camera_name: cam.name.clone(),
                            person_id: m.person_id,
                            matched_person: person_name,
                            similarity: m.similarity,
                            snapshot_url: snap_url,
                            snapshot_jpeg_b64: snap_b64,
                            timestamp: Utc::now(),
                        });
                        break;
                    }
                }
            }

            if buf.len() > 8 * 1024 * 1024 {
                buf.clear();
            }
        }

        if let Ok(status) = child.wait().await {
            if !status.success() {
                return Err(format!("FFmpeg exited with status {:?}", status.code()));
            }
        }
        Ok(())
    }
}

fn find_jpeg_bounds(buf: &[u8]) -> Option<(usize, usize)> {
    let start = buf.windows(2).position(|w| w == [0xFF, 0xD8])?;
    let rel_end = buf[start + 2..].windows(2).position(|w| w == [0xFF, 0xD9])?;
    Some((start, start + 2 + rel_end + 1))
}
