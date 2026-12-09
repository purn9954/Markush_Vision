import { useEffect, useRef, useState } from "react";
import { TrackObservation } from "../api";

export interface VideoTrackOverlayItem {
  id: string;
  label: string;
  matched: boolean;
  isWatchlist?: boolean;
  similarity?: number | null;
  bestTimestampMs?: number | null;
  bestBbox: [number, number, number, number];
  observations?: TrackObservation[];
}

interface Props {
  src: string;
  tracks: VideoTrackOverlayItem[];
  frameWidth?: number | null;
  frameHeight?: number | null;
  selectedIndex?: number | null;
  onSelectTrack?: (idx: number) => void;
  externalVideoRef?: (el: HTMLVideoElement | null) => void;
  maxHeight?: number;
}

export function VideoFaceOverlayPlayer({
  src,
  tracks,
  frameWidth,
  frameHeight,
  selectedIndex,
  onSelectTrack,
  externalVideoRef,
  maxHeight = 440,
}: Props) {
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [layout, setLayout] = useState({
    boxW: 640,
    boxH: 360,
    renderX: 0,
    renderY: 0,
    renderW: 640,
    renderH: 360,
    natW: frameWidth || 640,
    natH: frameHeight || 360,
  });

  const recomputeLayout = () => {
    const v = videoElRef.current;
    if (!v) return;
    const rect = v.getBoundingClientRect();
    const boxW = rect.width || 640;
    const boxH = rect.height || 360;
    const natW = frameWidth || v.videoWidth || boxW;
    const natH = frameHeight || v.videoHeight || boxH;

    // Account for object-fit: contain letterboxing inside <video>
    const scale = Math.min(boxW / natW, boxH / natH);
    const renderW = natW * scale;
    const renderH = natH * scale;
    const renderX = (boxW - renderW) / 2;
    const renderY = (boxH - renderH) / 2;

    setLayout({ boxW, boxH, renderX, renderY, renderW, renderH, natW, natH });
  };

  useEffect(() => {
    recomputeLayout();
    const v = videoElRef.current;
    if (!v || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => recomputeLayout());
    ro.observe(v);
    return () => ro.disconnect();
  }, [frameWidth, frameHeight, src]);

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      if (videoElRef.current) {
        setCurrentMs(videoElRef.current.currentTime * 1000);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  // Match observations within +/- 1200ms of current playback timestamp
  const TOLERANCE_MS = 1200;
  const activeBoxes = tracks
    .map((track, idx) => {
      const obsList =
        track.observations && track.observations.length > 0
          ? track.observations
          : typeof track.bestTimestampMs === "number"
            ? [{ timestamp_ms: track.bestTimestampMs, bbox: track.bestBbox, det_confidence: 1 }]
            : [];

      let closest: TrackObservation | null = null;
      let minDiff = Infinity;
      for (const o of obsList) {
        const diff = Math.abs(o.timestamp_ms - currentMs);
        if (diff <= TOLERANCE_MS && diff < minDiff) {
          minDiff = diff;
          closest = o;
        }
      }
      if (!closest) return null;
      return { track, idx, bbox: closest.bbox };
    })
    .filter((x): x is { track: VideoTrackOverlayItem; idx: number; bbox: [number, number, number, number] } => Boolean(x));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div
        style={{
          position: "relative",
          width: "100%",
          background: "#000",
          borderRadius: 4,
          border: "1px solid var(--border)",
          overflow: "hidden",
        }}
      >
        <video
          ref={(el) => {
            videoElRef.current = el;
            if (externalVideoRef) externalVideoRef(el);
          }}
          src={src}
          controls
          onLoadedMetadata={() => recomputeLayout()}
          onTimeUpdate={(e) => setCurrentMs(e.currentTarget.currentTime * 1000)}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          style={{
            width: "100%",
            maxHeight,
            display: "block",
            background: "#000",
          }}
        />

        {/* Synchronized SVG Corner-Bracket Overlay */}
        <svg
          viewBox={`0 0 ${layout.boxW} ${layout.boxH}`}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            pointerEvents: "none",
          }}
        >
          {activeBoxes.map(({ track, idx, bbox }) => {
            const [bx1, by1, bx2, by2] = bbox;
            const x1 = layout.renderX + (bx1 / layout.natW) * layout.renderW;
            const y1 = layout.renderY + (by1 / layout.natH) * layout.renderH;
            const x2 = layout.renderX + (bx2 / layout.natW) * layout.renderW;
            const y2 = layout.renderY + (by2 / layout.natH) * layout.renderH;
            const w = Math.max(12, x2 - x1);
            const h = Math.max(12, y2 - y1);
            const corner = Math.max(8, Math.min(18, Math.min(w, h) * 0.28));

            const isSel = selectedIndex === idx;
            const color = track.isWatchlist
              ? "#FF5263"
              : track.matched
                ? "#20D6A0"
                : isSel
                  ? "#00C8FF"
                  : "#F4B942";

            const tagText = `${track.label}${typeof track.similarity === "number" ? ` ${(track.similarity * 100).toFixed(0)}%` : ""}`;

            return (
              <g
                key={`${track.id}-${idx}`}
                style={{ pointerEvents: "auto", cursor: "pointer" }}
                onClick={() => onSelectTrack?.(idx)}
              >
                {/* Faint fill */}
                <rect
                  x={x1}
                  y={y1}
                  width={w}
                  height={h}
                  fill={isSel ? "rgba(0, 200, 255, 0.10)" : "transparent"}
                  stroke="none"
                />
                {/* Top-Left Corner Bracket */}
                <path d={`M ${x1} ${y1 + corner} L ${x1} ${y1} L ${x1 + corner} ${y1}`} fill="none" stroke={color} strokeWidth={isSel ? 3 : 2.2} />
                {/* Top-Right Corner Bracket */}
                <path d={`M ${x1 + w - corner} ${y1} L ${x1 + w} ${y1} L ${x1 + w} ${y1 + corner}`} fill="none" stroke={color} strokeWidth={isSel ? 3 : 2.2} />
                {/* Bottom-Left Corner Bracket */}
                <path d={`M ${x1} ${y1 + h - corner} L ${x1} ${y1 + h} L ${x1 + corner} ${y1 + h}`} fill="none" stroke={color} strokeWidth={isSel ? 3 : 2.2} />
                {/* Bottom-Right Corner Bracket */}
                <path d={`M ${x1 + w - corner} ${y1 + h} L ${x1 + w} ${y1 + h} L ${x1 + w} ${y1 + h - corner}`} fill="none" stroke={color} strokeWidth={isSel ? 3 : 2.2} />

                {/* Label pill */}
                <rect
                  x={x1}
                  y={Math.max(2, y1 - 20)}
                  width={Math.min(200, tagText.length * 6.8 + 12)}
                  height={18}
                  rx={3}
                  fill="rgba(8, 11, 15, 0.88)"
                  stroke={color}
                  strokeWidth={1}
                />
                <text
                  x={x1 + 6}
                  y={Math.max(14, y1 - 7)}
                  fill={color}
                  fontSize="10.5"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="600"
                >
                  {tagText}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Live in Frame indicator */}
      <div
        className="mono"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          fontSize: "0.72rem",
          color: "var(--muted)",
        }}
      >
        <span>LIVE IN FRAME ({activeBoxes.length}):</span>
        {activeBoxes.length === 0 ? (
          <span>No tracked faces at {(currentMs / 1000).toFixed(1)}s</span>
        ) : (
          activeBoxes.map(({ track, idx }) => (
            <button
              key={`live-${track.id}-${idx}`}
              type="button"
              onClick={() => onSelectTrack?.(idx)}
              style={{
                padding: "2px 8px",
                borderRadius: 4,
                border: `1px solid ${track.isWatchlist ? "#FF5263" : track.matched ? "#20D6A0" : "#00C8FF"}`,
                background: "rgba(16, 22, 30, 0.9)",
                color: track.isWatchlist ? "#FF5263" : track.matched ? "#20D6A0" : "#00C8FF",
                fontSize: "0.7rem",
                cursor: "pointer",
              }}
            >
              {track.label}
              {typeof track.similarity === "number" ? ` · ${(track.similarity * 100).toFixed(1)}%` : ""}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

