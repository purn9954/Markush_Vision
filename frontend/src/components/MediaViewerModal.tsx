import { useEffect, useRef, useState } from "react";
import { mediaFileUrl, storageUrl } from "../api";

interface MediaViewerModalProps {
  userId: string;
  mediaId: string;
  mediaType: "image" | "video";
  filename?: string;
  bbox?: [number, number, number, number];
  frameTimestampMs?: number | null;
  framePath?: string | null;
  hasPrev?: boolean;
  hasNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
}

export function formatVideoTimestamp(ms: number): string {
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(2).padStart(5, "0");
  return `${String(mins).padStart(2, "0")}:${secs}`;
}

export function MediaViewerModal({
  userId,
  mediaId,
  mediaType,
  filename,
  bbox,
  frameTimestampMs,
  framePath,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
}: MediaViewerModalProps) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [imgError, setImgError] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [videoMode, setVideoMode] = useState<"frame" | "video">(
    mediaType === "video" && framePath ? "frame" : "video"
  );
  const dragStart = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const isShowingImage = mediaType === "image" || (mediaType === "video" && videoMode === "frame" && Boolean(framePath));
  const imageSrc =
    mediaType === "video" && framePath
      ? storageUrl(framePath)
      : mediaFileUrl(mediaId, userId);
  const videoSrc = mediaFileUrl(mediaId, userId);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDims(null);
    setImgError(false);
    setVideoMode(mediaType === "video" && framePath ? "frame" : "video");
  }, [mediaId, mediaType, framePath, bbox?.[0], frameTimestampMs]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "ArrowLeft" && hasPrev && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === "ArrowRight" && hasNext && onNext) {
        e.preventDefault();
        onNext();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasPrev, hasNext, onPrev, onNext, onClose]);

  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!isShowingImage) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      setZoom((prev) => {
        const next = Math.min(5, Math.max(1, Number((prev + delta).toFixed(2))));
        if (next === 1) setPan({ x: 0, y: 0 });
        return next;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [isShowingImage]);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(5, 8, 15, 0.86)",
        backdropFilter: "blur(6px)",
        zIndex: 250,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{
          maxWidth: 960,
          width: "100%",
          maxHeight: "92vh",
          overflow: "hidden",
          margin: 0,
          display: "flex",
          flexDirection: "column",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 10,
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 14,
          }}
        >
          <div>
            <h3 style={{ margin: 0 }}>{filename || "Original Source Media"}</h3>
            <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: 2 }}>
              {mediaType === "video" && frameTimestampMs !== null && frameTimestampMs !== undefined
                ? `Video Timecode: ${formatVideoTimestamp(frameTimestampMs)} (${(frameTimestampMs / 1000).toFixed(2)}s)`
                : isShowingImage
                ? `Scroll to zoom (${zoom.toFixed(1)}x) · Drag to pan · ← / → to step · Esc to close`
                : mediaType}
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            {mediaType === "video" && framePath && (
              <>
                <button
                  className={`btn ${videoMode === "frame" ? "" : "btn-secondary"}`}
                  style={{ padding: "6px 10px", fontSize: "0.78rem" }}
                  onClick={() => setVideoMode("frame")}
                >
                  Frame Snapshot (Box)
                </button>
                <button
                  className={`btn ${videoMode === "video" ? "" : "btn-secondary"}`}
                  style={{ padding: "6px 10px", fontSize: "0.78rem" }}
                  onClick={() => setVideoMode("video")}
                >
                  Play Video
                </button>
              </>
            )}
            {hasPrev && onPrev && (
              <button className="btn btn-secondary" onClick={onPrev} title="Previous (←)">
                ←
              </button>
            )}
            {hasNext && onNext && (
              <button className="btn btn-secondary" onClick={onNext} title="Next (→)">
                →
              </button>
            )}
            {isShowingImage && (
              <>
                <button
                  className="btn btn-secondary"
                  onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(2))))}
                  title="Zoom out"
                >
                  −
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={() => setZoom((z) => Math.min(5, Number((z + 0.5).toFixed(2))))}
                  title="Zoom in"
                >
                  +
                </button>
                <button
                  className={`btn ${zoom === 1 ? "" : "btn-secondary"}`}
                  style={{ padding: "6px 10px", fontSize: "0.78rem" }}
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  title="Fit image to screen"
                >
                  Fit
                </button>
                <button
                  className={`btn ${zoom === 2 ? "" : "btn-secondary"}`}
                  style={{ padding: "6px 10px", fontSize: "0.78rem" }}
                  onClick={() => {
                    setZoom(2);
                    setPan({ x: 0, y: 0 });
                  }}
                  title="1:1 / 2× Detail Inspection"
                >
                  1:1
                </button>
              </>
            )}
            <button className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div
          ref={viewportRef}
          style={{
            overflow: "hidden",
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            borderRadius: 12,
            background: "var(--surface-alt, #0D131F)",
            minHeight: 260,
            maxHeight: "74vh",
            cursor: isShowingImage && zoom > 1 ? (dragging ? "grabbing" : "grab") : "default",
          }}
          onMouseDown={(e) => {
            if (!isShowingImage || zoom <= 1) return;
            setDragging(true);
            dragStart.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
          }}
          onMouseMove={(e) => {
            if (!dragging) return;
            setPan({
              x: dragStart.current.panX + (e.clientX - dragStart.current.x),
              y: dragStart.current.panY + (e.clientY - dragStart.current.y),
            });
          }}
          onMouseUp={() => setDragging(false)}
          onMouseLeave={() => setDragging(false)}
        >
          {isShowingImage ? (
            <div
              className="bbox-container"
              style={{
                display: "inline-block",
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: "center center",
                transition: dragging ? "none" : "transform 0.12s ease-out",
              }}
            >
              {imgError ? (
                <div
                  style={{
                    padding: "36px 24px",
                    textAlign: "center",
                    color: "var(--muted)",
                    fontSize: "0.86rem",
                  }}
                >
                  Image unavailable (404 or unreadable)
                </div>
              ) : (
                <img
                  src={imageSrc}
                  alt={filename ?? "Original media"}
                  draggable={false}
                  style={{ maxHeight: "72vh", maxWidth: "100%", borderRadius: 8, userSelect: "none" }}
                  onLoad={(e) => {
                    setImgError(false);
                    setDims({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    });
                  }}
                  onError={() => {
                    setImgError(true);
                  }}
                />
              )}
              {dims && bbox && (
                <div
                  className="bbox-rect active"
                  style={{
                    left: `${(bbox[0] / dims.w) * 100}%`,
                    top: `${(bbox[1] / dims.h) * 100}%`,
                    width: `${((bbox[2] - bbox[0]) / dims.w) * 100}%`,
                    height: `${((bbox[3] - bbox[1]) / dims.h) * 100}%`,
                  }}
                >
                  <span className="bbox-label">
                    {mediaType === "video" && frameTimestampMs !== null && frameTimestampMs !== undefined
                      ? formatVideoTimestamp(frameTimestampMs)
                      : "Detected Face"}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <video
              ref={videoRef}
              src={videoSrc}
              controls
              autoPlay
              style={{ width: "100%", maxHeight: "72vh", borderRadius: 10, background: "#000" }}
              onLoadedMetadata={() => {
                if (
                  videoRef.current &&
                  frameTimestampMs !== null &&
                  frameTimestampMs !== undefined
                ) {
                  videoRef.current.currentTime = frameTimestampMs / 1000;
                }
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
