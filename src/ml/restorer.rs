use image::{imageops::FilterType, DynamicImage, Rgb, RgbImage};
use ort::environment::Environment;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::Path;
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

/// Optional GFPGAN ONNX face restorer (`gfpgan.onnx`).
/// Runs on 112x112 aligned face crops (upscaled to 512x512, restored, then downscaled to 112x112).
pub struct GfpganRestorer {
    session: Mutex<Session>,
}

impl GfpganRestorer {
    pub fn try_load(env: &Environment, model_path: &Path) -> Option<Self> {
        if !model_path.is_file() {
            return None;
        }
        let session = Session::builder(env)
            .ok()?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .ok()?
            .with_intra_threads(2)
            .ok()?
            .commit_from_file(model_path)
            .ok()?;
        Some(Self {
            session: Mutex::new(session),
        })
    }

    pub fn restore_aligned_112(&self, aligned_112: &RgbImage) -> AppResult<RgbImage> {
        let up = DynamicImage::ImageRgb8(aligned_112.clone())
            .resize_exact(512, 512, FilterType::CatmullRom)
            .to_rgb8();

        let plane = 512 * 512;
        let mut input = vec![0.0f32; 3 * plane];
        for y in 0..512usize {
            for x in 0..512usize {
                let p = up.get_pixel(x as u32, y as u32);
                let idx = y * 512 + x;
                input[idx] = (p[0] as f32 / 127.5) - 1.0;
                input[plane + idx] = (p[1] as f32 / 127.5) - 1.0;
                input[2 * plane + idx] = (p[2] as f32 / 127.5) - 1.0;
            }
        }

        let input_tensor = Tensor::from_array(([1usize, 3, 512, 512], input))
            .map_err(|e| AppError::Ml(format!("GFPGAN tensor creation failed: {e}")))?;

        let mut session = self
            .session
            .lock()
            .map_err(|_| AppError::Ml("GFPGAN mutex poisoned".to_string()))?;

        let outputs = session
            .run(ort::inputs![input_tensor])
            .map_err(|e| AppError::Ml(format!("GFPGAN inference failed: {e}")))?;

        let (_shape, raw) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| AppError::Ml(format!("GFPGAN output extract failed: {e}")))?;

        if raw.len() < 3 * plane {
            return Err(AppError::Ml("Unexpected GFPGAN output tensor size".to_string()));
        }

        let mut restored_512 = RgbImage::new(512, 512);
        for y in 0..512usize {
            for x in 0..512usize {
                let idx = y * 512 + x;
                let r = ((raw[idx] + 1.0) * 127.5).clamp(0.0, 255.0) as u8;
                let g = ((raw[plane + idx] + 1.0) * 127.5).clamp(0.0, 255.0) as u8;
                let b = ((raw[2 * plane + idx] + 1.0) * 127.5).clamp(0.0, 255.0) as u8;
                restored_512.put_pixel(x as u32, y as u32, Rgb([r, g, b]));
            }
        }

        Ok(DynamicImage::ImageRgb8(restored_512)
            .resize_exact(112, 112, FilterType::CatmullRom)
            .to_rgb8())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gfpgan_loads_and_restores_when_present() {
        let model_path = Path::new("./models/gfpgan.onnx");
        if !model_path.is_file() {
            return;
        }
        let env = ort::init().with_name("test-gfpgan").build().unwrap();
        let restorer = GfpganRestorer::try_load(&env, model_path)
            .expect("models/gfpgan.onnx exists but failed to load");
        let dummy = RgbImage::new(112, 112);
        let out = restorer.restore_aligned_112(&dummy).unwrap();
        assert_eq!(out.dimensions(), (112, 112));
    }
}

