use image::{imageops::flip_horizontal, RgbImage};
use ort::environment::Environment;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::Path;
use std::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::ml::quality::unsharp_mask_mild;

/// ArcFace ResNet-50 / ResNet-100 (`w600k_r50.onnx` or `glintr100.onnx`) deep metric learning embedder.
/// Produces an L2-normalized 512-dimensional face vector.
pub struct ArcFaceEmbedder {
    session: Mutex<Session>,
}

impl ArcFaceEmbedder {
    pub fn load(env: &Environment, model_path: &Path) -> AppResult<Self> {
        let session = Session::builder(env)
            .map_err(|e| AppError::Ml(format!("ORT session builder error: {e}")))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| AppError::Ml(format!("ORT optimization error: {e}")))?
            .with_intra_threads(4)
            .map_err(|e| AppError::Ml(format!("ORT threads error: {e}")))?
            .commit_from_file(model_path)
            .map_err(|e| AppError::Ml(format!("Failed to load ArcFace model {:?}: {e}", model_path)))?;

        Ok(Self {
            session: Mutex::new(session),
        })
    }

    /// Computes Horizontal-Flip Test-Time Augmentation (TTA) embedding:
    /// L2(embed(face) + embed(flip_horizontal(face))).
    /// Applies mild unsharp-mask sharpening when `is_blurry` is true.
    pub fn embed_with_tta(&self, aligned_112: &RgbImage, is_blurry: bool) -> AppResult<Vec<f32>> {
        let prepared = if is_blurry {
            unsharp_mask_mild(aligned_112, 0.45)
        } else {
            aligned_112.clone()
        };

        let emb_orig = self.embed_raw(&prepared)?;
        let flipped = flip_horizontal(&prepared);
        let emb_flip = self.embed_raw(&flipped)?;

        let combined: Vec<f32> = emb_orig
            .iter()
            .zip(emb_flip.iter())
            .map(|(a, b)| a + b)
            .collect();

        Ok(l2_normalize(&combined))
    }

    fn embed_raw(&self, aligned_112: &RgbImage) -> AppResult<Vec<f32>> {
        let plane = 112 * 112;
        let mut input = vec![0.0f32; 3 * plane];
        for y in 0..112usize {
            for x in 0..112usize {
                let p = aligned_112.get_pixel(x as u32, y as u32);
                let idx = y * 112 + x;
                input[idx] = (p[0] as f32 - 127.5) / 127.5;
                input[plane + idx] = (p[1] as f32 - 127.5) / 127.5;
                input[2 * plane + idx] = (p[2] as f32 - 127.5) / 127.5;
            }
        }

        let input_tensor = Tensor::from_array(([1usize, 3, 112, 112], input))
            .map_err(|e| AppError::Ml(format!("Embedder tensor creation failed: {e}")))?;

        let mut session = self
            .session
            .lock()
            .map_err(|_| AppError::Ml("Embedder mutex poisoned".to_string()))?;

        let outputs = session
            .run(ort::inputs![input_tensor])
            .map_err(|e| AppError::Ml(format!("ArcFace inference failed: {e}")))?;

        let (_, raw_slice) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| AppError::Ml(format!("Extract embedding failed: {e}")))?;

        Ok(l2_normalize(raw_slice))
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
