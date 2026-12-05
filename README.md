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
- **Live Settings & Full Reset:**
  - Tune detection, NMS, matching, and video FPS thresholds live in `/settings`, or wipe the full database to start fresh.

---

## Architecture & Technology Stack

- **Backend (`src/`):** Rust (`Axum`, `Tokio`, `sqlx`)
- **Neural Networks (`src/ml/`):**
  - **Detection:** SCRFD-10GF (`det_10g.onnx`) + EXIF auto-orientation + `CatmullRom` resampling + 2×2 tiled fallback for large group photos.
  - **Alignment & Quality:** 5-point Umeyama `112×112` similarity transform, Laplacian blur variance, frontal symmetry scoring, and mild unsharp-masking for blurry faces.
  - **Embeddings:** ArcFace ResNet-100 (`glintr100.onnx` from `antelopev2`, or `w600k_r50.onnx`) with Horizontal-Flip Test-Time Augmentation (TTA).
- **Video Pipeline (`src/video/`):** FFmpeg streaming frame extraction + sharpest-frame track selection.
- **Databases (`src/db/`):**
  - **PostgreSQL 16 + PgBouncer:** Relational metadata & `FOR UPDATE SKIP LOCKED` async job queue (`MAX_CLIENT_CONN=1000`).
  - **Qdrant:** HNSW index (`m=16`, `ef_construct=128`) with **Int8 Scalar Quantization** for 512-D embeddings.
- **Frontend (`frontend/`):** React 18, TypeScript, Vite, React Router, Nginx (HTTP + HTTPS).

### Current Scope & Limitations
- Configured for **CPU inference** via ONNX Runtime (`ort`) with no GPU/CUDA required.
- Multi-user separation uses the `X-User-Id` request header rather than full password/JWT authentication (intended for local, LAN, or behind-proxy deployments).

---

## Option 1: Run With Docker (Recommended — One Command)

### 1. Place ONNX Models in `./models/`
Download `det_10g.onnx` (from InsightFace `buffalo_l`) and `glintr100.onnx` (from InsightFace `antelopev2`) into `/home/purn/face/models/`.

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
# Ensure DATABASE_URL, QDRANT_URL, and EMBEDDER_MODEL_PATH=./models/glintr100.onnx match your setup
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
├── Dockerfile                 # Multi-stage CPU Rust backend + FFmpeg
├── docker-compose.yml         # Postgres, PgBouncer, Qdrant, Redis, Backend, Frontend
├── migrations/                # SQL schemas (auto-applied & auto-migrated)
├── models/                    # det_10g.onnx & glintr100.onnx / w600k_r50.onnx
├── src/
│   ├── api/                   # Axum REST endpoints (media, persons, search, admin/settings)
│   ├── config/                # Typed environment configuration
│   ├── db/                    # PostgreSQL & Qdrant repositories
│   ├── ml/                    # SCRFD detector, Umeyama aligner, ArcFace TTA, EXIF, quality
│   ├── storage/               # Media, face crop, staging, and video frame storage
│   ├── video/                 # FFmpeg streaming frame extraction & best-frame tracking
│   └── worker/                # Concurrent Tokio background job pool
└── frontend/                  # React + Vite + TypeScript multi-page UI + Nginx HTTPS
```

---

## About Me

**Purn Vadodariya** *(He/Him)*  
**Systems Architect & Backend Design Engineer**

- **Email:** [purn872008@gmail.com](mailto:purn872008@gmail.com)
- **LinkedIn:** [www.linkedin.com/in/purn-vadodariya](https://www.linkedin.com/in/purn-vadodariya)

---

## Software Details & License

- **Software Name:** `Markush_Vision`
- **Version:** `0.1.0`
- **Developer:** Purn Vadodariya ([purn872008@gmail.com](mailto:purn872008@gmail.com))
- **Repository:** [https://github.com/purn9954/Markush_Vision](https://github.com/purn9954/Markush_Vision)
- **License:** Proprietary — All Rights Reserved. See [`LICENSE`](LICENSE) for full terms.

> **Notice:** `Markush_Vision` is **not open source software** and **not public domain**. Copyright (c) 2026 Purn Vadodariya. All rights reserved.
