pub mod aligner;
pub mod detector;
pub mod embedder;
pub mod exif;
pub mod quality;

use std::path::Path;
use std::sync::Arc;

use image::DynamicImage;

use crate::error::{AppError, AppResult};
use aligner::{align_face_112, crop_face_jpeg};
use detector::{DetectConfig, ScrfdDetector};
use embedder::ArcFaceEmbedder;
use quality::compute_face_quality;

#[derive(Debug, Clone)]
pub struct ExtractedFace {
    pub bbox: [f32; 4],
    pub confidence: f32,
    pub embedding: Vec<f32>,
    pub crop_jpeg: Vec<u8>,
    pub quality_score: f32,
    pub blur_score: f32,
}

/// End-to-end Deep Learning Face Pipeline:
/// 1. SCRFD CNN -> bounding boxes + 5 facial landmarks (with 2x2 tiled fallback)
/// 2. Similarity transform -> 112x112 aligned face
/// 3. Quality & Blur scoring (Laplacian variance + pose symmetry)
/// 4. ArcFace ResNet -> Horizontal-Flip TTA L2-normalized 512-D embedding
#[derive(Clone)]
pub struct FacePipeline {
    detector: Arc<ScrfdDetector>,
    embedder: Arc<ArcFaceEmbedder>,
}

impl FacePipeline {
    pub fn load(
        detector_path: &Path,
        embedder_path: &Path,
        det_threshold: f32,
        nms_threshold: f32,
        min_face_size: u32,
    ) -> AppResult<Self> {
        let env = ort::init()
            .with_name("face-pipeline")
            .build()
            .map_err(|e| AppError::Ml(format!("ORT environment init failed: {e}")))?;

        let detector = ScrfdDetector::load(
            &env,
            detector_path,
            det_threshold,
            nms_threshold,
            min_face_size,
        )?;
        let embedder = ArcFaceEmbedder::load(&env, embedder_path)?;

        Ok(Self {
            detector: Arc::new(detector),
            embedder: Arc::new(embedder),
        })
    }

    pub fn process_image(&self, img: &DynamicImage) -> AppResult<Vec<ExtractedFace>> {
        self.process_image_with_config(img, None)
    }

    pub fn process_image_with_config(
        &self,
        img: &DynamicImage,
        cfg: Option<&DetectConfig>,
    ) -> AppResult<Vec<ExtractedFace>> {
        self.process_image_with_options(img, cfg, false)
    }

    pub fn process_image_with_options(
        &self,
        img: &DynamicImage,
        cfg: Option<&DetectConfig>,
        crowd_mode: bool,
    ) -> AppResult<Vec<ExtractedFace>> {
        let detections = match cfg {
            Some(c) => self.detector.detect_with_crowd_mode(img, c, crowd_mode)?,
            None => self.detector.detect(img)?,
        };

        let mut results = Vec::with_capacity(detections.len());

        for det in detections {
            let aligned = align_face_112(img, &det.landmarks);
            let qual = compute_face_quality(&aligned, &det.bbox, det.confidence, &det.landmarks);
            let embedding = self.embedder.embed_with_tta(&aligned, qual.is_blurry)?;
            let crop_jpeg = crop_face_jpeg(img, &det.bbox)?;

            results.push(ExtractedFace {
                bbox: det.bbox,
                confidence: det.confidence,
                embedding,
                crop_jpeg,
                quality_score: qual.overall_score,
                blur_score: qual.blur_score,
            });
        }

        Ok(results)
    }
}
