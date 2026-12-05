# Neural Network Models (InsightFace ONNX)

Place the following two ONNX models in this `models/` directory before starting the backend:

1. **`det_10g.onnx`** — **SCRFD-10GF** (Face Detection + 5-Point Facial Landmarks)
   - Input: `[1, 3, 640, 640]` RGB float32 normalized `(pixel - 127.5) / 128.0`
   - Outputs: multi-scale scores, bounding box distances, and 5-point landmarks (strides 8, 16, 32)
2. **`w600k_r50.onnx`** (Default) **or `glintr100.onnx`** (Recommended Upgrade for Age & Blur)
   - **Default:** `w600k_r50.onnx` (ArcFace ResNet-50 from `buffalo_l`)
   - **Recommended Upgrade:** `glintr100.onnx` (ArcFace ResNet-100 trained on Glint360K from InsightFace `antelopev2`). It uses the exact same `[1, 3, 112, 112]` input and `[1, 512]` output, and is significantly stronger on **aged faces** and **blurry/low-resolution faces**.
   - To use `glintr100.onnx`, place it in `models/glintr100.onnx` and set `EMBEDDER_MODEL_PATH=./models/glintr100.onnx` in `.env`.
