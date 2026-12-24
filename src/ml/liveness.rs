use image::{imageops::FilterType, DynamicImage, GenericImageView};
use ort::environment::Environment;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

/// Optional MiniFASNetV2 passive face anti-spoofing detector (`minifasnetv2.onnx`).
/// Input: [B, 3, 80, 80] 2.7x-expanded face crop in raw BGR (0..255).
/// Output: Softmax probability of class 1 (live/real face) in [0.0, 1.0].
pub struct LivenessDetector {
    sessions: Vec<Mutex<Session>>,
    next_idx: AtomicUsize,
    fixed_batch: usize,
}

impl LivenessDetector {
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

    pub fn check_liveness(&self, img: &DynamicImage, bbox: &[f32; 4]) -> AppResult<f32> {
        let (img_w, img_h) = img.dimensions();
        if img_w < 2 || img_h < 2 {
            return Ok(0.0);
        }

        let box_w = (bbox[2] - bbox[0]).max(1.0);
        let box_h = (bbox[3] - bbox[1]).max(1.0);
        let scale = ((img_h as f32 - 1.0) / box_h)
            .min((img_w as f32 - 1.0) / box_w)
            .min(2.7);
        let new_w = box_w * scale;
        let new_h = box_h * scale;
        let center_x = bbox[0] + box_w * 0.5;
        let center_y = bbox[1] + box_h * 0.5;

        let x1 = (center_x - new_w * 0.5).floor().clamp(0.0, (img_w - 2) as f32) as u32;
        let y1 = (center_y - new_h * 0.5).floor().clamp(0.0, (img_h - 2) as f32) as u32;
        let x2 = (center_x + new_w * 0.5)
            .ceil()
            .clamp(x1 as f32 + 1.0, img_w as f32) as u32;
        let y2 = (center_y + new_h * 0.5)
            .ceil()
            .clamp(y1 as f32 + 1.0, img_h as f32) as u32;

        let cw = x2.saturating_sub(x1).max(1);
        let ch = y2.saturating_sub(y1).max(1);

        let crop = img.crop_imm(x1, y1, cw, ch);
        let resized = crop.resize_exact(80, 80, FilterType::Triangle).to_rgb8();

        let plane = 80 * 80;
        let b = self.fixed_batch.max(1);
        let mut input = vec![0.0f32; b * 3 * plane];

        // MiniFASNetV2 expects raw 0..255 BGR channel order
        for y in 0..80usize {
            for x in 0..80usize {
                let p = resized.get_pixel(x as u32, y as u32);
                let idx = y * 80 + x;
                input[idx] = p[2] as f32;
                input[plane + idx] = p[1] as f32;
                input[2 * plane + idx] = p[0] as f32;
            }
        }

        let input_tensor = Tensor::from_array(([b, 3, 80, 80], input))
            .map_err(|e| AppError::Ml(format!("MiniFASNet tensor creation failed: {e}")))?;

        let s_idx = self.next_idx.fetch_add(1, Ordering::Relaxed) % self.sessions.len();
        let mut session = self.sessions[s_idx]
            .lock()
            .map_err(|_| AppError::Ml("MiniFASNet mutex poisoned".to_string()))?;

        let outputs = session
            .run(ort::inputs![input_tensor])
            .map_err(|e| AppError::Ml(format!("MiniFASNet inference failed: {e}")))?;

        let (shape, raw) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| AppError::Ml(format!("MiniFASNet output extract failed: {e}")))?;

        let num_classes = shape
            .last()
            .copied()
            .filter(|&d| d >= 2)
            .map(|d| d as usize)
            .unwrap_or(raw.len().max(2));

        if raw.len() < num_classes {
            return Err(AppError::Ml("MiniFASNet returned empty logits".to_string()));
        }

        let logits = &raw[..num_classes];
        let max_logit = logits.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        let exps: Vec<f32> = logits.iter().map(|&v| (v - max_logit).exp()).collect();
        let sum_exp: f32 = exps.iter().sum();
        if sum_exp <= 0.0 || !sum_exp.is_finite() {
            return Ok(0.0);
        }

        // Class 1 is the live/real face class in MiniFASNetV2
        let live_prob = (exps[1] / sum_exp).clamp(0.0, 1.0);
        Ok(live_prob)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minifasnet_loads_and_runs_when_present() {
        let model_path = Path::new("models/minifasnetv2.onnx");
        if !model_path.is_file() {
            return;
        }
        let env = ort::init()
            .with_name("test-minifasnet")
            .build()
            .expect("ORT init");
        let detector = LivenessDetector::try_load(&env, model_path)
            .expect("minifasnetv2.onnx should load cleanly");
        let img = DynamicImage::new_rgb8(240, 240);
        let score = detector
            .check_liveness(&img, &[60.0, 60.0, 180.0, 180.0])
            .expect("liveness inference should succeed");
        assert!(score.is_finite() && (0.0..=1.0).contains(&score), "score={score}");
    }
}

