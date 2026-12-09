use std::path::{Path, PathBuf};
use serde::Serialize;
use tempfile::TempDir;
use tokio::process::Command;

use crate::error::{AppError, AppResult};
use crate::ml::embedder::cosine_similarity;
use crate::ml::ExtractedFace;

/// Extracts frames from a video file at `sample_fps` using FFmpeg into a TempDir,
/// returning `(TempDir, Vec<(timestamp_ms, PathBuf)>)` so frames can be streamed
/// one-by-one from disk without buffering an entire video in RAM.
pub async fn extract_frame_paths(
    video_path: &Path,
    sample_fps: f32,
) -> AppResult<(TempDir, Vec<(i64, PathBuf)>)> {
    let temp_dir = tempfile::tempdir()
        .map_err(|e| AppError::Video(format!("Failed to create temp dir: {e}")))?;

    let out_pattern = temp_dir.path().join("frame_%06d.jpg");
    let vf_arg = format!("fps={sample_fps}");

    let status = Command::new("ffmpeg")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(video_path)
        .arg("-vf")
        .arg(&vf_arg)
        .arg("-q:v")
        .arg("2")
        .arg(&out_pattern)
        .status()
        .await
        .map_err(|e| AppError::Video(format!("Failed to invoke ffmpeg: {e}")))?;

    if !status.success() {
        return Err(AppError::Video(format!(
            "ffmpeg exited with status {}",
            status
        )));
    }

    let mut frame_paths = Vec::new();
    let mut entries = tokio::fs::read_dir(temp_dir.path()).await?;
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) == Some("jpg") {
            frame_paths.push(path);
        }
    }
    frame_paths.sort();

    let ms_per_frame = (1000.0 / sample_fps.max(0.1)) as i64;
    let indexed = frame_paths
        .into_iter()
        .enumerate()
        .map(|(idx, p)| (idx as i64 * ms_per_frame, p))
        .collect();

    Ok((temp_dir, indexed))
}

/// A single timestamped face observation within a video track.
#[derive(Debug, Clone, Serialize)]
pub struct TrackObservation {
    pub timestamp_ms: i64,
    pub bbox: [f32; 4],
    pub det_confidence: f32,
}

/// Tracks the sharpest/highest-quality appearance of each person across a video.
pub struct VideoFaceTrack {
    pub best_face: ExtractedFace,
    pub best_timestamp_ms: i64,
    pub best_frame_path: PathBuf,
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

/// Inserts a face into `tracks`, or replaces an existing track's face if the new frame
/// has a higher `quality_score` (so blurry initial frames are replaced by sharper ones).
pub fn upsert_best_video_track(
    tracks: &mut Vec<VideoFaceTrack>,
    candidate: ExtractedFace,
    timestamp_ms: i64,
    frame_path: &Path,
    dedup_threshold: f32,
) {
    let obs = TrackObservation {
        timestamp_ms,
        bbox: candidate.bbox,
        det_confidence: candidate.confidence,
    };

    for track in tracks.iter_mut() {
        if cosine_similarity(&candidate.embedding, &track.best_face.embedding) >= dedup_threshold {
            track.observations.push(obs);
            track
                .top_embeddings
                .push((candidate.quality_score, candidate.embedding.clone()));
            track.top_embeddings.sort_by(|a, b| {
                b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal)
            });
            track.top_embeddings.truncate(3);

            if candidate.quality_score > track.best_face.quality_score {
                track.best_face = candidate;
                track.best_timestamp_ms = timestamp_ms;
                track.best_frame_path = frame_path.to_path_buf();
            }
            return;
        }
    }

    let init_emb = (candidate.quality_score, candidate.embedding.clone());
    tracks.push(VideoFaceTrack {
        best_face: candidate,
        best_timestamp_ms: timestamp_ms,
        best_frame_path: frame_path.to_path_buf(),
        observations: vec![obs],
        top_embeddings: vec![init_emb],
    });
}
