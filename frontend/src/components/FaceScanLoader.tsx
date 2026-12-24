import { useEffect, useState } from "react";

interface FaceScanLoaderProps {
  previewUrl?: string | null;
  secondaryPreviewUrl?: string | null;
  primaryLabel?: string;
  secondaryLabel?: string;
  mode: "detect" | "match" | "compare" | "investigate";
  activeFilename?: string;
  currentFileIndex?: number;
  totalFiles?: number;
}

const STAGES_BY_MODE = {
  detect: [
    { label: "1. Decode & EXIF", detail: "Uploading media & normalizing EXIF orientation..." },
    { label: "2. SCRFD + YOLOv8-N", detail: "Running parallel SCRFD face/landmark & YOLOv8-N person detection..." },
    { label: "3. GFPGAN + AdaFace", detail: "112×112 align, blur-gated GFPGAN restore & 512-D AdaFace Flip-TTA..." },
    { label: "4. Index & Save", detail: "Upserting vector & profile metadata in Qdrant + PostgreSQL..." },
  ],
  match: [
    { label: "1. Decode Media", detail: "Reading image/video frames & normalizing orientation..." },
    { label: "2. SCRFD + YOLOv8-N", detail: "Locating faces, 5 landmarks & whole-body person boxes..." },
    { label: "3. GFPGAN + AdaFace", detail: "Aligning crops, blur-gated GFPGAN restore & AdaFace 512-D Flip-TTA..." },
    { label: "4. Vector Search", detail: "Querying Qdrant HNSW + Centroids with exact float32 rescore..." },
  ],
  compare: [
    { label: "1. Load Inputs", detail: "Preparing Subject A & Subject B photos/profiles..." },
    { label: "2. SCRFD Detect", detail: "Detecting faces & landmarks across all inputs..." },
    { label: "3. AdaFace 512-D", detail: "Extracting aligned 512-D embeddings for each face..." },
    { label: "4. Pair Matrix", detail: "Computing cosine similarity matrix & threshold verdict..." },
  ],
  investigate: [
    { label: "1. Stage Evidence", detail: "Saving evidence media & extracting video keyframes..." },
    { label: "2. SCRFD Detect", detail: "Scanning all photos & video frames for faces..." },
    { label: "3. Match & Cluster", detail: "Matching known profiles & clustering unknown subjects..." },
    { label: "4. Update Case", detail: "Recording case detections, timelines & subject links..." },
  ],
};

const TITLE_BY_MODE = {
  detect: "Biometric Detection & Indexing",
  match: "Forensic Recognition Pipeline",
  compare: "1:1 & Batch Biometric Verification",
  investigate: "Investigation Evidence Analysis",
};

export function FaceScanLoader({
  previewUrl,
  secondaryPreviewUrl,
  primaryLabel = "SUBJECT A",
  secondaryLabel = "SUBJECT B",
  mode,
  activeFilename,
  currentFileIndex,
  totalFiles,
}: FaceScanLoaderProps) {
  const activePrimaryUrl = previewUrl;
  const activeSecondaryUrl = secondaryPreviewUrl;
  const stages = STAGES_BY_MODE[mode];
  const [pct, setPct] = useState(1);
  const [extended, setExtended] = useState(false);

  useEffect(() => {
    setPct(4);
    setExtended(false);
    const extTimer = window.setTimeout(() => setExtended(true), 45000);
    const timer = window.setInterval(() => {
      setPct((prev) => {
        if (prev >= 97) return 97;
        const delta = prev < 35 ? 4 : prev < 70 ? 2 : 1;
        return Math.min(97, prev + delta);
      });
    }, 150);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(extTimer);
    };
  }, [mode, activeFilename, currentFileIndex]);

  const displayPct =
    totalFiles && totalFiles > 1 && currentFileIndex !== undefined
      ? Math.min(
          99,
          Math.max(
            1,
            Math.round(((currentFileIndex + pct / 100) / totalFiles) * 100)
          )
        )
      : pct;

  const stageIdx = Math.min(
    stages.length - 1,
    Math.floor((pct / 100) * stages.length)
  );
  const current = stages[stageIdx];

  return (
    <div className="card panel-accent">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          marginBottom: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className="badge processing">{current.label}</span>
          <span style={{ fontWeight: 600, fontSize: "0.92rem" }}>
            {TITLE_BY_MODE[mode]}
          </span>
          {extended && pct >= 97 && (
            <span className="mono" style={{ fontSize: "0.72rem", color: "var(--warn)" }}>
              Extended processing…
            </span>
          )}
          {totalFiles && totalFiles > 0 && (
            <span className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
              ({Math.min((currentFileIndex ?? 0) + 1, totalFiles)} / {totalFiles}
              {activeFilename ? ` · ${activeFilename}` : ""})
            </span>
          )}
        </div>
        <span
          className="mono"
          style={{ fontSize: "0.95rem", fontWeight: 700, color: "var(--accent)" }}
        >
          {displayPct}%
        </span>
      </div>

      {/* 1% - 100% Real-Time Progress Bar */}
      <div className="progress-track" style={{ marginBottom: 12 }}>
        <div className="progress-fill" style={{ width: `${displayPct}%` }} />
      </div>

      {/* 4-Step Pipeline Indicator */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
          gap: 6,
          marginBottom: 12,
        }}
      >
        {stages.map((s, idx) => {
          const done = idx < stageIdx;
          const active = idx === stageIdx;
          return (
            <div
              key={s.label}
              className="mono"
              style={{
                padding: "5px 8px",
                borderRadius: 4,
                fontSize: "0.7rem",
                border: `1px solid ${
                  done
                    ? "rgba(32, 214, 160, 0.45)"
                    : active
                    ? "rgba(0, 200, 255, 0.55)"
                    : "var(--border)"
                }`,
                background: done
                  ? "rgba(32, 214, 160, 0.1)"
                  : active
                  ? "rgba(0, 200, 255, 0.12)"
                  : "var(--bg-elevated)",
                color: done ? "#20D6A0" : active ? "#00C8FF" : "var(--muted)",
                fontWeight: active || done ? 700 : 500,
              }}
            >
              {done ? "✓ " : active ? "● " : "○ "}
              {s.label}
            </div>
          );
        })}
      </div>

      <div
        className="mono"
        style={{ fontSize: "0.76rem", color: "var(--muted)", marginBottom: 12 }}
      >
        {current.detail}
      </div>

      {/* Face Scan Animation */}
      {secondaryPreviewUrl !== undefined && (activePrimaryUrl || activeSecondaryUrl) ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
          <div>
            <div className="mono" style={{ fontSize: "0.68rem", color: "var(--muted)", marginBottom: 4 }}>{primaryLabel}</div>
            {activePrimaryUrl ? (
              <div className="scanner-box">
                <img src={activePrimaryUrl} alt={primaryLabel} />
                <div className="scanner-grid-overlay" />
                <div className="scanner-laser" />
              </div>
            ) : (
              <div className="scanner-reticle">
                <div className="scanner-grid-overlay" />
                <div className="scanner-face-frame" />
                <div className="scanner-laser" />
              </div>
            )}
          </div>
          <div>
            <div className="mono" style={{ fontSize: "0.68rem", color: "var(--muted)", marginBottom: 4 }}>{secondaryLabel}</div>
            {activeSecondaryUrl ? (
              <div className="scanner-box">
                <img src={activeSecondaryUrl} alt={secondaryLabel} />
                <div className="scanner-grid-overlay" />
                <div className="scanner-laser" />
              </div>
            ) : (
              <div className="scanner-reticle">
                <div className="scanner-grid-overlay" />
                <div className="scanner-face-frame" />
                <div className="scanner-laser" />
              </div>
            )}
          </div>
        </div>
      ) : activePrimaryUrl ? (
        <div className="scanner-box">
          <img src={activePrimaryUrl} alt="Scanning preview" />
          <div className="scanner-grid-overlay" />
          <div className="scanner-laser" />
        </div>
      ) : (
        <div className="scanner-reticle">
          <div className="scanner-grid-overlay" />
          <div className="scanner-face-frame" />
          <div className="scanner-laser" />
        </div>
      )}
    </div>
  );
}
