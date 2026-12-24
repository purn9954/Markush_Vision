use image::{imageops::FilterType, DynamicImage, GenericImageView};
use ort::environment::Environment;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

/// Optional OSNet ONNX whole-body person Re-Identification embedder (`osnet_x0_25_msmt17.onnx`).
/// Input: [B, 3, 256, 128] RGB ImageNet-normalized; Output: L2-normalized 512-D embedding.
pub struct BodyReidEmbedder {
    sessions: Vec<Mutex<Session>>,
    next_idx: AtomicUsize,
    fixed_batch: usize,
}

impl BodyReidEmbedder {
    pub fn try_load(env: &Environment, model_path: &Path) -> Option<Self> {
        if !model_path.is_file() {
            return None;
        }
        let mut sessions = Vec::with_capacity(2);
        let mut fixed_batch = 1usize;
        for i in 0..2 {
            let session = Session::builder(env)
                .ok()?
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .ok()?
                .with_intra_threads(2)
                .ok()?
                .commit_from_file(model_path)
                .ok()?;
            if i == 0 {
                fixed_batch = session
                    .inputs()
                    .first()
                    .and_then(|inp| inp.dtype().tensor_shape())
                    .and_then(|dims| dims.first().copied())
                    .filter(|&d| d > 0)
                    .map(|d| d as usize)
                    .unwrap_or(1);
            }
            sessions.push(Mutex::new(session));
        }
        Some(Self {
            sessions,
            next_idx: AtomicUsize::new(0),
            fixed_batch,
        })
    }

    pub fn embed_person_crop(&self, img: &DynamicImage, bbox: &[f32; 4]) -> AppResult<Vec<f32>> {
        let (img_w, img_h) = img.dimensions();
        let x1 = (bbox[0].floor() as i32).clamp(0, (img_w as i32).saturating_sub(1)) as u32;
        let y1 = (bbox[1].floor() as i32).clamp(0, (img_h as i32).saturating_sub(1)) as u32;
        let x2 = (bbox[2].ceil() as i32).clamp(x1 as i32 + 1, img_w as i32) as u32;
        let y2 = (bbox[3].ceil() as i32).clamp(y1 as i32 + 1, img_h as i32) as u32;
        let cw = x2.saturating_sub(x1).max(1);
        let ch = y2.saturating_sub(y1).max(1);

        let crop = img.crop_imm(x1, y1, cw, ch);
        let resized = crop.resize_exact(128, 256, FilterType::Triangle).to_rgb8();

        let plane = 256 * 128;
        let b = self.fixed_batch.max(1);
        let mut input = vec![0.0f32; b * 3 * plane];
        const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
        const STD: [f32; 3] = [0.229, 0.224, 0.225];

        for y in 0..256usize {
            for x in 0..128usize {
                let p = resized.get_pixel(x as u32, y as u32);
                let idx = y * 128 + x;
                input[idx] = ((p[0] as f32 / 255.0) - MEAN[0]) / STD[0];
                input[plane + idx] = ((p[1] as f32 / 255.0) - MEAN[1]) / STD[1];
                input[2 * plane + idx] = ((p[2] as f32 / 255.0) - MEAN[2]) / STD[2];
            }
        }

        let input_tensor = Tensor::from_array(([b, 3, 256, 128], input))
            .map_err(|e| AppError::Ml(format!("OSNet tensor creation failed: {e}")))?;

        let s_idx = self.next_idx.fetch_add(1, Ordering::Relaxed) % self.sessions.len();
        let mut session = self.sessions[s_idx]
            .lock()
            .map_err(|_| AppError::Ml("OSNet mutex poisoned".to_string()))?;

        let outputs = session
            .run(ort::inputs![input_tensor])
            .map_err(|e| AppError::Ml(format!("OSNet inference failed: {e}")))?;

        let (shape, raw) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| AppError::Ml(format!("OSNet output extract failed: {e}")))?;

        let dim = shape
            .last()
            .copied()
            .filter(|&d| d > 0)
            .map(|d| d as usize)
            .unwrap_or_else(|| raw.len() / b);
        let mut vec: Vec<f32> = raw[..dim.min(raw.len())].to_vec();
        let norm: f32 = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
        if norm > 1e-8 {
            for v in &mut vec {
                *v /= norm;
            }
        }
        Ok(vec)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn osnet_loads_and_embeds_when_present() {
        let model_path = Path::new("./models/osnet_x0_25_msmt17.onnx");
        if !model_path.is_file() {
            return;
        }
        let env = ort::init().with_name("test-osnet").build().unwrap();
        let reid = BodyReidEmbedder::try_load(&env, model_path)
            .expect("models/osnet_x0_25_msmt17.onnx exists but failed to load");
        let dummy = DynamicImage::new_rgb8(256, 256);
        let emb = reid
            .embed_person_crop(&dummy, &[10.0, 10.0, 140.0, 240.0])
            .unwrap();
        assert!(!emb.is_empty());
        let norm: f32 = emb.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((norm - 1.0).abs() < 1e-3);
    }
}

