use image::{imageops::FilterType, DynamicImage, GenericImageView};
use ort::environment::Environment;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct FaceDetection {
    pub bbox: [f32; 4],           // [x1, y1, x2, y2] in original image coordinates
    pub confidence: f32,
    pub landmarks: [[f32; 2]; 5], // left_eye, right_eye, nose, left_mouth, right_mouth
}

#[derive(Debug, Clone, Copy)]
pub struct DetectConfig {
    pub conf_threshold: f32,
    pub nms_threshold: f32,
    pub min_face_size: u32,
}

/// SCRFD (InsightFace `det_10g.onnx`) deep CNN face detector + 5-point landmark predictor.
/// Uses a multi-session pool to avoid single-Mutex serialization under concurrent load.
pub struct ScrfdDetector {
    sessions: Vec<Mutex<Session>>,
    next_idx: AtomicUsize,
    input_size: u32,
    default_cfg: DetectConfig,
}

impl ScrfdDetector {
    pub fn load(
        env: &Environment,
        model_path: &Path,
        conf_threshold: f32,
        nms_threshold: f32,
        min_face_size: u32,
    ) -> AppResult<Self> {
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
                .map_err(|e| AppError::Ml(format!("Failed to load SCRFD model {:?}: {e}", model_path)))?;
            sessions.push(Mutex::new(session));
        }

        Ok(Self {
            sessions,
            next_idx: AtomicUsize::new(0),
            input_size: 640,
            default_cfg: DetectConfig {
                conf_threshold,
                nms_threshold,
                min_face_size,
            },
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
            .map_err(|_| AppError::Ml("Detector mutex poisoned".to_string()))
    }

    pub fn detect(&self, img: &DynamicImage) -> AppResult<Vec<FaceDetection>> {
        self.detect_with_config(img, &self.default_cfg)
    }

    /// Detects faces using live runtime config.
    /// Includes a 2x2 overlapping tiled fallback when 0 faces are found on large images (> 900px).
    pub fn detect_with_config(
        &self,
        img: &DynamicImage,
        cfg: &DetectConfig,
    ) -> AppResult<Vec<FaceDetection>> {
        self.detect_with_crowd_mode(img, cfg, false)
    }

    /// Detects faces with optional High-Recall Crowd Mode and Live Stream fast input size.
    pub fn detect_with_crowd_mode(
        &self,
        img: &DynamicImage,
        cfg: &DetectConfig,
        crowd_mode: bool,
    ) -> AppResult<Vec<FaceDetection>> {
        self.detect_with_options(img, cfg, crowd_mode, false)
    }

    /// Detects faces with dynamic input sizing (`384x384` for `is_live_mode`, `640x640` otherwise).
    pub fn detect_with_options(
        &self,
        img: &DynamicImage,
        cfg: &DetectConfig,
        crowd_mode: bool,
        is_live_mode: bool,
    ) -> AppResult<Vec<FaceDetection>> {
        let (orig_w, orig_h) = img.dimensions();
        if orig_w == 0 || orig_h == 0 {
            return Ok(vec![]);
        }

        let dynamic_size = if is_live_mode { 384 } else { self.input_size };
        let pass1 = self.run_single_pass(img, cfg, dynamic_size)?;
        if is_live_mode || (!crowd_mode && !pass1.is_empty()) || pass1.len() >= 5 || (orig_w <= 900 && orig_h <= 900) {
            return Ok(pass1);
        }

        // Pass 2: 2x2 overlapping tiled fallback for large/group images where small faces vanish at 640px
        let tile_w = (orig_w as f32 * 0.58).round() as u32;
        let tile_h = (orig_h as f32 * 0.58).round() as u32;
        let offsets = [
            (0u32, 0u32),
            (orig_w.saturating_sub(tile_w), 0),
            (0, orig_h.saturating_sub(tile_h)),
            (orig_w.saturating_sub(tile_w), orig_h.saturating_sub(tile_h)),
        ];

        let mut combined = pass1;
        for (ox, oy) in offsets {
            let cw = tile_w.min(orig_w - ox).max(1);
            let ch = tile_h.min(orig_h - oy).max(1);
            let tile = img.crop_imm(ox, oy, cw, ch);
            let mut tile_faces = self.run_single_pass(&tile, cfg, self.input_size)?;
            for f in &mut tile_faces {
                f.bbox[0] += ox as f32;
                f.bbox[1] += oy as f32;
                f.bbox[2] += ox as f32;
                f.bbox[3] += oy as f32;
                for k in 0..5 {
                    f.landmarks[k][0] += ox as f32;
                    f.landmarks[k][1] += oy as f32;
                }
            }
            combined.extend(tile_faces);
        }

        Ok(nms(combined, cfg.nms_threshold))
    }

    fn run_single_pass(
        &self,
        img: &DynamicImage,
        cfg: &DetectConfig,
        input_size: u32,
    ) -> AppResult<Vec<FaceDetection>> {
        let (orig_w, orig_h) = img.dimensions();
        if orig_w == 0 || orig_h == 0 {
            return Ok(vec![]);
        }

        // Letterbox resize preserving aspect ratio
        let target = input_size as f32;
        let scale = (target / orig_w as f32).min(target / orig_h as f32);
        let new_w = (orig_w as f32 * scale).round().max(1.0) as u32;
        let new_h = (orig_h as f32 * scale).round().max(1.0) as u32;

        let filter = if input_size < self.input_size {
            FilterType::Triangle
        } else {
            FilterType::CatmullRom
        };
        let resized = img.resize_exact(new_w, new_h, filter).to_rgb8();

        let sz = input_size as usize;
        let plane = sz * sz;
        let mut input = vec![0.0f32; 3 * plane];
        for y in 0..new_h as usize {
            for x in 0..new_w as usize {
                let p = resized.get_pixel(x as u32, y as u32);
                let idx = y * sz + x;
                input[idx] = (p[0] as f32 - 127.5) / 128.0;
                input[plane + idx] = (p[1] as f32 - 127.5) / 128.0;
                input[2 * plane + idx] = (p[2] as f32 - 127.5) / 128.0;
            }
        }

        let input_tensor = Tensor::from_array(([1usize, 3, sz, sz], input))
            .map_err(|e| AppError::Ml(format!("Tensor creation failed: {e}")))?;

        let mut session = self.acquire_session()?;

        let outputs = session
            .run(ort::inputs![input_tensor])
            .map_err(|e| AppError::Ml(format!("SCRFD inference failed: {e}")))?;

        // SCRFD det_10g outputs 9 tensors: 3 strides (8, 16, 32) x (scores, bboxes, kps)
        let strides = [8usize, 16, 32];
        let num_anchors = 2usize;
        let mut candidates = Vec::new();

        for (idx, &stride) in strides.iter().enumerate() {
            let (_, scores_slice) = outputs[idx]
                .try_extract_tensor::<f32>()
                .map_err(|e| AppError::Ml(format!("Extract scores failed: {e}")))?;
            let (_, bboxes_slice) = outputs[idx + 3]
                .try_extract_tensor::<f32>()
                .map_err(|e| AppError::Ml(format!("Extract bboxes failed: {e}")))?;
            let (_, kps_slice) = outputs[idx + 6]
                .try_extract_tensor::<f32>()
                .map_err(|e| AppError::Ml(format!("Extract kps failed: {e}")))?;

            let feat_w = sz / stride;
            let feat_h = sz / stride;

            for y in 0..feat_h {
                for x in 0..feat_w {
                    for a in 0..num_anchors {
                        let anchor_idx = (y * feat_w + x) * num_anchors + a;
                        if anchor_idx >= scores_slice.len() {
                            continue;
                        }
                        let score = scores_slice[anchor_idx];
                        if score < cfg.conf_threshold {
                            continue;
                        }

                        let cx = (x as f32) * (stride as f32);
                        let cy = (y as f32) * (stride as f32);

                        let b_off = anchor_idx * 4;
                        let x1 = ((cx - bboxes_slice[b_off] * stride as f32) / scale)
                            .clamp(0.0, orig_w as f32);
                        let y1 = ((cy - bboxes_slice[b_off + 1] * stride as f32) / scale)
                            .clamp(0.0, orig_h as f32);
                        let x2 = ((cx + bboxes_slice[b_off + 2] * stride as f32) / scale)
                            .clamp(0.0, orig_w as f32);
                        let y2 = ((cy + bboxes_slice[b_off + 3] * stride as f32) / scale)
                            .clamp(0.0, orig_h as f32);

                        if (x2 - x1) < cfg.min_face_size as f32
                            || (y2 - y1) < cfg.min_face_size as f32
                        {
                            continue;
                        }

                        let k_off = anchor_idx * 10;
                        let mut landmarks = [[0.0f32; 2]; 5];
                        for k in 0..5 {
                            landmarks[k][0] =
                                (cx + kps_slice[k_off + k * 2] * stride as f32) / scale;
                            landmarks[k][1] =
                                (cy + kps_slice[k_off + k * 2 + 1] * stride as f32) / scale;
                        }

                        candidates.push(FaceDetection {
                            bbox: [x1, y1, x2, y2],
                            confidence: score,
                            landmarks,
                        });
                    }
                }
            }
        }

        Ok(nms(candidates, cfg.nms_threshold))
    }
}

/// Standard greedy Non-Maximum Suppression sorted by confidence descending.
pub fn nms(mut boxes: Vec<FaceDetection>, iou_threshold: f32) -> Vec<FaceDetection> {
    boxes.sort_by(|a, b| b.confidence.total_cmp(&a.confidence));
    let mut keep = Vec::with_capacity(boxes.len());
    let mut suppressed = vec![false; boxes.len()];

    for i in 0..boxes.len() {
        if suppressed[i] {
            continue;
        }
        keep.push(boxes[i].clone());
        for j in (i + 1)..boxes.len() {
            if !suppressed[j] && iou(&boxes[i].bbox, &boxes[j].bbox) > iou_threshold {
                suppressed[j] = true;
            }
        }
    }

    keep
}

fn iou(a: &[f32; 4], b: &[f32; 4]) -> f32 {
    let x1 = a[0].max(b[0]);
    let y1 = a[1].max(b[1]);
    let x2 = a[2].min(b[2]);
    let y2 = a[3].min(b[3]);

    let inter_w = (x2 - x1).max(0.0);
    let inter_h = (y2 - y1).max(0.0);
    let inter = inter_w * inter_h;

    let area_a = (a[2] - a[0]).max(0.0) * (a[3] - a[1]).max(0.0);
    let area_b = (b[2] - b[0]).max(0.0) * (b[3] - b[1]).max(0.0);
    let union = area_a + area_b - inter;

    if union <= 0.0 {
        0.0
    } else {
        inter / union
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_nms_suppresses_overlapping_box() {
        let b1 = FaceDetection {
            bbox: [10.0, 10.0, 60.0, 60.0],
            confidence: 0.95,
            landmarks: [[0.0; 2]; 5],
        };
        let b2 = FaceDetection {
            bbox: [12.0, 12.0, 62.0, 62.0],
            confidence: 0.80,
            landmarks: [[0.0; 2]; 5],
        };
        let b3 = FaceDetection {
            bbox: [200.0, 200.0, 260.0, 260.0],
            confidence: 0.88,
            landmarks: [[0.0; 2]; 5],
        };

        let res = nms(vec![b2, b1, b3], 0.4);
        assert_eq!(res.len(), 2);
        assert!((res[0].confidence - 0.95).abs() < 1e-6);
        assert!((res[1].confidence - 0.88).abs() < 1e-6);
    }
}
