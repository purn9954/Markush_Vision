import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PersonRecord, SearchFaceResult, searchByFace, storageUrl } from "../api";
import { useUi } from "./ToastContext";

interface DetectedPersonLogEntry {
  key: string;
  order: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastSeenMs: number;
  seenCount: number;
  detConfidence: number;
  bbox: [number, number, number, number];
  cropDataUrl: string | null;
  topMatch: {
    similarity: number;
    person: PersonRecord;
  } | null;
}

function cropFaceFromCanvas(
  source: HTMLCanvasElement,
  bbox: [number, number, number, number]
): string | null {
  try {
    const [x1, y1, x2, y2] = bbox;
    const bw = Math.max(1, x2 - x1);
    const bh = Math.max(1, y2 - y1);
    const padX = bw * 0.15;
    const padY = bh * 0.15;
    const sx = Math.max(0, Math.floor(x1 - padX));
    const sy = Math.max(0, Math.floor(y1 - padY));
    const sw = Math.min(source.width - sx, Math.ceil(bw + padX * 2));
    const sh = Math.min(source.height - sy, Math.ceil(bh + padY * 2));
    if (sw <= 0 || sh <= 0) return null;
    const out = document.createElement("canvas");
    out.width = 112;
    out.height = 112;
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, 112, 112);
    return out.toDataURL("image/jpeg", 0.85);
  } catch {
    return null;
  }
}

interface LiveCameraPanelProps {
  userId: string;
  mode: "add" | "match";
  /** Called in "add" mode when the user stops the camera with captured snapshots containing faces. */
  onCameraStopAdd?: (snapshots: File[]) => void;
}

export function LiveCameraPanel({ userId, mode, onCameraStopAdd }: LiveCameraPanelProps) {
  const { notify } = useUi();
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("environment");
  const [liveFaces, setLiveFaces] = useState<SearchFaceResult[]>([]);
  const [detectedLog, setDetectedLog] = useState<DetectedPersonLogEntry[]>([]);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [capturedCount, setCapturedCount] = useState(0);
  const [scanError, setScanError] = useState<string | null>(null);
  const [framesScanned, setFramesScanned] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inFlightRef = useRef(false);
  const snapshotsRef = useRef<File[]>([]);
  const lastSnapshotTsRef = useRef<number>(0);
  const errorStreakRef = useRef<number>(0);

  function stopStreamOnly() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }

  useEffect(() => {
    return () => {
      stopStreamOnly();
    };
  }, []);

  // Attach MediaStream reliably after <video> mounts and explicitly call play()
  useEffect(() => {
    if (!running || !streamRef.current || !videoRef.current) return;
    const video = videoRef.current;
    video.srcObject = streamRef.current;
    void video.play().catch(() => {
      // Autoplay fallback handled by muted + playsInline
    });
  }, [running]);

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      notify("Camera API is not supported in this browser/context", "err");
      return;
    }
    setStarting(true);
    snapshotsRef.current = [];
    setCapturedCount(0);
    setFramesScanned(0);
    setScanError(null);
    setLiveFaces([]);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setRunning(true);
    } catch (err) {
      notify(`Camera error: ${(err as Error).message}`, "err");
    } finally {
      setStarting(false);
    }
  }

  function stopCamera() {
    stopStreamOnly();
    setRunning(false);
    setLiveFaces([]);
    if (mode === "add" && onCameraStopAdd) {
      const files = [...snapshotsRef.current];
      snapshotsRef.current = [];
      setCapturedCount(0);
      if (files.length > 0) {
        onCameraStopAdd(files);
      } else {
        notify("No faces were captured during camera session", "info");
      }
    }
  }

  async function captureCurrentFrame(forceSaveSnapshot = false) {
    if (inFlightRef.current) return;
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return;

    inFlightRef.current = true;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      setVideoDims({ w: canvas.width, h: canvas.height });

      const blob: Blob | null = await new Promise((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/jpeg", 0.88)
      );
      if (!blob) return;

      const file = new File([blob], `camera_${Date.now()}.jpg`, { type: "image/jpeg" });
      const res = await searchByFace(userId, file, true);
      errorStreakRef.current = 0;
      setScanError(null);
      setFramesScanned((n) => n + 1);
      setLiveFaces(res.faces);

      if (res.faces.length > 0) {
        const nowMs = Date.now();
        const nowLabel = new Date(nowMs).toLocaleTimeString();
        const extracted = res.faces.map((face) => ({
          face,
          crop: face.crop_data_url || cropFaceFromCanvas(canvas, face.bbox),
        }));

        setDetectedLog((prev) => {
          const next = [...prev];
          for (const { face, crop } of extracted) {
            const topMatch = face.matches[0] ?? null;
            if (topMatch) {
              const key = `person:${topMatch.person.id}`;
              const existingIdx = next.findIndex((item) => item.key === key);
              if (existingIdx >= 0) {
                const existing = next[existingIdx];
                const betterMatch =
                  !existing.topMatch || topMatch.similarity >= existing.topMatch.similarity
                    ? topMatch
                    : existing.topMatch;
                next[existingIdx] = {
                  ...existing,
                  lastSeenAt: nowLabel,
                  lastSeenMs: nowMs,
                  seenCount: existing.seenCount + 1,
                  detConfidence: Math.max(existing.detConfidence, face.det_confidence),
                  bbox: face.bbox,
                  cropDataUrl: crop || existing.cropDataUrl,
                  topMatch: betterMatch,
                };
              } else {
                next.push({
                  key,
                  order: next.length + 1,
                  firstSeenAt: nowLabel,
                  lastSeenAt: nowLabel,
                  lastSeenMs: nowMs,
                  seenCount: 1,
                  detConfidence: face.det_confidence,
                  bbox: face.bbox,
                  cropDataUrl: crop,
                  topMatch,
                });
              }
            } else {
              // Group consecutive unmatched detections of the same region within 4 seconds
              const [x1, y1, x2, y2] = face.bbox;
              const cx = (x1 + x2) / 2;
              const cy = (y1 + y2) / 2;
              const bw = Math.max(20, x2 - x1);
              const existingIdx = next.findIndex((item) => {
                if (item.topMatch !== null) return false;
                if (nowMs - item.lastSeenMs > 4000) return false;
                const [ex1, ey1, ex2, ey2] = item.bbox;
                const ecx = (ex1 + ex2) / 2;
                const ecy = (ey1 + ey2) / 2;
                return Math.hypot(cx - ecx, cy - ecy) < bw * 1.1;
              });
              if (existingIdx >= 0) {
                const existing = next[existingIdx];
                next[existingIdx] = {
                  ...existing,
                  lastSeenAt: nowLabel,
                  lastSeenMs: nowMs,
                  seenCount: existing.seenCount + 1,
                  detConfidence: Math.max(existing.detConfidence, face.det_confidence),
                  bbox: face.bbox,
                  cropDataUrl: crop || existing.cropDataUrl,
                };
              } else {
                next.push({
                  key: `unknown:${nowMs}:${next.length}`,
                  order: next.length + 1,
                  firstSeenAt: nowLabel,
                  lastSeenAt: nowLabel,
                  lastSeenMs: nowMs,
                  seenCount: 1,
                  detConfidence: face.det_confidence,
                  bbox: face.bbox,
                  cropDataUrl: crop,
                  topMatch: null,
                });
              }
            }
          }
          return next.slice(-50);
        });
      }

      if (mode === "add" && (forceSaveSnapshot || res.faces.length > 0)) {
        const now = Date.now();
        if (forceSaveSnapshot || now - lastSnapshotTsRef.current >= 2000) {
          lastSnapshotTsRef.current = now;
          snapshotsRef.current.push(file);
          setCapturedCount(snapshotsRef.current.length);
          if (forceSaveSnapshot) {
            notify(`Captured snapshot (${res.faces.length} face(s) detected)`, "ok");
          }
        }
      }
    } catch (err) {
      errorStreakRef.current = Math.min(4, errorStreakRef.current + 1);
      setScanError((err as Error).message);
    } finally {
      inFlightRef.current = false;
    }
  }

  // Live detection loop every 750ms (with exponential backoff on errors) while camera is active and tab is visible
  useEffect(() => {
    if (!running) {
      errorStreakRef.current = 0;
      return;
    }
    let cancelled = false;
    let timerId: number | null = null;
    const scheduleNext = () => {
      if (cancelled) return;
      const delay = errorStreakRef.current > 0
        ? Math.min(5000, 750 * Math.pow(2, errorStreakRef.current))
        : 750;
      timerId = window.setTimeout(async () => {
        if (cancelled) return;
        if (!document.hidden) {
          await captureCurrentFrame(false);
        }
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [running, userId, mode]);

  return (
    <div className="card" style={{ borderColor: running ? "rgba(32, 214, 160, 0.5)" : undefined }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          marginBottom: running ? 14 : 0,
        }}
      >
        <div>
          <h3 style={{ margin: 0 }}>
            Live Camera {mode === "add" ? "Capture & Select" : "Face Match"}
          </h3>
          <div style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: 3 }}>
            {mode === "add"
              ? "Start camera to detect faces live with bounding boxes; stop camera to choose which faces to save."
              : "Detect multiple faces live with bounding boxes and view matched person details."}
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          {running && (
            <span className="badge">Scans: {framesScanned}</span>
          )}
          {running && mode === "add" && (
            <span className="badge processing">Captured: {capturedCount}</span>
          )}
          {running && (
            <span className="badge completed">{liveFaces.length} face(s) live</span>
          )}
          {detectedLog.length > 0 && (
            <span className="badge processing">Logged: {detectedLog.length}</span>
          )}
          {running && mode === "add" && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void captureCurrentFrame(true)}
            >
              Snap Now
            </button>
          )}
          {!running ? (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  setFacingMode((m) => (m === "environment" ? "user" : "environment"))
                }
              >
                Camera: {facingMode === "environment" ? "Back" : "Front"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={starting}
                onClick={() => void startCamera()}
              >
                {starting ? "Starting..." : "Start Live Camera"}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              onClick={stopCamera}
            >
              {mode === "add" ? "Stop Camera & Select Faces" : "Stop Camera"}
            </button>
          )}
        </div>
      </div>

      {scanError && (
        <div className="error-banner" style={{ marginTop: 10 }}>
          Live detection error: {scanError}
        </div>
      )}

      {running && (
        <div>
          <div className="bbox-container" style={{ display: "inline-block" }}>
            <video
              ref={videoRef}
              aria-label="Live camera biometric feed"
              autoPlay
              playsInline
              muted
              onLoadedMetadata={(e) => {
                setVideoDims({
                  w: e.currentTarget.videoWidth,
                  h: e.currentTarget.videoHeight,
                });
              }}
              style={{
                maxWidth: "100%",
                maxHeight: 420,
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "#000",
                display: "block",
              }}
            />
            {videoDims &&
              liveFaces.map((face, idx) => {
                const [x1, y1, x2, y2] = face.bbox;
                const left = `${(x1 / videoDims.w) * 100}%`;
                const top = `${(y1 / videoDims.h) * 100}%`;
                const width = `${((x2 - x1) / videoDims.w) * 100}%`;
                const height = `${((y2 - y1) / videoDims.h) * 100}%`;
                const topMatch = face.matches[0];
                const label = topMatch
                  ? `#${idx + 1} ${topMatch.person.name ?? "Match"} (${Math.round(
                      topMatch.similarity * 100
                    )}%)`
                  : `#${idx + 1} (${Math.round(face.det_confidence * 100)}%)`;

                return (
                  <div
                    key={idx}
                    className={`bbox-rect ${topMatch ? "active" : ""}`}
                    style={{ left, top, width, height }}
                  >
                    <span className="bbox-label">{label}</span>
                  </div>
                );
              })}
          </div>

          {mode === "match" && liveFaces.length > 0 && (
            <div style={{ marginTop: 12, fontSize: "0.78rem", color: "var(--muted)" }}>
              Live frame: {liveFaces.length} face(s) currently in view — all detected subjects are saved in the session log below.
            </div>
          )}
        </div>
      )}

      {detectedLog.length > 0 && (
        <div style={{ marginTop: running ? 16 : 14 }}>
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
            <div>
              <h4 style={{ margin: 0 }}>
                Detected Faces Log ({detectedLog.length})
              </h4>
              <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: 2 }}>
                {running
                  ? "Accumulating detected faces one by one during live camera session."
                  : "Camera stopped — detected faces remain listed here until you click Clear All."}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-danger"
              style={{ padding: "5px 12px", fontSize: "0.78rem" }}
              onClick={() => setDetectedLog([])}
            >
              Clear All
            </button>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(270px, 1fr))",
              gap: 10,
            }}
          >
            {detectedLog.map((entry) => {
              const m = entry.topMatch;
              return (
                <div
                  key={entry.key}
                  className="card"
                  style={{
                    margin: 0,
                    padding: 12,
                    background: "var(--surface-2)",
                    borderColor: m?.person.is_watchlist
                      ? "rgba(255, 82, 99, 0.55)"
                      : m
                      ? "rgba(32, 214, 160, 0.35)"
                      : undefined,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      marginBottom: 8,
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "0.74rem",
                    }}
                  >
                    <span style={{ fontWeight: 700, color: "#00C8FF" }}>
                      #{String(entry.order).padStart(2, "0")} · Conf {(entry.detConfidence * 100).toFixed(0)}%
                    </span>
                    <span style={{ color: "var(--muted)" }}>
                      Seen {entry.seenCount}x · {entry.lastSeenAt}
                    </span>
                  </div>

                  {!m ? (
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      {entry.cropDataUrl ? (
                        <img
                          src={entry.cropDataUrl}
                          alt={`Unknown face #${entry.order}`}
                          style={{
                            width: 54,
                            height: 54,
                            borderRadius: 6,
                            objectFit: "cover",
                            border: "1px solid var(--border)",
                          }}
                        />
                      ) : (
                        <div
                          className="person-placeholder"
                          style={{ width: 54, height: 54, borderRadius: 6 }}
                        >
                          ?
                        </div>
                      )}
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="person-name" style={{ color: "#F4B942" }}>
                          Unmatched Face
                        </div>
                        <div className="person-sub">
                          No matching profile in database
                        </div>
                        <div className="person-sub">
                          First seen: {entry.firstSeenAt}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <Link
                      to={`/persons/${m.person.id}`}
                      style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none" }}
                    >
                      {entry.cropDataUrl && (
                        <img
                          src={entry.cropDataUrl}
                          alt="Live crop"
                          title="Captured camera crop"
                          style={{
                            width: 48,
                            height: 48,
                            borderRadius: 6,
                            objectFit: "cover",
                            border: "1px solid rgba(0, 200, 255, 0.35)",
                            flexShrink: 0,
                          }}
                        />
                      )}
                      {m.person.primary_face_path ? (
                        <img
                          src={storageUrl(m.person.primary_face_path)}
                          alt={m.person.name ?? "Match"}
                          title="Matched profile portrait"
                          style={{
                            width: 54,
                            height: 54,
                            borderRadius: 6,
                            objectFit: "cover",
                            border: "1px solid rgba(32, 214, 160, 0.45)",
                            flexShrink: 0,
                          }}
                        />
                      ) : (
                        <div
                          className="person-placeholder"
                          style={{ width: 54, height: 54, borderRadius: 6, flexShrink: 0 }}
                        >
                          N/A
                        </div>
                      )}
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="person-name">
                          {m.person.name ?? "Unnamed Person"}
                        </div>
                        {m.person.is_watchlist && (
                          <div
                            style={{
                              marginTop: 3,
                              padding: "2px 6px",
                              borderRadius: 4,
                              border: "1px solid rgba(255, 82, 99, 0.55)",
                              background: "rgba(255, 82, 99, 0.16)",
                              color: "#FF5263",
                              fontFamily: "'JetBrains Mono', monospace",
                              fontSize: "0.68rem",
                              fontWeight: 700,
                            }}
                          >
                            WATCHLIST ALERT{m.person.watchlist_reason ? `: ${m.person.watchlist_reason}` : ""}
                          </div>
                        )}
                        <div className="person-sub">
                          Match: {(m.similarity * 100).toFixed(1)}% · {m.person.face_count} faces
                        </div>
                        {m.person.location && (
                          <div className="person-sub">{m.person.location}</div>
                        )}
                      </div>
                    </Link>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
