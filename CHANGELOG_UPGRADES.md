# Markush_Vision — Upgrades & Changelog

## 1. Deep Learning Pipeline Upgrade (`AdaFace` + `GFPGAN` + `YOLOv8-N`)
- **Embedder Migration (`glintr100.onnx` → `adaface.onnx`):**
  - Switched active 512-D embedder to `models/adaface.onnx` (`EMBEDDER_COLOR_ORDER=bgr`, Flip-TTA).
  - Removed legacy `glintr100.onnx` and `w600k_r50.onnx` models and updated defaults across `.env.example`, `docker-compose.yml`, and `src/config/mod.rs`.
  - Added migration `017_face_model_version.sql` (`faces.model_version`) and updated `PostgresRepo::insert_face()` + all 13 callers to stamp the active model version on every insert.
  - Added 4× parallel Qdrant rescan (`POST /api/v1/admin/rescan-qdrant?only_stale=true`) and single-face re-embed (`POST /api/v1/faces/:id/reembed`).
  - Calibrated `FACE_MATCH_THRESHOLD=0.36` from FMR/FNMR evaluation (`scripts/evaluate_fmr_fnmr.py` comparing `baseline_arcface.json` vs `adaface.json` across `11,500` pairs).
- **Parallel Whole-Body Person Detection (`yolov8n.onnx`):**
  - Runs `YoloPersonDetector` (`[1, 3, 640, 640]` → `[1, 84, 8400]`) in parallel with `ScrfdDetector` on full images (`std::thread::scope`) and associates faces via center-point containment (`person_bbox`).
- **Blur-Gated Face Restoration (`gfpgan.onnx`):**
  - Restores aligned `112×112` crops (`<45.0` Laplacian blur score) via `GFPGAN v1.4` (`512×512`) with an AdaFace identity-drift verification gate (`cosine_similarity >= 0.45`).
- **Video Tracking (`src/video/mod.rs`):**
  - Added spatial `bbox_iou()` + cosine continuity matching (`|Δt| <= 1200ms`, `IoU >= 0.45`) in `upsert_best_video_track()` alongside top-3 sharpest `track_mean_embedding()`.

## 2. OSINT, Surveillance & Security
- **OSINT Web Intelligence (`python_osint/`, `src/api/osint.rs`, `src/osint/mod.rs`):**
  - Added 19 OSINT tools, `permutator.py` (case/space/separator username combinations), multi-engine consensus, EXIF & reverse-image tools, and SSRF-safe `validate_public_url()`.
- **Live RTSP Surveillance (`src/cctv/mod.rs`, `src/api/cctv.rs`, `src/api/ws.rs`):**
  - 2 FPS FFmpeg RTSP stream decoding (`kill_on_drop(true)`), watchlist-filtered matching, and live `/api/v1/ws` `CctvAlert` WebSocket notifications.
- **Admin Security & Face Login (`src/api/auth.rs`, `LoginPage.tsx`, `AdminSecurityPage.tsx`):**
  - Single-use 30s challenge + multi-frame (`>= 2`) live face verification with inter-frame motion check and `>= 0.60` AdaFace threshold.
- **Safe Wiki Sync (`src/api/web_archive.rs`):**
  - Fixed background `wiki_sync` so existing non-empty `name`, `bio`, `about`, `location`, and `occupation` fields are never overwritten by Wikipedia titles.

## 3. Dataset Refinement & Investigation Ingestion (`scripts/`)
- `scripts/refine_cjp_dataset.py`: Cleans placeholder strings, deduplicates URLs, strips honorifics, and links `99/99` CJP rows to `Master_Person_UID`.
- `scripts/import_cjp_dataset.py`: Idempotent importer with preflight checks, AdaFace face-match deduplication, full CSV column preservation (`bio` + `custom_fields`), and linking into `ANTI - INDIA`, `ANTI - HINDU`, and `CJP` investigations.

## 4. Unified Dark-Mode Frontend (`frontend/src/`)
- **Pipeline-Aware UI:** `FaceDetectionOverlay.tsx` (`person_bbox` dashed boxes + `BLUR (GFPGAN)`/`SHARP` tags), `FaceScanLoader.tsx` (`SCRFD + YOLOv8-N` & `GFPGAN + AdaFace` stages), and `RescanStatusBanner.tsx` (`Start Rescan Now` + live progress).
- **Large-Case Scalability:** `InvestigationDetailPage.tsx` collapsible `PRIORITY WATCHLIST ALERT` banner, subject search/filter pills, and `48`-card lazy pagination; `PersonsPage.tsx` uniform `4/5` cards with 3-line bio clamp.
- **Stability Fixes:** `MediaViewerModal.tsx` non-passive wheel zoom, `LiveCameraPanel.tsx` exponential error backoff, `LoginPage.tsx` `.anim-auth-ring`, and `prefers-reduced-motion` support.

See [SYSTEM_PIPELINES_AND_STRUCTURE.txt](SYSTEM_PIPELINES_AND_STRUCTURE.txt) for the full file inventory and all 12 step-by-step pipelines.
