import { useEffect, useState } from "react";

export interface DetectedOverlayFace {
  bbox: [number, number, number, number];
  person_bbox?: [number, number, number, number] | null;
  det_confidence: number;
  blur_score?: number;
  matched?: boolean;
}

interface FaceDetectionOverlayProps {
  src: string;
  alt: string;
  faces: DetectedOverlayFace[];
  selectedIdx: number | null;
  onSelectFace: (idx: number | null) => void;
  showGrid?: boolean;
}

export function FaceDetectionOverlay({
  src,
  alt,
  faces,
  selectedIdx,
  onSelectFace,
  showGrid: initialGrid = false,
}: FaceDetectionOverlayProps) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [showBoxes, setShowBoxes] = useState(true);
  const [showLabels, setShowLabels] = useState(faces.length <= 2);
  const [showGrid, setShowGrid] = useState(initialGrid);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    setShowLabels(faces.length <= 2);
  }, [faces.length]);

  useEffect(() => {
    setShowGrid(initialGrid);
  }, [initialGrid]);

  return (
    <div
      style={{
        background: "var(--surface-alt, #0D131F)",
        border: "1px solid var(--border)",
        borderRadius: 5,
        overflow: "hidden",
      }}
    >
      {/* Clean Viewport Toolbar */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          padding: "7px 10px",
          background: "var(--bg-elevated)",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <div className="mono" style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
          {dims ? `${dims.w}×${dims.h}px` : "LOADING"} · {faces.length} FACE{faces.length === 1 ? "" : "S"}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          <button
            type="button"
            className={`btn ${showBoxes ? "" : "btn-secondary"}`}
            style={{ padding: "3px 8px", fontSize: "0.72rem" }}
            onClick={() => setShowBoxes((v) => !v)}
            title="Toggle face bounding boxes"
          >
            Boxes
          </button>
          <button
            type="button"
            className={`btn ${showLabels ? "" : "btn-secondary"}`}
            style={{ padding: "3px 8px", fontSize: "0.72rem" }}
            onClick={() => setShowLabels((v) => !v)}
            disabled={!showBoxes}
            title="Toggle all face ID labels"
          >
            Labels
          </button>
          <button
            type="button"
            className={`btn ${showGrid ? "" : "btn-secondary"}`}
            style={{ padding: "3px 8px", fontSize: "0.72rem" }}
            onClick={() => setShowGrid((v) => !v)}
            title="Toggle alignment grid"
          >
            Grid
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: "3px 8px", fontSize: "0.72rem" }}
            onClick={() => setZoom((z) => Math.max(1, Number((z - 0.25).toFixed(2))))}
            disabled={zoom <= 1}
            title="Zoom out"
          >
            −
          </button>
          <span className="mono" style={{ fontSize: "0.72rem", padding: "3px 5px", color: "var(--muted)" }}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: "3px 8px", fontSize: "0.72rem" }}
            onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
            disabled={zoom >= 2.5}
            title="Zoom in"
          >
            +
          </button>
          {zoom !== 1 && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: "3px 8px", fontSize: "0.72rem" }}
              onClick={() => setZoom(1)}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Centered Clean Image Stage */}
      <div
        style={{
          overflow: "auto",
          maxHeight: 520,
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          padding: 12,
        }}
      >
        <div
          className="bbox-container"
          style={{
            transform: `scale(${zoom})`,
            transformOrigin: "center center",
            transition: "transform 0.15s ease",
          }}
        >
          <img
            src={src}
            alt={alt}
            style={{
              display: "block",
              maxWidth: "100%",
              maxHeight: 470,
              width: "auto",
              height: "auto",
              borderRadius: 3,
              border: "1px solid var(--border)",
            }}
            onLoad={(e) => {
              setDims({
                w: e.currentTarget.naturalWidth,
                h: e.currentTarget.naturalHeight,
              });
            }}
          />
          {showGrid && <div className="scanner-grid-overlay" />}
          {showBoxes &&
            dims &&
            faces.map((face, idx) => {
              const [x1, y1, x2, y2] = face.bbox;
              const left = `${(x1 / dims.w) * 100}%`;
              const top = `${(y1 / dims.h) * 100}%`;
              const width = `${((x2 - x1) / dims.w) * 100}%`;
              const height = `${((y2 - y1) / dims.h) * 100}%`;
              const isActive = selectedIdx === idx;
              const isHovered = hoveredIdx === idx;
              const blurTag =
                typeof face.blur_score === "number"
                  ? face.blur_score < 45
                    ? " · BLUR (GFPGAN)"
                    : " · SHARP"
                  : "";
              const label = `F-${String(idx + 1).padStart(2, "0")} · ${(face.det_confidence * 100).toFixed(0)}%${blurTag}`;
              const pBox = face.person_bbox;

              return (
                <div key={idx}>
                  {pBox && (
                    <div
                      style={{
                        position: "absolute",
                        left: `${(pBox[0] / dims.w) * 100}%`,
                        top: `${(pBox[1] / dims.h) * 100}%`,
                        width: `${((pBox[2] - pBox[0]) / dims.w) * 100}%`,
                        height: `${((pBox[3] - pBox[1]) / dims.h) * 100}%`,
                        border: "1.5px dashed rgba(56, 189, 248, 0.55)",
                        borderRadius: 3,
                        pointerEvents: "none",
                      }}
                    />
                  )}
                  <div
                    className={`bbox-rect ${face.matched ? "matched" : ""} ${isActive ? "active" : ""}`}
                    style={{ left, top, width, height }}
                    onClick={() => onSelectFace(isActive ? null : idx)}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isActive}
                    aria-label={label}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectFace(isActive ? null : idx);
                      }
                    }}
                    title={label}
                  >
                    {(showLabels || isActive || isHovered) && (
                      <span className="bbox-label">{label}</span>
                    )}
                  </div>
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}
