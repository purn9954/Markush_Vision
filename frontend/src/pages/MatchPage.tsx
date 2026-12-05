import { DragEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { SearchFaceResult, searchByFace, storageUrl } from "../api";
import { FaceScanLoader } from "../components/FaceScanLoader";
import { LiveCameraPanel } from "../components/LiveCameraPanel";
import { useUi } from "../components/ToastContext";

interface MatchItemResult {
  id: string;
  filename: string;
  previewUrl: string;
  faces: SearchFaceResult[];
  error?: string;
}

function QueryFaceCrop({ src, bbox }: { src: string; bbox: [number, number, number, number] }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const img = new Image();
    img.src = src;
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const [x1, y1, x2, y2] = bbox;
      const w = Math.max(1, x2 - x1);
      const h = Math.max(1, y2 - y1);
      const padX = w * 0.12;
      const padY = h * 0.12;
      const sx = Math.max(0, x1 - padX);
      const sy = Math.max(0, y1 - padY);
      const sw = Math.min(img.naturalWidth - sx, w + padX * 2);
      const sh = Math.min(img.naturalHeight - sy, h + padY * 2);

      canvas.width = 72;
      canvas.height = 72;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 72, 72);
    };
  }, [src, bbox]);

  return (
    <canvas
      ref={canvasRef}
      width={72}
      height={72}
      style={{
        width: 68,
        height: 68,
        borderRadius: 10,
        objectFit: "cover",
        border: "1px solid var(--border-strong)",
        background: "#0b101b",
      }}
    />
  );
}

function SimilarityRing({ score }: { score: number }) {
  const pct = Math.min(100, Math.max(0, Math.round(score * 100)));
  const r = 19;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - pct / 100);
  const stroke = pct >= 60 ? "#22c55e" : pct >= 45 ? "#3b82f6" : "#f59e0b";

  return (
    <div className="sim-ring" title={`Similarity ${pct}%`}>
      <svg width="48" height="48" viewBox="0 0 48 48">
        <circle
          cx="24"
          cy="24"
          r={r}
          fill="none"
          stroke="rgba(148, 163, 184, 0.18)"
          strokeWidth="4"
        />
        <circle
          cx="24"
          cy="24"
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          transform="rotate(-90 24 24)"
        />
      </svg>
      <div className="sim-ring-text">{pct}%</div>
    </div>
  );
}

export function MatchPage({ userId }: { userId: string }) {
  const { notify, setGlobalLoading } = useUi();
  const [dragActive, setDragActive] = useState(false);
  const [matching, setMatching] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [activePreview, setActivePreview] = useState<string | null>(null);
  const [items, setItems] = useState<MatchItemResult[]>([]);
  const [imgDims, setImgDims] = useState<Record<string, { w: number; h: number }>>({});
  const [activeFace, setActiveFace] = useState<{ itemId: string; faceIdx: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) {
      notify("Please select valid image files", "err");
      return;
    }

    setMatching(true);
    setGlobalLoading(true);
    setError(null);
    setItems([]);
    setActiveFace(null);
    setProgress({ done: 0, total: files.length });
    setActivePreview(URL.createObjectURL(files[0]));

    const results: MatchItemResult[] = new Array(files.length);
    let cursor = 0;
    const concurrency = Math.min(4, files.length);

    async function worker() {
      while (true) {
        const idx = cursor++;
        if (idx >= files.length) break;
        const file = files[idx];
        const previewUrl = URL.createObjectURL(file);
        setActivePreview(previewUrl);

        try {
          const res = await searchByFace(userId, file);
          results[idx] = {
            id: `${idx}-${file.name}`,
            filename: file.name,
            previewUrl,
            faces: res.faces,
          };
        } catch (err) {
          results[idx] = {
            id: `${idx}-${file.name}`,
            filename: file.name,
            previewUrl,
            faces: [],
            error: (err as Error).message,
          };
        }

        setProgress((prev) => ({ ...prev, done: prev.done + 1 }));
      }
    }

    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      setItems(results);
      const totalFaces = results.reduce((sum, r) => sum + r.faces.length, 0);
      notify(`Matched ${files.length} image(s) · ${totalFaces} face(s) detected`, "ok");
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setMatching(false);
      setGlobalLoading(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragActive(false);
    void handleFiles(e.dataTransfer.files);
  }

  const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Face Match (Multi-Image)</h2>
      <p style={{ color: "var(--muted)", marginTop: -6 }}>
        Select or drag &amp; drop any number of photos at once to detect all faces and compare them
        side-by-side against your Qdrant vector index.
      </p>

      {error && <div className="error-banner">{error}</div>}

      <LiveCameraPanel userId={userId} mode="match" />

      <div className="card">
        <label
          className={`dropzone ${dragActive ? "drag-active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
        >
          <input
            type="file"
            accept="image/*"
            multiple
            style={{ display: "none" }}
            onChange={(e) => void handleFiles(e.target.files)}
            disabled={matching}
          />
          <div style={{ fontSize: "1.05rem", fontWeight: 700 }}>
            {matching
              ? `Matching ${progress.done} / ${progress.total} images...`
              : dragActive
              ? "Drop photos here to match"
              : "Drag & drop or click to select 1 or more photos to match"}
          </div>
          <div style={{ color: "var(--muted)", marginTop: 6, fontSize: "0.85rem" }}>
            Supports selecting multiple images at once
          </div>
        </label>

        {matching && progress.total > 1 && (
          <div style={{ marginTop: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.82rem", marginBottom: 6 }}>
              <span>Batch Progress</span>
              <span>
                {progress.done} / {progress.total} ({pct}%)
              </span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}
      </div>

      {matching && <FaceScanLoader previewUrl={activePreview} mode="match" />}

      {!matching &&
        items.map((item) => {
          const dims = imgDims[item.id];
          const selectedFaceIdx =
            activeFace && activeFace.itemId === item.id ? activeFace.faceIdx : null;

          return (
            <div key={item.id} className="card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 12,
                }}
              >
                <div>
                  <h3 style={{ margin: 0 }}>{item.filename}</h3>
                  <div style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: 2 }}>
                    {item.error
                      ? item.error
                      : `${item.faces.length} face(s) detected — click any box to filter`}
                  </div>
                </div>
                {selectedFaceIdx !== null && (
                  <button className="btn btn-secondary" onClick={() => setActiveFace(null)}>
                    Show All Faces
                  </button>
                )}
              </div>

              <div style={{ marginBottom: 16 }}>
                <div className="bbox-container">
                  <img
                    src={item.previewUrl}
                    alt={item.filename}
                    onLoad={(e) => {
                      const w = e.currentTarget.naturalWidth;
                      const h = e.currentTarget.naturalHeight;
                      setImgDims((prev) => ({ ...prev, [item.id]: { w, h } }));
                    }}
                  />
                  {dims &&
                    item.faces.map((face, idx) => {
                      const [x1, y1, x2, y2] = face.bbox;
                      const left = `${(x1 / dims.w) * 100}%`;
                      const top = `${(y1 / dims.h) * 100}%`;
                      const width = `${((x2 - x1) / dims.w) * 100}%`;
                      const height = `${((y2 - y1) / dims.h) * 100}%`;
                      const isActive = selectedFaceIdx === idx;
                      return (
                        <div
                          key={idx}
                          className={`bbox-rect ${isActive ? "active" : ""}`}
                          style={{ left, top, width, height }}
                          onClick={() =>
                            setActiveFace(
                              isActive ? null : { itemId: item.id, faceIdx: idx }
                            )
                          }
                          title={`Face #${idx + 1} (${(face.det_confidence * 100).toFixed(0)}%)`}
                        >
                          <span className="bbox-label">#{idx + 1}</span>
                        </div>
                      );
                    })}
                </div>
              </div>

              {item.faces.map((face, idx) => {
                if (selectedFaceIdx !== null && selectedFaceIdx !== idx) return null;
                return (
                  <div
                    key={idx}
                    style={{ padding: "12px 0", borderTop: "1px solid var(--border)" }}
                  >
                    <div style={{ fontWeight: 600, marginBottom: 10 }}>
                      Face #{idx + 1} · Detection Confidence {(face.det_confidence * 100).toFixed(1)}%
                    </div>
                    {face.matches.length === 0 ? (
                      <div style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                        No matching person profile found above similarity threshold.
                      </div>
                    ) : (
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))", gap: 12 }}>
                        {face.matches.map((m) => (
                          <Link
                            key={m.person.id}
                            to={`/persons/${m.person.id}`}
                            className="person-card"
                            style={{ padding: 12, display: "flex", alignItems: "center", gap: 12 }}
                          >
                            <QueryFaceCrop src={item.previewUrl} bbox={face.bbox} />
                            <SimilarityRing score={m.similarity} />
                            {m.person.primary_face_path ? (
                              <img
                                src={storageUrl(m.person.primary_face_path)}
                                alt={m.person.name ?? "Match"}
                                style={{
                                  width: 68,
                                  height: 68,
                                  borderRadius: 10,
                                  objectFit: "cover",
                                  border: "1px solid var(--border-strong)",
                                }}
                              />
                            ) : (
                              <div
                                className="person-placeholder"
                                style={{ width: 68, height: 68, borderRadius: 10, fontSize: "0.7rem" }}
                              >
                                N/A
                              </div>
                            )}
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="person-name">{m.person.name ?? "Unnamed Person"}</div>
                              <div className="person-sub">{m.person.face_count} appearances</div>
                            </div>
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
    </div>
  );
}
