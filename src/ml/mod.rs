pub mod aligner;
pub mod body_reid;
pub mod detector;
pub mod embedder;
pub mod exif;
pub mod liveness;
pub mod person_detector;
pub mod quality;
pub mod restorer;

use std::path::Path;
use std::sync::Arc;

use image::DynamicImage;

use crate::error::{AppError, AppResult};
use aligner::{align_face_112, crop_face_jpeg};
use body_reid::BodyReidEmbedder;
use detector::{DetectConfig, ScrfdDetector};
use embedder::{cosine_similarity, ArcFaceEmbedder};
use liveness::LivenessDetector;
use person_detector::{associate_face_to_person, PersonBox, YoloPersonDetector};
use quality::compute_face_quality;
use restorer::GfpganRestorer;

#[derive(Debug, Clone)]
pub struct ExtractedFace {
    pub bbox: [f32; 4],
    pub person_bbox: Option<[f32; 4]>,
    pub confidence: f32,
    pub embedding: Vec<f32>,
    pub body_embedding: Option<Vec<f32>>,
    pub crop_jpeg: Vec<u8>,
    pub quality_score: f32,
    pub blur_score: f32,
    pub liveness_score: Option<f32>,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct PipelineOptions {
    pub crowd_mode: bool,
    pub is_live_mode: bool,
}

/// End-to-end Deep Learning Face Pipeline:
/// 1. SCRFD CNN -> bounding boxes + 5 facial landmarks (dynamic size + 2x2 tiled fallback)
/// 2. Similarity transform -> 112x112 aligned face
/// 3. Quality & Blur scoring (Laplacian variance + pose symmetry)
/// 4. Batched ArcFace ResNet -> [N or 2N, 3, 112, 112] L2-normalized 512-D embeddings
#[derive(Clone)]
pub struct FacePipeline {
    detector: Arc<ScrfdDetector>,
    embedder: Arc<ArcFaceEmbedder>,
    restorer: Option<Arc<GfpganRestorer>>,
    person_detector: Option<Arc<YoloPersonDetector>>,
    body_reid: Option<Arc<BodyReidEmbedder>>,
    liveness: Option<Arc<LivenessDetector>>,
    model_version: String,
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
        let models_dir = embedder_path.parent().unwrap_or_else(|| Path::new("./models"));
        let gfpgan_path = std::env::var("GFPGAN_MODEL_PATH")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| models_dir.join("gfpgan.onnx"));
        let yolo_path = std::env::var("PERSON_DETECTOR_MODEL_PATH")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| models_dir.join("yolov8n.onnx"));
        let body_reid_path = std::env::var("BODY_REID_MODEL_PATH")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| models_dir.join("osnet_x0_25_msmt17.onnx"));
        let liveness_path = std::env::var("LIVENESS_MODEL_PATH")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| models_dir.join("minifasnetv2.onnx"));
        let restorer = GfpganRestorer::try_load(&env, &gfpgan_path).map(Arc::new);
        let person_detector = YoloPersonDetector::try_load(&env, &yolo_path).map(Arc::new);
        let body_reid = BodyReidEmbedder::try_load(&env, &body_reid_path).map(Arc::new);
        let liveness = LivenessDetector::try_load(&env, &liveness_path).map(Arc::new);
        let model_version = embedder_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("arcface")
            .to_string();

        Ok(Self {
            detector: Arc::new(detector),
            embedder: Arc::new(embedder),
            restorer,
            person_detector,
            body_reid,
            liveness,
            model_version,
        })
    }

    pub fn has_liveness(&self) -> bool {
        self.liveness.is_some()
    }

    pub fn check_liveness(&self, img: &DynamicImage, bbox: &[f32; 4]) -> Option<f32> {
        self.liveness
            .as_ref()
            .and_then(|l| l.check_liveness(img, bbox).ok())
    }

    pub fn model_version(&self) -> &str {
        &self.model_version
    }

    pub fn detect_persons(&self, img: &DynamicImage) -> AppResult<Vec<PersonBox>> {
        match &self.person_detector {
            Some(pd) => pd.detect_persons(img),
            None => Ok(Vec::new()),
        }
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
        self.process_image_full(
            img,
            cfg,
            PipelineOptions {
                crowd_mode,
                is_live_mode: false,
            },
        )
    }

    pub fn process_image_full(
        &self,
        img: &DynamicImage,
        cfg: Option<&DetectConfig>,
        opts: PipelineOptions,
    ) -> AppResult<Vec<ExtractedFace>> {
        // Run SCRFD face detection and YOLOv8-N person detection in parallel on the full image
        let (detections, person_boxes) = if !opts.is_live_mode {
            if let Some(pd) = &self.person_detector {
                std::thread::scope(|s| {
                    let person_handle = s.spawn(|| pd.detect_persons(img).unwrap_or_default());
                    let det_res = match cfg {
                        Some(c) => {
                            self.detector
                                .detect_with_options(img, c, opts.crowd_mode, opts.is_live_mode)
                        }
                        None => self.detector.detect(img),
                    };
                    let persons = person_handle.join().unwrap_or_default();
                    det_res.map(|dets| (dets, persons))
                })?
            } else {
                let dets = match cfg {
                    Some(c) => {
                        self.detector
                            .detect_with_options(img, c, opts.crowd_mode, opts.is_live_mode)?
                    }
                    None => self.detector.detect(img)?,
                };
                (dets, Vec::new())
            }
        } else {
            let dets = match cfg {
                Some(c) => {
                    self.detector
                        .detect_with_options(img, c, opts.crowd_mode, opts.is_live_mode)?
                }
                None => self.detector.detect(img)?,
            };
            (dets, Vec::new())
        };

        if detections.is_empty() {
            return Ok(Vec::new());
        }

        let mut prepared = Vec::with_capacity(detections.len());
        for det in detections {
            let person_bbox =
                associate_face_to_person(&det.bbox, &person_boxes).map(|idx| person_boxes[idx].bbox);
            let aligned = align_face_112(img, &det.landmarks);
            let qual = compute_face_quality(&aligned, &det.bbox, det.confidence, &det.landmarks);
            let crop_jpeg = crop_face_jpeg(img, &det.bbox)?;
            prepared.push((det, person_bbox, aligned, qual, crop_jpeg));
        }

        let batch_refs: Vec<(&image::RgbImage, bool)> = prepared
            .iter()
            .map(|(_, _, aligned, qual, _)| (aligned, qual.is_blurry))
            .collect();

        let mut embeddings = self
            .embedder
            .embed_with_tta(&batch_refs, opts.is_live_mode)?;

        // Blur-gated GFPGAN restoration with AdaFace/ArcFace identity drift check
        if !opts.is_live_mode {
            if let Some(restorer) = &self.restorer {
                for (idx, (_, _, aligned, qual, _)) in prepared.iter().enumerate() {
                    if qual.is_blurry {
                        if let Ok(restored) = restorer.restore_aligned_112(aligned) {
                            if let Ok(mut res_embs) =
                                self.embedder.embed_with_tta(&[(&restored, false)], false)
                            {
                                if let Some(restored_emb) = res_embs.pop() {
                                    let min_drift_sim = if qual.blur_score < 20.0 { 0.55 } else { 0.45 };
                                    if cosine_similarity(&embeddings[idx], &restored_emb) >= min_drift_sim {
                                        embeddings[idx] = restored_emb;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let mut results = Vec::with_capacity(prepared.len());
        for ((det, person_bbox, _, qual, crop_jpeg), embedding) in
            prepared.into_iter().zip(embeddings)
        {
            let body_embedding = if !opts.is_live_mode {
                match (&self.body_reid, person_bbox) {
                    (Some(reid), Some(pb)) => reid.embed_person_crop(img, &pb).ok(),
                    _ => None,
                }
            } else {
                None
            };
            let liveness_score = if opts.is_live_mode {
                self.check_liveness(img, &det.bbox)
            } else {
                None
            };
            results.push(ExtractedFace {
                bbox: det.bbox,
                person_bbox,
                confidence: det.confidence,
                embedding,
                body_embedding,
                crop_jpeg,
                quality_score: qual.overall_score,
                blur_score: qual.blur_score,
                liveness_score,
            });
        }

        Ok(results)
    }

    /// Re-embed an existing stored face crop (uses 5-point alignment if detected, else 112x112 resize).
    pub fn embed_crop_image(&self, img: &DynamicImage) -> AppResult<Vec<f32>> {
        if let Ok(dets) = self.detector.detect(img) {
            if let Some(det) = dets.into_iter().next() {
                let aligned = align_face_112(img, &det.landmarks);
                let qual = compute_face_quality(&aligned, &det.bbox, det.confidence, &det.landmarks);
                let mut embs = self.embedder.embed_with_tta(&[(&aligned, qual.is_blurry)], false)?;
                if let Some(emb) = embs.pop() {
                    return Ok(emb);
                }
            }
        }
        let rgb = img
            .resize_exact(112, 112, image::imageops::FilterType::CatmullRom)
            .to_rgb8();
        let is_blurry = quality::laplacian_variance(&rgb) < quality::BLUR_THRESHOLD;
        let mut embs = self.embedder.embed_with_tta(&[(&rgb, is_blurry)], false)?;
        embs.pop()
            .ok_or_else(|| AppError::Ml("Failed to compute face embedding".to_string()))
    }
}
