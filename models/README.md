# Neural Network Models (InsightFace ONNX)

Place the following two ONNX models in this `models/` directory before starting the backend:

1. **`det_10g.onnx`** — **SCRFD-10GF** (Face Detection + 5-Point Facial Landmarks)
   - Input: `[1, 3, 640, 640]` RGB float32 normalized `(pixel - 127.5) / 128.0`
   - Outputs: multi-scale scores, bounding box distances, and 5-point landmarks (strides 8, 16, 32)
2. **`w600k_r50.onnx`** (Default) **or `glintr100.onnx`** (ArcFace ResNet-100) **or `adaface.onnx`** (Recommended for Restored/Degraded Faces)
   - **Default:** `w600k_r50.onnx` (ArcFace ResNet-50 from `buffalo_l`)
   - **ArcFace ResNet-100:** `glintr100.onnx` (Glint360K from InsightFace `antelopev2`). Uses `[1, 3, 112, 112]` RGB input and `[1, 512]` output.
   - **AdaFace (`adaface*.onnx`):** Place `adaface.onnx` in `models/` and set `EMBEDDER_MODEL_PATH=./models/adaface.onnx` in `.env` (BGR channel order is auto-detected when filename contains `adaface`, or override via `EMBEDDER_COLOR_ORDER=bgr|rgb`). After switching embedders, run **Rescan & Re-embed Qdrant** in Settings to migrate existing vectors.
3. **Optional `gfpgan.onnx`** — **GFPGAN Face Restorer** (Blur-Gated)
   - Place `gfpgan.onnx` in `models/` (or set `GFPGAN_MODEL_PATH`). Automatically restores blurry `112×112` aligned faces (upscaled to `512×512`) with an identity-drift cosine check (`>= 0.45`).
4. **Optional `yolov8n.onnx`** — **YOLOv8-N Whole-Body Person Detector** (Parallel)
   - Place `yolov8n.onnx` in `models/` (or set `PERSON_DETECTOR_MODEL_PATH`). Runs in parallel with SCRFD on full images.
