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

## 3. Dataset Ingestion & Evaluation (`scripts/`)
- `scripts/evaluate_fmr_fnmr.py`: Parallel FMR/FNMR benchmark runner comparing `ArcFace` vs `AdaFace` across `11,500` labeled face pairs.
- `scripts/process_datasets.py` & `scripts/extract_data.sh`: Dataset preprocessing and archive extraction helpers.

## 4. Unified Dark-Mode Frontend (`frontend/src/`)
- **Pipeline-Aware UI:** `FaceDetectionOverlay.tsx` (`person_bbox` dashed boxes + `BLUR (GFPGAN)`/`SHARP` tags), `FaceScanLoader.tsx` (`SCRFD + YOLOv8-N` & `GFPGAN + AdaFace` stages), and `RescanStatusBanner.tsx` (`Start Rescan Now` + live progress).
- **Large-Case Scalability:** `InvestigationDetailPage.tsx` collapsible `PRIORITY WATCHLIST ALERT` banner, subject search/filter pills, and `48`-card lazy pagination; `PersonsPage.tsx` uniform `4/5` cards with 3-line bio clamp.
- **Stability Fixes:** `MediaViewerModal.tsx` non-passive wheel zoom and broken-image fallback, `LiveCameraPanel.tsx` exponential error backoff, `LoginPage.tsx` `.anim-auth-ring`, `RescanStatusBanner.tsx` interval ref fix, `RelationshipGraph.tsx` 150-node cap + responsive theme vars, and `prefers-reduced-motion` support.

## 5. Scale, Passive Anti-Spoofing & Security Hardening
- **Passive Face Anti-Spoofing (`src/ml/liveness.rs`, `minifasnetv2.onnx`):**
  - Added `LivenessDetector` (`[B, 3, 80, 80]` 2.7× BGR crop, softmax live score) enforcing `avg_liveness >= 0.50` on Admin Face Login (`src/api/auth.rs`) and exposing `liveness_score` in live face search (`src/api/search.rs`).
- **Whole-Body Person Re-Identification (`src/ml/body_reid.rs`, `osnet_x0_25_msmt17.onnx`):**
  - Added optional OSNet body Re-ID embedder (`[B, 3, 256, 128]`) paired with `yolov8n.onnx` for video track continuity.
- **Database Scale & Keyset Cursor Pagination (`migrations/019_pg_trgm_and_indexes.sql`, `020_processing_jobs_indexes.sql`):**
  - Added PostgreSQL `pg_trgm` GIN indexes for fast person search, `processing_jobs` partial/composite indexes, and keyset cursor pagination (`list_persons_cursor`, `list_media_cursor`) alongside `@tanstack/react-virtual` frontend grids.
- **OSINT & Auth Hardening:**
  - Hardened `validate_public_url` / `validate_public_url_dns` against IPv4-mapped IPv6 (`::ffff:127.0.0.1`) and DNS rebinding, added 60s Python subprocess timeouts (`kill_on_drop`), fixed `live_search.py` future cancellation and `verification.py` confidence bands.
  - Switched auth rate limiting to `ConnectInfo<SocketAddr>` (`src/main.rs`, `src/api/auth.rs`), added watchlist ownership checks in `remove_watchlist_member`, export path-traversal validation, persistent `runtime_settings.json`, and 1s health TCP timeout.
- **CCTV Reliability & Tuning (`src/cctv/mod.rs`):**
  - Added 10s RTSP read timeout, periodic `is_active` re-checks, 30s TTL watchlist caching, empty-watchlist guard, configurable `cctv_match_threshold` (default `0.60` in Settings UI), `MAX_ACTIVE_CAMERAS` cap, exact `snapshot_jpeg_b64` alert frames, and 30-day `cctv_sightings` retention cleanup.

See [SYSTEM_PIPELINES_AND_STRUCTURE.txt](SYSTEM_PIPELINES_AND_STRUCTURE.txt) for the full file inventory and all 12 step-by-step pipelines.

