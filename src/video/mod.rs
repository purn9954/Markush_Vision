use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{mpsc, Notify};

use crate::error::{AppError, AppResult};
use crate::ml::detector::DetectConfig;
use crate::ml::embedder::cosine_similarity;
use crate::ml::exif::load_oriented_image;
use crate::ml::{ExtractedFace, FacePipeline, PipelineOptions};

/// A single timestamped face observation within a video track.
#[derive(Debug, Clone, Serialize)]
pub struct TrackObservation {
    pub timestamp_ms: i64,
    pub bbox: [f32; 4],
    pub det_confidence: f32,
}

/// Tracks the sharpest/highest-quality appearance of each person across a video,
/// storing only the single winning sharpest JPEG frame in memory (zero TempDir disk I/O).
pub struct VideoFaceTrack {
    pub best_face: ExtractedFace,
    pub best_timestamp_ms: i64,
    pub best_frame_jpeg: Vec<u8>,
    pub observations: Vec<TrackObservation>,
    /// Top-3 sharpest (quality_score, embedding) pairs in this track for multi-frame averaging.
    pub top_embeddings: Vec<(f32, Vec<f32>)>,
}

impl VideoFaceTrack {
    /// Returns the L2-normalized, quality-weighted mean of up to the top 3 sharpest
    /// frame embeddings in this track for more stable video-to-photo recognition.
    pub fn track_mean_embedding(&self) -> Vec<f32> {
        if self.top_embeddings.len() <= 1 {
            return self.best_face.embedding.clone();
        }
        let dim = self.best_face.embedding.len();
        if dim == 0 {
            return self.best_face.embedding.clone();
        }
        let mut acc = vec![0.0f32; dim];
        for (qual, emb) in &self.top_embeddings {
            if emb.len() == dim {
                let w = qual.clamp(0.1, 2.0);
                for (i, v) in emb.iter().enumerate() {
                    acc[i] += v * w;
                }
            }
        }
        let norm: f32 = acc.iter().map(|x| x * x).sum::<f32>().sqrt();
        if norm <= 1e-8 {
            return self.best_face.embedding.clone();
        }
        for x in &mut acc {
            *x /= norm;
        }
        acc
    }
}

pub struct InMemoryVideoFrame {
    pub timestamp_ms: i64,
    pub jpeg_bytes: Vec<u8>,
}

pub struct VideoStreamResult {
    pub frames_analyzed: usize,
    pub frame_dims: Option<(u32, u32)>,
    pub tracks: Vec<VideoFaceTrack>,
}

fn bbox_iou(a: &[f32; 4], b: &[f32; 4]) -> f32 {
    let x1 = a[0].max(b[0]);
    let y1 = a[1].max(b[1]);
    let x2 = a[2].min(b[2]);
    let y2 = a[3].min(b[3]);
    let inter = (x2 - x1).max(0.0) * (y2 - y1).max(0.0);
    let area_a = (a[2] - a[0]).max(0.0) * (a[3] - a[1]).max(0.0);
    let area_b = (b[2] - b[0]).max(0.0) * (b[3] - b[1]).max(0.0);
    let union = area_a + area_b - inter;
    if union <= 1e-6 { 0.0 } else { inter / union }
}

/// Inserts a face into `tracks`, or replaces an existing track's face if the new frame
/// has a higher `quality_score` (keeping only the sharpest frame JPEG in RAM).
pub fn upsert_best_video_track(
    tracks: &mut Vec<VideoFaceTrack>,
    candidate: ExtractedFace,
    timestamp_ms: i64,
    frame_jpeg: &[u8],
    dedup_threshold: f32,
) {
    let obs = TrackObservation {
        timestamp_ms,
        bbox: candidate.bbox,
        det_confidence: candidate.confidence,
    };

    for track in tracks.iter_mut() {
        let sim = cosine_similarity(&candidate.embedding, &track.best_face.embedding);
        let spatial_match = track
            .observations
            .last()
            .map(|last| {
                (timestamp_ms - last.timestamp_ms).abs() <= 1200
                    && bbox_iou(&candidate.bbox, &last.bbox) >= 0.45
                    && sim >= dedup_threshold * 0.65
            })
            .unwrap_or(false);
        let body_reid_match = match (
            &candidate.body_embedding,
            &track.best_face.body_embedding,
            track.observations.last(),
        ) {
            (Some(cb), Some(tb), Some(last)) => {
                (timestamp_ms - last.timestamp_ms).abs() <= 2000
                    && cosine_similarity(cb, tb) >= 0.72
                    && sim >= dedup_threshold * 0.5
            }
            _ => false,
        };
        if sim >= dedup_threshold || spatial_match || body_reid_match {
            if track.observations.len() < 500 {
                track.observations.push(obs);
            }
            let min_top_q = track.top_embeddings.last().map(|x| x.0).unwrap_or(0.0);
            if track.top_embeddings.len() < 3 || candidate.quality_score > min_top_q {
                track
                    .top_embeddings
                    .push((candidate.quality_score, candidate.embedding.clone()));
                track.top_embeddings.sort_by(|a, b| {
                    b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal)
                });
                track.top_embeddings.truncate(3);
            }

            if candidate.quality_score > track.best_face.quality_score {
                track.best_face = candidate;
                track.best_timestamp_ms = timestamp_ms;
                track.best_frame_jpeg = frame_jpeg.to_vec();
            }
            return;
        }
    }

    let init_emb = (candidate.quality_score, candidate.embedding.clone());
    tracks.push(VideoFaceTrack {
        best_face: candidate,
        best_timestamp_ms: timestamp_ms,
        best_frame_jpeg: frame_jpeg.to_vec(),
        observations: vec![obs],
        top_embeddings: vec![init_emb],
    });
}

/// Bounded drop-oldest 3-slot queue for live/real-time stream consumers where latency matters
/// more than inspecting every frame.
struct DropOldestQueue {
    buf: Mutex<VecDeque<InMemoryVideoFrame>>,
    closed: Mutex<bool>,
    notify: Notify,
    cap: usize,
}

impl DropOldestQueue {
    fn new(cap: usize) -> Self {
        Self {
            buf: Mutex::new(VecDeque::with_capacity(cap)),
            closed: Mutex::new(false),
            notify: Notify::new(),
            cap,
        }
    }

    fn push_drop_oldest(&self, item: InMemoryVideoFrame) {
        if let Ok(mut q) = self.buf.lock() {
            if q.len() >= self.cap {
                q.pop_front();
            }
            q.push_back(item);
        }
        self.notify.notify_one();
    }

    fn close(&self) {
        if let Ok(mut c) = self.closed.lock() {
            *c = true;
        }
        self.notify.notify_waiters();
    }

    async fn pop(&self) -> Option<InMemoryVideoFrame> {
        loop {
            if let Ok(mut q) = self.buf.lock() {
                if let Some(item) = q.pop_front() {
                    return Some(item);
                }
            }
            let is_closed = self.closed.lock().map(|c| *c).unwrap_or(true);
            if is_closed {
                return None;
            }
            self.notify.notified().await;
        }
    }
}

/// Parses MJPEG frames from an FFmpeg `image2pipe` stdout stream and invokes `on_frame` for each
/// complete JPEG (`0xFF 0xD8` .. `0xFF 0xD9`) without touching disk.
async fn pump_ffmpeg_mjpeg<F>(
    video_path: &Path,
    sample_fps: f32,
    mut on_frame: F,
) -> AppResult<()>
where
    F: FnMut(InMemoryVideoFrame) -> std::pin::Pin<Box<dyn std::future::Future<Output = bool> + Send>>,
{
    let vf_arg = format!("fps={sample_fps}");
    let mut child = Command::new("ffmpeg")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(video_path)
        .arg("-vf")
        .arg(&vf_arg)
        .arg("-f")
        .arg("image2pipe")
        .arg("-vcodec")
        .arg("mjpeg")
        .arg("-q:v")
        .arg("2")
        .arg("pipe:1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| AppError::Video(format!("Failed to invoke ffmpeg: {e}")))?;

    if let Some(mut stderr) = child.stderr.take() {
        tokio::spawn(async move {
            let mut sbuf = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut sbuf).await {
                if n == 0 {
                    break;
                }
                tracing::debug!("ffmpeg stderr: {}", String::from_utf8_lossy(&sbuf[..n]));
            }
        });
    }

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::Video("Failed to capture ffmpeg stdout".to_string()))?;

    let ms_per_frame = (1000.0 / sample_fps.max(0.1)) as i64;
    let mut frame_idx: i64 = 0;
    let mut buf: Vec<u8> = Vec::with_capacity(256 * 1024);
    let mut chunk = [0u8; 64 * 1024];
    let mut receiver_alive = true;

    loop {
        let n = tokio::time::timeout(std::time::Duration::from_secs(300), stdout.read(&mut chunk))
            .await
            .map_err(|_| {
                let _ = child.start_kill();
                AppError::Video("FFmpeg stdout read timeout (300s)".to_string())
            })?
            .map_err(|e| AppError::Video(format!("FFmpeg stdout read error: {e}")))?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);

        // Extract all complete JPEG frames currently in `buf`
        loop {
            let Some(soi) = buf.windows(2).position(|w| w == [0xFF, 0xD8]) else {
                // Keep at most 1 trailing byte in case 0xFF split across chunks
                if buf.len() > 1 {
                    let last = buf[buf.len() - 1];
                    buf.clear();
                    buf.push(last);
                }
                break;
            };
            if soi > 0 {
                buf.drain(..soi);
            }
            let Some(rel_eoi) = buf[2..].windows(2).position(|w| w == [0xFF, 0xD9]) else {
                break;
            };
            let end_idx = 2 + rel_eoi + 2;
            let jpeg_bytes: Vec<u8> = buf.drain(..end_idx).collect();
            let frame = InMemoryVideoFrame {
                timestamp_ms: frame_idx * ms_per_frame,
                jpeg_bytes,
            };
            frame_idx += 1;
            if !on_frame(frame).await {
                receiver_alive = false;
                break;
            }
        }

        if !receiver_alive {
            break;
        }
    }

    let status = tokio::time::timeout(std::time::Duration::from_secs(300), child.wait())
        .await
        .map_err(|_| {
            let _ = child.start_kill();
            AppError::Video("FFmpeg wait timeout (300s)".to_string())
        })?
        .map_err(|e| AppError::Video(format!("FFmpeg wait error: {e}")))?;

    if !status.success() && receiver_alive {
        return Err(AppError::Video(format!(
            "ffmpeg exited with status {}",
            status
        )));
    }

    Ok(())
}

/// Streams video frames in memory via FFmpeg stdout pipe through a bounded Producer-Consumer
/// pipeline (`channel(3)`), overlapping video decode with ML inference with zero TempDir disk I/O.
///
/// - When `drop_oldest_on_lag` is `false` (default for uploaded forensic videos): uses bounded
///   `mpsc::channel(3)` backpressure so every frame is analyzed without drops.
/// - When `drop_oldest_on_lag` is `true` (for live streams): drops the oldest queued frame if
///   the 3-slot buffer is full so inference always runs on the freshest frame.
pub async fn process_video_streaming(
    video_path: &Path,
    sample_fps: f32,
    ml: Arc<FacePipeline>,
    detect_cfg: DetectConfig,
    dedup_threshold: f32,
    pipeline_opts: PipelineOptions,
    drop_oldest_on_lag: bool,
) -> AppResult<VideoStreamResult> {
    let video_path_owned = video_path.to_path_buf();

    if drop_oldest_on_lag {
        let queue = Arc::new(DropOldestQueue::new(3));
        let q_prod = Arc::clone(&queue);

        let producer = tokio::spawn(async move {
            let res = pump_ffmpeg_mjpeg(&video_path_owned, sample_fps, |frame| {
                let q = Arc::clone(&q_prod);
                Box::pin(async move {
                    q.push_drop_oldest(frame);
                    true
                })
            })
            .await;
            q_prod.close();
            res
        });

        let mut tracks: Vec<VideoFaceTrack> = Vec::new();
        let mut frames_analyzed = 0usize;
        let mut frame_dims: Option<(u32, u32)> = None;

        while let Some(frame) = queue.pop().await {
            frames_analyzed += 1;
            let ml_clone = Arc::clone(&ml);
            let cfg_clone = detect_cfg.clone();
            let raw = frame.jpeg_bytes;
            let raw_for_track = raw.clone();

            let (w, h, faces) = tokio::task::spawn_blocking(
                move || -> AppResult<(u32, u32, Vec<ExtractedFace>)> {
                    let img = load_oriented_image(&raw)?;
                    let (w, h) = (img.width(), img.height());
                    let found = ml_clone.process_image_full(&img, Some(&cfg_clone), pipeline_opts)?;
                    Ok((w, h, found))
                },
            )
            .await
            .map_err(|e| AppError::Internal(e.into()))??;

            if frame_dims.is_none() {
                frame_dims = Some((w, h));
            }
            for f in faces {
                upsert_best_video_track(
                    &mut tracks,
                    f,
                    frame.timestamp_ms,
                    &raw_for_track,
                    dedup_threshold,
                );
            }
        }

        producer
            .await
            .map_err(|e| AppError::Internal(e.into()))??;

        return Ok(VideoStreamResult {
            frames_analyzed,
            frame_dims,
            tracks,
        });
    }

    let (tx, mut rx) = mpsc::channel::<InMemoryVideoFrame>(3);
    let producer = tokio::spawn(async move {
        pump_ffmpeg_mjpeg(&video_path_owned, sample_fps, |frame| {
            let tx_c = tx.clone();
            Box::pin(async move { tx_c.send(frame).await.is_ok() })
        })
        .await
    });

    let mut tracks: Vec<VideoFaceTrack> = Vec::new();
    let mut frames_analyzed = 0usize;
    let mut frame_dims: Option<(u32, u32)> = None;

    while let Some(frame) = rx.recv().await {
        frames_analyzed += 1;
        let ml_clone = Arc::clone(&ml);
        let cfg_clone = detect_cfg.clone();
        let raw = frame.jpeg_bytes;
        let raw_for_track = raw.clone();

        let (w, h, faces) =
            tokio::task::spawn_blocking(move || -> AppResult<(u32, u32, Vec<ExtractedFace>)> {
                let img = load_oriented_image(&raw)?;
                let (w, h) = (img.width(), img.height());
                let found = ml_clone.process_image_full(&img, Some(&cfg_clone), pipeline_opts)?;
                Ok((w, h, found))
            })
            .await
            .map_err(|e| AppError::Internal(e.into()))??;

        if frame_dims.is_none() {
            frame_dims = Some((w, h));
        }
        for f in faces {
            upsert_best_video_track(
                &mut tracks,
                f,
                frame.timestamp_ms,
                &raw_for_track,
                dedup_threshold,
            );
        }
    }

    producer
        .await
        .map_err(|e| AppError::Internal(e.into()))??;

    Ok(VideoStreamResult {
        frames_analyzed,
        frame_dims,
        tracks,
    })
}
