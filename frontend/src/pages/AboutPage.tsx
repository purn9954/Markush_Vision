export function AboutPage() {
  return (
    <div>
      <div className="card" style={{ borderColor: "rgba(59, 130, 246, 0.45)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 16, alignItems: "center" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "1.55rem", display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ color: "var(--accent)" }}>◈</span> About Markush_Vision
            </h2>
            <p style={{ color: "var(--muted)", margin: "6px 0 0", maxWidth: 740, lineHeight: 1.55 }}>
              <strong>Markush_Vision</strong> is a self-hosted, CPU-ready AI face detection, recognition,
              and person-profiling platform built with Rust, PostgreSQL, Qdrant, and React—supporting
              images, videos, server-side folder imports, and live mobile/laptop cameras.
            </p>
          </div>
          <span className="badge completed" style={{ fontSize: "0.82rem", padding: "6px 12px" }}>
            Rust + Deep Learning + Qdrant
          </span>
        </div>
      </div>

      {/* Architect & Engineer Profile */}
      <div
        className="card"
        style={{
          background:
            "linear-gradient(135deg, rgba(59, 130, 246, 0.14), rgba(139, 92, 246, 0.12))",
          borderColor: "rgba(139, 92, 246, 0.4)",
        }}
      >
        <div style={{ fontSize: "0.78rem", color: "#93c5fd", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em" }}>
          Project Creator &amp; Lead Engineer
        </div>
        <h3 style={{ margin: "6px 0 4px", fontSize: "1.3rem" }}>
          Purn Vadodariya <span style={{ color: "var(--muted)", fontSize: "0.9rem", fontWeight: 500 }}>(He/Him)</span>
        </h3>
        <div style={{ color: "var(--text)", fontWeight: 600, marginBottom: 12 }}>
          Systems Architect &amp; Backend Design Engineer
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <a
            href="mailto:purn872008@gmail.com"
            className="btn btn-secondary"
            style={{ fontSize: "0.85rem" }}
          >
            ✉ purn872008@gmail.com
          </a>
          <a
            href="https://www.linkedin.com/in/purn-vadodariya"
            target="_blank"
            rel="noopener noreferrer"
            className="btn"
            style={{ fontSize: "0.85rem" }}
          >
            in LinkedIn: /in/purn-vadodariya
          </a>
        </div>
      </div>

      {/* What It Does */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>What Markush_Vision Does</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 12, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>1. Auto-Detect &amp; Profile</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Upload photos, videos, or import 7,000+ images from a server folder. Every face is
              automatically detected, matched to an existing person, or grouped into a new profile.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 12, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>2. Review &amp; Select Faces</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Preview all detected faces in an uploaded photo before saving—keep only the people you
              want and automatically discard the rest.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 12, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>3. Past History &amp; Linking</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Document each person&apos;s name, location, occupation, tags, and past details. Drag &amp;
              drop or link duplicate profiles by ID so future uploads treat them as the same person.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 12, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>4. Multi-Image &amp; Live Camera Match</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Match one or many photos at once, or use your laptop/phone camera over HTTPS Wi-Fi for
              real-time multi-face bounding boxes and identity lookup.
            </div>
          </div>
        </div>
      </div>

      {/* How It Works (Pipeline) */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>How the AI Pipeline Works</h3>
        <ol style={{ margin: 0, paddingLeft: 20, color: "var(--muted)", lineHeight: 1.8, fontSize: "0.9rem" }}>
          <li>
            <strong style={{ color: "var(--text)" }}>Ingestion &amp; EXIF Orientation:</strong>{" "}
            Images/videos are queued in PostgreSQL (or streamed frame-by-frame via FFmpeg) and
            automatically rotated upright using JPEG EXIF metadata.
          </li>
          <li>
            <strong style={{ color: "var(--text)" }}>SCRFD Detection + 2×2 Tiled Fallback:</strong>{" "}
            <code>det_10g.onnx</code> locates faces and 5 facial landmarks (eyes, nose, mouth corners)
            using CatmullRom resampling, with a 2×2 overlapping tile fallback for large group photos.
          </li>
          <li>
            <strong style={{ color: "var(--text)" }}>Umeyama 112×112 Alignment &amp; Quality Scoring:</strong>{" "}
            Each face is warped via a 2D similarity transform to canonical ArcFace coordinates,
            scored for sharpness (Laplacian variance) and frontal symmetry, and mildly sharpened if blurry.
          </li>
          <li>
            <strong style={{ color: "var(--text)" }}>ArcFace 512-D Embedding (Flip-TTA):</strong>{" "}
            <code>glintr100.onnx</code> (ResNet-100) computes embeddings on both the original and
            horizontally flipped face, averaging and L2-normalizing them for stronger age &amp; blur resilience.
          </li>
          <li>
            <strong style={{ color: "var(--text)" }}>Qdrant Vector Search &amp; Profile Assignment:</strong>{" "}
            Cosine similarity search against Int8-quantized HNSW vectors in Qdrant matches an existing
            person or creates a brand-new Person profile automatically.
          </li>
        </ol>
      </div>

      {/* Technology Stack + Backend & Frontend Design */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 18 }}>
        <div className="card" style={{ marginBottom: 0 }}>
          <h3 style={{ marginTop: 0 }}>Backend Design (Rust)</h3>
          <ul style={{ margin: 0, paddingLeft: 18, color: "var(--muted)", lineHeight: 1.75, fontSize: "0.88rem" }}>
            <li><strong>API Server:</strong> Rust + <code>Axum</code> + <code>Tokio</code> async runtime</li>
            <li><strong>ML Inference:</strong> <code>ort</code> (ONNX Runtime CPU) running SCRFD &amp; ArcFace</li>
            <li><strong>Video Engine:</strong> <code>FFmpeg</code> streaming frame extraction + sharpest-frame track selection</li>
            <li><strong>Relational DB:</strong> <code>PostgreSQL 16</code> + <code>PgBouncer</code> transaction pooling</li>
            <li><strong>Vector DB:</strong> <code>Qdrant</code> HNSW + Int8 Scalar Quantization (512-D vectors)</li>
            <li><strong>Async Workers:</strong> Multi-worker <code>FOR UPDATE SKIP LOCKED</code> queue in <code>src/worker/</code></li>
          </ul>
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <h3 style={{ marginTop: 0 }}>Frontend Design (React)</h3>
          <ul style={{ margin: 0, paddingLeft: 18, color: "var(--muted)", lineHeight: 1.75, fontSize: "0.88rem" }}>
            <li><strong>Stack:</strong> <code>React 18</code> + <code>TypeScript</code> + <code>Vite</code> + <code>React Router</code></li>
            <li><strong>Multi-Page UI:</strong> Dashboard, Add Face, Face Match, User Search, Person Data, Media Gallery, Settings, About</li>
            <li><strong>Visual Tools:</strong> Interactive bounding-box face maps, side-by-side similarity rings, zoom/pan lightbox</li>
            <li><strong>Bulk Controls:</strong> Drag-and-drop profile merging, floating multi-select bars, live worker throughput banner</li>
            <li><strong>Mobile LAN HTTPS:</strong> Nginx + self-signed TLS proxy enabling phone live camera over Wi-Fi</li>
          </ul>
        </div>
      </div>

      {/* How Easy It Is to Use */}
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>How Easy It Is to Use</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12, fontSize: "0.86rem", color: "var(--muted)" }}>
          <div>
            <strong style={{ color: "var(--text)" }}>Step 1 — Start Everything:</strong>
            <div style={{ marginTop: 4 }}>Run <code>sudo docker compose up -d --build</code> once on your machine.</div>
          </div>
          <div>
            <strong style={{ color: "var(--text)" }}>Step 2 — Add Faces:</strong>
            <div style={{ marginTop: 4 }}>Upload photos/videos, import a 7,000+ image folder, or use Live Camera.</div>
          </div>
          <div>
            <strong style={{ color: "var(--text)" }}>Step 3 — Manage Profiles:</strong>
            <div style={{ marginTop: 4 }}>Open <strong>Person Data &amp; Past</strong> to name people, add history, or drag-merge duplicates.</div>
          </div>
          <div>
            <strong style={{ color: "var(--text)" }}>Step 4 — Match Anytime:</strong>
            <div style={{ marginTop: 4 }}>Use <strong>Face Match</strong> with multiple photos or your phone camera in real time.</div>
          </div>
        </div>
      </div>
    </div>
  );
}

