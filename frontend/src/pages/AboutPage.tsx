import { useEffect, useState } from "react";
import { getStorageUsage, StorageUsageResponse } from "../api";

export function AboutPage({ userId = "user_1" }: { userId?: string }) {
  const [usage, setUsage] = useState<StorageUsageResponse | null>(null);

  useEffect(() => {
    getStorageUsage(userId)
      .then(setUsage)
      .catch(() => {});
  }, [userId]);

  return (
    <div className="archive-scope">
      <div className="card panel-accent">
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
      <div className="card panel-accent">
        <div className="mono" style={{ fontSize: "0.74rem", color: "var(--accent-bright)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em" }}>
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
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 250px), 1fr))", gap: 12 }}>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 6, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>1. Ingest, Auto-Detect &amp; Review</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Upload photos, videos, or import 7,000+ images from a server folder. Review and select
              detected face crops before indexing, or auto-assign to existing/new profiles.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 6, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>2. Face Match &amp; Live Camera Log</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Match photos/videos with interactive bounding boxes, similarity scores, and Watchlist alerts.
              Live phone/laptop camera accumulates detected faces one by one until cleared.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 6, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>3. 1:1 Verify &amp; Duplicate Detection</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Run direct side-by-side 1:1 facial verification without indexing, scan Qdrant for high-similarity
              duplicate profiles, and merge or link records with drag-and-drop.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 6, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>4. Investigation Case Workspace</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Group repeated unmatched faces into Unknown Subject Clusters, inspect video face tracks with
              live side dossiers, manage notes/docs/draggable diagrams, and export full Case PDFs.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 6, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>5. Dossiers, Wiki Sync &amp; Co-Appearances</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Structured profile facts, social/web links, attached files, Wikipedia &amp; web search sync,
              co-appearance associate discovery, and downloadable Person PDF dossiers.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 6, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>6. Live RTSP Surveillance &amp; OSINT Suite</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              2 FPS FFmpeg RTSP camera monitoring with watchlist WebSocket alerts, plus 19 OSINT tools,
              username permutator, multi-engine consensus, and reverse-image verification.
            </div>
          </div>
          <div style={{ background: "var(--surface-2)", padding: 14, borderRadius: 6, border: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>7. History, Jobs &amp; System Integrity</div>
            <div style={{ fontSize: "0.84rem", color: "var(--muted)", lineHeight: 1.5 }}>
              Save match snapshots to History, monitor background jobs in real time, audit storage usage,
              run 4× parallel Qdrant rescans, recompute centroids, and repair disk/DB mismatches.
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
            <strong style={{ color: "var(--text)" }}>Parallel SCRFD + YOLOv8-N Detection:</strong>{" "}
            <code>det_10g.onnx</code> locates faces and 5 facial landmarks (with 2×2 tiled crowd fallback) in parallel with{" "}
            <code>yolov8n.onnx</code> whole-body person detection, associating faces to person boxes via center containment.
          </li>
          <li>
            <strong style={{ color: "var(--text)" }}>Umeyama 112×112 Alignment &amp; Blur-Gated GFPGAN:</strong>{" "}
            Each face is warped via 5-point similarity transform to 112×112, scored for Laplacian sharpness (<code>&lt;45.0</code>)
            and symmetry, and blurry faces are restored via <code>gfpgan.onnx</code> (512×512) with an AdaFace drift check (<code>≥0.45</code>).
          </li>
          <li>
            <strong style={{ color: "var(--text)" }}>AdaFace 512-D Embedding (Flip-TTA):</strong>{" "}
            <code>adaface.onnx</code> (BGR) computes embeddings on both the original and horizontally flipped face,
            averaging and L2-normalizing them for stronger age, pose, and restoration resilience.
          </li>
          <li>
            <strong style={{ color: "var(--text)" }}>Qdrant Vector Search &amp; Centroids:</strong>{" "}
            Cosine similarity search (default threshold <code>0.36</code>) against Int8-quantized HNSW face vectors and
            person centroids in Qdrant, with 4× parallel Qdrant rescan &amp; <code>model_version</code> tracking.
          </li>
        </ol>
      </div>

      {/* Technology Stack + Backend & Frontend Design */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 18 }}>
        <div className="card" style={{ marginBottom: 0 }}>
          <h3 style={{ marginTop: 0 }}>Backend Design (Rust)</h3>
          <ul style={{ margin: 0, paddingLeft: 18, color: "var(--muted)", lineHeight: 1.75, fontSize: "0.88rem" }}>
            <li><strong>API Server:</strong> Rust + <code>Axum</code> + <code>Tokio</code> async runtime</li>
            <li><strong>ML Inference:</strong> <code>ort</code> (ONNX Runtime CPU) running SCRFD, AdaFace, GFPGAN &amp; YOLOv8-N</li>
            <li><strong>Video Engine:</strong> <code>FFmpeg</code> streaming frame extraction + IoU/cosine sharpest-frame track selection</li>
            <li><strong>Relational DB:</strong> <code>PostgreSQL</code> + <code>PgBouncer</code> transaction pooling</li>
            <li><strong>Vector DB:</strong> <code>Qdrant</code> HNSW + Int8 Scalar Quantization (512-D vectors + person centroids)</li>
            <li><strong>OSINT &amp; Auth:</strong> Python OSINT toolkit (19 tools + permutator) + multi-frame admin face login (<code>≥0.60</code>)</li>
            <li><strong>Async Workers:</strong> Multi-worker <code>FOR UPDATE SKIP LOCKED</code> queue in <code>src/worker/</code></li>
          </ul>
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <h3 style={{ marginTop: 0 }}>Frontend Design (React)</h3>
          <ul style={{ margin: 0, paddingLeft: 18, color: "var(--muted)", lineHeight: 1.75, fontSize: "0.88rem" }}>
            <li><strong>Stack:</strong> <code>React 18</code> + <code>TypeScript</code> + <code>Vite</code> + <code>React Router</code></li>
            <li><strong>Workstation Pages:</strong> Dashboard, Ingest &amp; Add Face, Face Match, 1:1 Verify, Subject Search, Person Profiles, Media Archive, Investigations, Live Surveillance, Web Intelligence &amp; OSINT, History, Background Jobs, Admin Security, Settings, System Info</li>
            <li><strong>Visual Tools:</strong> Interactive bounding-box face maps, video track overlay player, draggable investigation diagrams, PDF dossier &amp; case export, <code>Ctrl+K</code> command palette</li>
            <li><strong>State &amp; Controls:</strong> Persistent page state across navigation, drag-and-drop profile merging, watchlist alert banners, live camera session log</li>
            <li><strong>Mobile &amp; LAN HTTPS:</strong> Responsive phone layout + Nginx TLS proxy for phone live camera over Wi-Fi</li>
          </ul>
        </div>
      </div>

      {/* Storage Disk Usage Breakdown */}
      {usage && (
        <div className="card" style={{ marginTop: 18 }}>
          <h3 style={{ marginTop: 0 }}>Storage Disk Usage Breakdown</h3>
          <div className="mono" style={{ fontSize: "0.8rem", color: "var(--link)", marginBottom: 10 }}>
            TOTAL: {usage.total_files.toLocaleString()} FILES · {(usage.total_bytes / (1024 * 1024)).toFixed(2)} MB
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {usage.categories.map((cat) => {
              const pct = usage.total_bytes > 0 ? (cat.bytes / usage.total_bytes) * 100 : 0;
              return (
                <div
                  key={cat.key}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: "6px 12px",
                    fontSize: "0.82rem",
                  }}
                >
                  <div style={{ flex: "1 1 200px", minWidth: 0 }}>{cat.label}</div>
                  <div style={{ flex: "2 1 140px", minWidth: 100, height: 10, background: "var(--surface-alt)", border: "1px solid var(--border-strong)", borderRadius: 3, overflow: "hidden" }}>
                    <div style={{ width: `${pct}%`, height: "100%", background: "var(--link)" }} />
                  </div>
                  <div className="mono" style={{ flex: "0 0 auto", textAlign: "right", color: "var(--muted)" }}>
                    {cat.files} files · {(cat.bytes / (1024 * 1024)).toFixed(2)} MB
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* How Easy It Is to Use */}
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>How Easy It Is to Use</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))", gap: 12, fontSize: "0.86rem", color: "var(--muted)" }}>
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

