use image::{imageops::FilterType, DynamicImage, GenericImageView};
use ort::environment::Environment;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct PersonBox {
    pub bbox: [f32; 4], // [x1, y1, x2, y2] in original image coordinates
    pub confidence: f32,
}

/// Optional YOLOv8-N ONNX whole-body person detector (`yolov8n.onnx`).
/// Runs in parallel with SCRFD on the full image (COCO class 0 = person).
pub struct YoloPersonDetector {
    sessions: Vec<Mutex<Session>>,
    next_idx: AtomicUsize,
    conf_threshold: f32,
    nms_threshold: f32,
}

impl YoloPersonDetector {
    pub fn try_load(env: &Environment, model_path: &Path) -> Option<Self> {
        if !model_path.is_file() {
            return None;
        }
        let mut sessions = Vec::with_capacity(2);
        for _ in 0..2 {
            let session = Session::builder(env)
                .ok()?
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .ok()?
                .with_intra_threads(2)
                .ok()?
                .commit_from_file(model_path)
                .ok()?;
            sessions.push(Mutex::new(session));
        }
        Some(Self {
            sessions,
            next_idx: AtomicUsize::new(0),
            conf_threshold: 0.35,
            nms_threshold: 0.45,
        })
    }

    pub fn detect_persons(&self, img: &DynamicImage) -> AppResult<Vec<PersonBox>> {
        let (orig_w, orig_h) = img.dimensions();
        let resized = img
            .resize_exact(640, 640, FilterType::Triangle)
            .to_rgb8();

        let plane = 640 * 640;
        let mut input = vec![0.0f32; 3 * plane];
        for y in 0..640usize {
            for x in 0..640usize {
                let p = resized.get_pixel(x as u32, y as u32);
                let idx = y * 640 + x;
                input[idx] = p[0] as f32 / 255.0;
                input[plane + idx] = p[1] as f32 / 255.0;
                input[2 * plane + idx] = p[2] as f32 / 255.0;
            }
        }

        let input_tensor = Tensor::from_array(([1usize, 3, 640, 640], input))
            .map_err(|e| AppError::Ml(format!("YOLOv8 tensor creation failed: {e}")))?;

        let idx = self.next_idx.fetch_add(1, Ordering::Relaxed) % self.sessions.len();
        let mut session = self.sessions[idx]
            .lock()
            .map_err(|_| AppError::Ml("YOLOv8 mutex poisoned".to_string()))?;

        let outputs = session
            .run(ort::inputs![input_tensor])
            .map_err(|e| AppError::Ml(format!("YOLOv8 inference failed: {e}")))?;

        let (shape, raw) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| AppError::Ml(format!("YOLOv8 output extract failed: {e}")))?;

        // Standard YOLOv8 output: [1, 84, 8400] (4 box coords + 80 COCO class scores)
        if shape.len() != 3 || shape[0] != 1 || shape[1] < 5 {
            return Ok(Vec::new());
        }
        let num_anchors = shape[2] as usize;
        let sx = orig_w as f32 / 640.0;
        let sy = orig_h as f32 / 640.0;

        let mut candidates = Vec::new();
        for a in 0..num_anchors {
            let person_conf = raw[4 * num_anchors + a]; // COCO class 0 = person
            if person_conf < self.conf_threshold {
                continue;
            }
            let cx = raw[a] * sx;
            let cy = raw[num_anchors + a] * sy;
            let w = raw[2 * num_anchors + a] * sx;
            let h = raw[3 * num_anchors + a] * sy;
            candidates.push(PersonBox {
                bbox: [cx - w * 0.5, cy - h * 0.5, cx + w * 0.5, cy + h * 0.5],
                confidence: person_conf,
            });
        }

        Ok(nms_person_boxes(candidates, self.nms_threshold))
    }
}

fn nms_person_boxes(mut boxes: Vec<PersonBox>, iou_thresh: f32) -> Vec<PersonBox> {
    boxes.sort_by(|a, b| b.confidence.total_cmp(&a.confidence));
    let mut keep = Vec::new();
    let mut suppressed = vec![false; boxes.len()];
    for i in 0..boxes.len() {
        if suppressed[i] {
            continue;
        }
        keep.push(boxes[i].clone());
        for j in (i + 1)..boxes.len() {
            if !suppressed[j] && iou(&boxes[i].bbox, &boxes[j].bbox) > iou_thresh {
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
    let inter = (x2 - x1).max(0.0) * (y2 - y1).max(0.0);
    let area_a = (a[2] - a[0]).max(0.0) * (a[3] - a[1]).max(0.0);
    let area_b = (b[2] - b[0]).max(0.0) * (b[3] - b[1]).max(0.0);
    let union = area_a + area_b - inter;
    if union <= 1e-6 { 0.0 } else { inter / union }
}

/// Associate each face box to a person box by center-point containment.
pub fn associate_face_to_person(face_bbox: &[f32; 4], persons: &[PersonBox]) -> Option<usize> {
    let cx = (face_bbox[0] + face_bbox[2]) * 0.5;
    let cy = (face_bbox[1] + face_bbox[3]) * 0.5;
    persons.iter().position(|p| {
        cx >= p.bbox[0] && cx <= p.bbox[2] && cy >= p.bbox[1] && cy <= p.bbox[3]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn yolov8n_loads_and_runs_when_present() {
        let model_path = Path::new("./models/yolov8n.onnx");
        if !model_path.is_file() {
            return;
        }
        let env = ort::init().with_name("test-yolov8n").build().unwrap();
        let detector = YoloPersonDetector::try_load(&env, model_path)
            .expect("models/yolov8n.onnx exists but failed to load");
        let dummy = DynamicImage::new_rgb8(640, 640);
        let boxes = detector.detect_persons(&dummy).unwrap();
        assert!(boxes.is_empty());
    }
}

