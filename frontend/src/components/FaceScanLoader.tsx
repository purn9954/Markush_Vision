import { useEffect, useState } from "react";

interface FaceScanLoaderProps {
  previewUrl?: string | null;
  mode: "detect" | "match";
}

const STAGES_DETECT = [
  "Uploading media to Rust backend...",
  "Running SCRFD CNN face & 5-point landmark detection...",
  "Warping faces to 112×112 canonical alignment...",
  "Computing 512-D ArcFace embeddings...",
  "Matching & indexing person profiles in Qdrant + PostgreSQL...",
];

const STAGES_MATCH = [
  "Decoding query image...",
  "Detecting faces with SCRFD CNN...",
  "Extracting 512-D ArcFace embeddings...",
  "Querying Qdrant HNSW vector index...",
];

export function FaceScanLoader({ previewUrl, mode }: FaceScanLoaderProps) {
  const stages = mode === "detect" ? STAGES_DETECT : STAGES_MATCH;
  const [stageIdx, setStageIdx] = useState(0);

  useEffect(() => {
    setStageIdx(0);
    const timer = setInterval(() => {
      setStageIdx((prev) => (prev + 1 < stages.length ? prev + 1 : prev));
    }, 900);
    return () => clearInterval(timer);
  }, [stages.length]);

  const pct = Math.min(95, Math.round(((stageIdx + 1) / stages.length) * 90));

  return (
    <div className="card" style={{ borderColor: "rgba(59, 130, 246, 0.45)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <div style={{ fontWeight: 700, fontSize: "0.95rem" }}>
          {mode === "detect" ? "AI Face Detection & Profiling" : "AI Face Matching Pipeline"}
        </div>
        <span className="badge processing">{pct}%</span>
      </div>

      <div className="progress-track" style={{ marginBottom: 10 }}>
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <div style={{ fontSize: "0.84rem", color: "#93c5fd", marginBottom: previewUrl ? 14 : 0 }}>
        {stages[stageIdx]}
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

