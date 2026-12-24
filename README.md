# ◈ Markush_Vision — AI Face Detection, Recognition & Person Profiling

**Markush_Vision** is a self-hosted, CPU-ready **Rust + React** platform for detecting faces in images, videos, local server folders, and live phone/laptop cameras—storing 512-D face embeddings in Qdrant and person profiles in PostgreSQL.

---

## Key Features

- **Multi-Source Ingestion:**
  - **Browser Upload (Review & Select Mode):** Detects all faces in uploaded photos and lets you choose which faces to save to the database while discarding unselected faces.
  - **Server Folder Bulk Import:** Recursively scans and bulk-queues **7,000+ images/videos** in `< 1s` with a live overall progress bar.
  - **Video Processing:** Streams frames via FFmpeg and saves the sharpest appearance per person along with the **exact video frame snapshot, bounding box, and `MM:SS.ss` timecode**.
  - **Live Camera (Laptop & Phone over Wi-Fi HTTPS):** Real-time multi-face bounding boxes in both **Add Face** (capture & select on stop) and **Face Match** (live identity lookup with Back/Front camera toggle).
- **Person Profiles & Human Past Details:**
  - Auto-creates person profiles (with optional manual creation).
  - Document each person's **name, location, occupation, tags, and past history/bio**.
  - **Drag-and-drop profile merging** on `/persons` and **Link by ID** (treated as the same person across Qdrant vectors and future uploads).
  - **On-Demand "Find Possible Duplicates"** button to merge borderline matches (`35%–48%` similarity).
  - **AI Quality Badges (`Sharp` / `Blurry`)**, face sorting, and manual **Set as Primary Avatar**.
- **Multi-Image Face Match & Media Gallery:**
  - Match multiple photos simultaneously with interactive bounding boxes and circular similarity gauges.
  - Browse, filter, view (with zoom/pan lightbox & `←`/`→` arrow keys), re-process, or bulk delete media in `/media`.
  - **Live RTSP Surveillance & WebSocket Alerts:** 2 FPS FFmpeg RTSP stream decoding with watchlist-filtered matching and real-time `/api/v1/ws` alerts.
- **OSINT Web Intelligence Suite (`python_osint/`):**
  - 19 OSINT tools, username/name `permutator.py` (case, spacing, separator combinations), multi-engine consensus, EXIF extraction, reverse-image verification, and SSRF-safe URL validation.
- **Investigation Case Workspaces & Datasets:**
  - Group unmatched faces into Unknown Subject Clusters, manage case notes/documents/diagrams, export Case PDFs, and bulk-ingest curated datasets with AdaFace deduplication.
- **Admin Security & Multi-Frame Face Login:**
  - Session-cookie password auth + multi-frame (`>= 2`) live face verification with inter-frame motion liveness check (`>= 0.60` AdaFace threshold).
- **Live Settings, Rescan & Full Reset:**
  - Tune detection, NMS, matching, and video FPS thresholds live in `/settings`, run 4× parallel Qdrant rescans (`only_stale=true`), recompute person centroids, or wipe the database cleanly.

---

## Architecture & Technology Stack

- **Backend (`src/`):** Rust (`Axum`, `Tokio`, `sqlx`)
- **Neural Networks (`src/ml/`):**
  - **Face Detection:** SCRFD-10GF (`det_10g.onnx`) + EXIF auto-orientation + `CatmullRom` resampling + 2×2 tiled fallback for large group photos.
  - **Person Detection (Parallel):** YOLOv8-N (`yolov8n.onnx`, `[1, 3, 640, 640]` → `[1, 84, 8400]`) runs in parallel with SCRFD and associates faces to whole-body `person_bbox` via center containment.
  - **Alignment & Blur-Gated Restoration:** 5-point Umeyama `112×112` similarity transform, Laplacian blur scoring (`<45.0`), and blur-gated GFPGAN v1.4 (`gfpgan.onnx`, `512×512`) restoration with an AdaFace identity-drift check (`>= 0.45`).
  - **Embeddings & Anti-Spoofing:** AdaFace (`adaface.onnx`, BGR, 512-D) with Horizontal-Flip Test-Time Augmentation (TTA), calibrated `FACE_MATCH_THRESHOLD=0.36`, optional OSNet body Re-ID (`osnet_x0_25_msmt17.onnx`), and MiniFASNetV2 (`minifasnetv2.onnx`) passive anti-spoofing.
- **Video Pipeline (`src/video/`):** FFmpeg streaming `image2pipe` MJPEG + IoU/cosine track grouping + top-3 sharpest `track_mean_embedding()`.
- **Databases (`src/db/`):**
  - **PostgreSQL 16 + PgBouncer:** Relational metadata, `faces.model_version` tracking, and `FOR UPDATE SKIP LOCKED` async job queue (`MAX_CLIENT_CONN=1000`).
  - **Qdrant:** HNSW index (`m=16`, `ef_construct=128`) with **Int8 Scalar Quantization** for 512-D face vectors and quality-weighted person centroids.
- **Frontend (`frontend/`):** React 18, TypeScript, Vite, React Router, unified Dark-Mode UI, Nginx (HTTP + HTTPS).

### Current Scope & Notes
- Configured for **CPU inference** via ONNX Runtime (`ort`) with no GPU/CUDA required.
- Multi-tenant workspace separation uses `X-User-Id` behind Admin session authentication (password + optional multi-frame face liveness).

---

## Option 1: Run With Docker (Recommended — One Command)

### 1. Place ONNX Models in `./models/`
Place `det_10g.onnx`, `adaface.onnx`, and optional `gfpgan.onnx` / `yolov8n.onnx` / `osnet_x0_25_msmt17.onnx` / `minifasnetv2.onnx` into `/home/purn/face/models/` (see `models/README.md`).

### 2. Start the Entire Stack
```bash
cd /home/purn/face
sudo docker compose up -d --build
```

### 3. Access the App
- **Laptop:** `http://localhost:3000` (or `https://localhost:3443`)
- **Phone (same Wi-Fi, with Live Camera):** `https://<LAPTOP_LAN_IP>:3443` *(accept the self-signed certificate once via Advanced → Proceed)*

Check logs anytime:
```bash
sudo docker compose logs -f backend
```

---

## Option 2: Run Without Docker (Local Development)

### Prerequisites
- **Rust** (`rustup`), **Node.js 20+**, **FFmpeg**, **PostgreSQL 16**, and **Qdrant** (running on ports `5433` and `6334`, or matching your `.env`).

### 1. Configure Environment
```bash
cd /home/purn/face
cp .env.example .env
# Ensure DATABASE_URL, QDRANT_URL, and EMBEDDER_MODEL_PATH=./models/adaface.onnx match your setup
```

### 2. Start Databases Only (if using Docker just for DBs)
```bash
sudo docker compose up -d postgres pgbouncer qdrant redis
```

### 3. Start the Rust Backend
```bash
cd /home/purn/face
cargo test
cargo run --release
```
*(API listens on `http://0.0.0.0:8080`.)*

### 4. Start the React Frontend
```bash
cd /home/purn/face/frontend
npm install
npm run dev
```
*(Frontend listens on `https://localhost:3000` and proxies `/api` and `/storage` to `127.0.0.1:8080`.)*

---

## Project Structure

```
face/
├── Dockerfile                        # Multi-stage CPU Rust backend + FFmpeg
├── docker-compose.yml                # Postgres, PgBouncer, Qdrant, Redis, Backend, Frontend
├── CHANGELOG_UPGRADES.md             # Summary of AdaFace, GFPGAN, YOLOv8-N, OSINT & UI upgrades
├── SYSTEM_PIPELINES_AND_STRUCTURE.txt# Full file inventory and 12 verified process pipelines
├── migrations/                       # SQL schemas (001..017, auto-applied)
├── models/                           # det_10g.onnx, adaface.onnx, gfpgan.onnx, yolov8n.onnx
├── python_osint/                     # OSINT connectors, permutator, EXIF, reverse-image, tests
├── scripts/                          # FMR/FNMR evaluator & dataset preprocessing helpers
├── src/
│   ├── api/                          # Axum REST & WS endpoints (auth, media, persons, search, cctv, osint, admin)
│   ├── cctv/                         # RTSP FFmpeg stream manager & watchlist alerts
│   ├── config/                       # Typed environment configuration
│   ├── db/                           # PostgreSQL & Qdrant repositories
│   ├── ml/                           # SCRFD, YOLOv8-N, Umeyama aligner, GFPGAN, AdaFace TTA, EXIF, quality
│   ├── osint/                        # SSRF-safe URL validation & Python OSINT runner
│   ├── storage/                      # Media, face crop, staging, and video frame storage
│   ├── video/                        # FFmpeg streaming MJPEG & IoU/cosine best-frame tracking
│   └── worker/                       # Concurrent Tokio background job pool
└── frontend/                         # React + Vite + TypeScript Dark-Mode UI + Nginx HTTPS
```

---

## Team Member

### **Purn Vadodariya** *(He/Him)*
**Project Owner & Systems Architect**

- **Email:** [purn872008@gmail.com](mailto:purn872008@gmail.com)
- **LinkedIn:** [www.linkedin.com/in/purn-vadodariya](https://www.linkedin.com/in/purn-vadodariya)

**Role & Contributions (Planning, Architecture & Engineering Direction):**
- **System Planning & Architecture:** Planned and directed the overall `Markush_Vision` architecture across the `Axum` + `Tokio` API, `FOR UPDATE SKIP LOCKED` job queue, multi-frame face security flow, and Nginx HTTPS LAN deployment.
- **Deep Learning Pipeline Design:** Directed the ONNX Runtime (`ort`) pipeline upgrade combining parallel `SCRFD-10GF` (`det_10g.onnx`) + `YOLOv8-N` (`yolov8n.onnx`), 5-point Umeyama alignment, Laplacian blur quality gates, `GFPGAN` (`gfpgan.onnx`) restoration with identity-drift checks, and `AdaFace` (`adaface.onnx`, Flip-TTA) embeddings.
- **Vector Search & Migration Strategy:** Planned the PostgreSQL + PgBouncer + Qdrant HNSW architecture (Int8 quantization, quality-weighted person centroids, `model_version` tracking, and 4× parallel Qdrant rescan).
- **Video & Live RTSP Surveillance Design:** Defined the FFmpeg streaming MJPEG tracking flow, IoU/cosine sharpest-frame selection, and 2 FPS RTSP CCTV watchlist alerting workflow.
- **OSINT, Datasets & FMR/FNMR Benchmarking:** Directed the 19-tool `python_osint/` integration, curated and refined the investigation datasets, and ran `11,500`-pair ArcFace vs AdaFace FMR/FNMR evaluations (`scripts/evaluate_fmr_fnmr.py`).

---

## Software Details & License

- **Software Name:** `Markush_Vision`
- **Version:** `0.1.0`
- **Project Owner & Architect:** Purn Vadodariya ([purn872008@gmail.com](mailto:purn872008@gmail.com))
- **Implementation:** AI-assisted & collaborative engineering under the project owner's architecture and direction
- **Repository:** [https://github.com/purn9954/Markush_Vision](https://github.com/purn9954/Markush_Vision)
- **License:** Proprietary — All Rights Reserved. See [`LICENSE`](LICENSE) for full terms.

> **Notice:** `Markush_Vision` is **not open source software** and **not public domain**. Copyright (c) 2026 Purn Vadodariya. All rights reserved.
