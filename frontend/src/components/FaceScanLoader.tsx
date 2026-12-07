import { useEffect, useState } from "react";

interface FaceScanLoaderProps {
  previewUrl?: string | null;
  mode: "detect" | "match";
}

const STAGES_DETECT = [
  { phase: "PHASE 1 · DECODE", text: "Uploading media & normalizing EXIF orientation..." },
  { phase: "PHASE 1 · DETECT", text: "Running SCRFD-10GF CNN face & 5-point landmark detection..." },
  { phase: "PHASE 2 · EMBED", text: "Warping 112×112 alignment & extracting 512-D ArcFace vector..." },
  { phase: "PHASE 3 · INDEX", text: "Upserting vector & profile metadata in Qdrant + PostgreSQL..." },
];

const STAGES_MATCH = [
  { phase: "PHASE 1 · DETECT", text: "Decoding media & running SCRFD-10GF face detection..." },
  { phase: "PHASE 2 · EMBED", text: "Aligning face crop & computing 512-D ArcFace embedding..." },
  { phase: "PHASE 3 · SEARCH", text: "Querying Qdrant HNSW vector index & ranking candidates..." },
];

export function FaceScanLoader({ previewUrl, mode }: FaceScanLoaderProps) {
  const stages = mode === "detect" ? STAGES_DETECT : STAGES_MATCH;
  const [stageIdx, setStageIdx] = useState(0);

  useEffect(() => {
    setStageIdx(0);
    const timer = setInterval(() => {
      setStageIdx((prev) => (prev + 1 < stages.length ? prev + 1 : prev));
    }, 850);
    return () => clearInterval(timer);
  }, [stages.length]);

  const pct = Math.min(95, Math.round(((stageIdx + 1) / stages.length) * 90));
  const current = stages[stageIdx];

  return (
    <div className="card panel-accent">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="badge processing">{current.phase}</span>
          <span style={{ fontWeight: 600, fontSize: "0.92rem" }}>
            {mode === "detect" ? "Biometric Detection & Indexing" : "Forensic Recognition Pipeline"}
          </span>
        </div>
        <span className="mono" style={{ fontSize: "0.8rem", color: "var(--accent)" }}>
          {pct}%
        </span>
      </div>

      <div className="progress-track" style={{ marginBottom: 10 }}>
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="mono" style={{ fontSize: "0.76rem", color: "var(--muted)", marginBottom: previewUrl ? 14 : 0 }}>
        {current.text}
      </div>

      {previewUrl && (
        <div className="scanner-box">
          <img src={previewUrl} alt="Scanning preview" />
          <div className="scanner-grid-overlay" />
          <div className="scanner-laser" />
        </div>
      )}
    </div>
  );
}
