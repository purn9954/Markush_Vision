use image::{imageops::flip_horizontal, RgbImage};
use ort::environment::Environment;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::ml::quality::unsharp_mask_mild;

/// ArcFace / AdaFace (`w600k_r50.onnx`, `glintr100.onnx`, or `adaface*.onnx`) deep metric learning embedder.
/// Supports batched `[B, 3, 112, 112]` inference, multi-session pooling, RGB/BGR channel order, and TTA.
pub struct ArcFaceEmbedder {
    sessions: Vec<Mutex<Session>>,
    next_idx: AtomicUsize,
    use_bgr: bool,
}

impl ArcFaceEmbedder {
    pub fn load(env: &Environment, model_path: &Path) -> AppResult<Self> {
        let pool_size = 4usize;
        let mut sessions = Vec::with_capacity(pool_size);
        for _ in 0..pool_size {
            let session = Session::builder(env)
                .map_err(|e| AppError::Ml(format!("ORT session builder error: {e}")))?
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .map_err(|e| AppError::Ml(format!("ORT optimization error: {e}")))?
                .with_intra_threads(2)
                .map_err(|e| AppError::Ml(format!("ORT threads error: {e}")))?
                .commit_from_file(model_path)
                .map_err(|e| {
                    AppError::Ml(format!("Failed to load embedder model {:?}: {e}", model_path))
                })?;
            sessions.push(Mutex::new(session));
        }

        let name_lower = model_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let use_bgr = match std::env::var("EMBEDDER_COLOR_ORDER")
            .unwrap_or_default()
            .to_lowercase()
            .as_str()
        {
            "bgr" => true,
            "rgb" => false,
            _ => name_lower.contains("adaface"),
        };

        Ok(Self {
            sessions,
            next_idx: AtomicUsize::new(0),
            use_bgr,
        })
    }

    fn acquire_session(&self) -> AppResult<std::sync::MutexGuard<'_, Session>> {
        for s in &self.sessions {
            if let Ok(guard) = s.try_lock() {
                return Ok(guard);
            }
        }
        let idx = self.next_idx.fetch_add(1, Ordering::Relaxed) % self.sessions.len();
        self.sessions[idx]
            .lock()
            .map_err(|_| AppError::Ml("Embedder mutex poisoned".to_string()))
    }

    /// Batched ArcFace embedding extraction for `N` aligned 112x112 face crops.
    /// - When `is_live_mode` is `false`: runs Horizontal-Flip TTA in a single `[2N, 3, 112, 112]` batch.
    /// - When `is_live_mode` is `true`: skips horizontal flip TTA and runs a single `[N, 3, 112, 112]` batch.
    pub fn embed_with_tta(
        &self,
        faces: &[(&RgbImage, bool)],
        is_live_mode: bool,
    ) -> AppResult<Vec<Vec<f32>>> {
        if faces.is_empty() {
            return Ok(Vec::new());
        }

        let mut batch_images: Vec<RgbImage> =
            Vec::with_capacity(faces.len() * if is_live_mode { 1 } else { 2 });

        for &(aligned_112, is_blurry) in faces {
            let prepared = if is_blurry && !is_live_mode {
                unsharp_mask_mild(aligned_112, 0.45)
            } else {
                aligned_112.clone()
            };
            if !is_live_mode {
                let flipped = flip_horizontal(&prepared);
                batch_images.push(prepared);
                batch_images.push(flipped);
            } else {
                batch_images.push(prepared);
            }
        }

        // Chunk at 64 images (32 TTA face pairs) to cap peak ONNX Runtime activation RAM on large crowds
        let mut raw_embeddings = Vec::with_capacity(batch_images.len());
        for chunk in batch_images.chunks(64) {
            raw_embeddings.extend(self.embed_batch_raw(chunk)?);
        }
        if is_live_mode {
            return Ok(raw_embeddings.into_iter().map(|v| l2_normalize(&v)).collect());
        }

        let mut results = Vec::with_capacity(faces.len());
        for pair in raw_embeddings.chunks_exact(2) {
            let combined: Vec<f32> = pair[0]
                .iter()
                .zip(pair[1].iter())
                .map(|(a, b)| a + b)
                .collect();
            results.push(l2_normalize(&combined));
        }
        Ok(results)
    }

    fn embed_batch_raw(&self, images: &[RgbImage]) -> AppResult<Vec<Vec<f32>>> {
        let batch_n = images.len();
        if batch_n == 0 {
            return Ok(Vec::new());
        }

        let plane = 112 * 112;
        let stride = 3 * plane;
        let mut input = vec![0.0f32; batch_n * stride];

        for (b, img) in images.iter().enumerate() {
            let base = b * stride;
            for y in 0..112usize {
                for x in 0..112usize {
                    let p = img.get_pixel(x as u32, y as u32);
                    let idx = y * 112 + x;
                    let (c0, c1, c2) = if self.use_bgr {
                        (p[2], p[1], p[0])
                    } else {
                        (p[0], p[1], p[2])
                    };
                    input[base + idx] = (c0 as f32 - 127.5) / 127.5;
                    input[base + plane + idx] = (c1 as f32 - 127.5) / 127.5;
                    input[base + 2 * plane + idx] = (c2 as f32 - 127.5) / 127.5;
                }
            }
        }

        let input_tensor = Tensor::from_array(([batch_n, 3, 112, 112], input))
            .map_err(|e| AppError::Ml(format!("Embedder batch tensor creation failed: {e}")))?;

        let mut session = self.acquire_session()?;

        let outputs = session
            .run(ort::inputs![input_tensor])
            .map_err(|e| AppError::Ml(format!("ArcFace batch inference failed: {e}")))?;

        let (shape, raw_slice) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| AppError::Ml(format!("Extract batch embedding failed: {e}")))?;

        let dim = if shape.len() == 2 && shape[1] > 0 {
            shape[1] as usize
        } else {
            512
        };

        let mut out = Vec::with_capacity(batch_n);
        for chunk in raw_slice.chunks_exact(dim).take(batch_n) {
            out.push(chunk.to_vec());
        }
        Ok(out)
    }
}

pub fn l2_normalize(v: &[f32]) -> Vec<f32> {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm <= 1e-12 {
        return v.to_vec();
    }
    v.iter().map(|x| x / norm).collect()
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_l2_normalize_and_cosine() {
        let a = l2_normalize(&[3.0, 4.0]);
        assert!((a[0] - 0.6).abs() < 1e-6);
        assert!((a[1] - 0.8).abs() < 1e-6);
        assert!((cosine_similarity(&a, &a) - 1.0).abs() < 1e-6);
    }
}
