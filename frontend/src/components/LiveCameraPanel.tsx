import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { SearchFaceResult, searchByFace, storageUrl } from "../api";
import { useUi } from "./ToastContext";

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
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [capturedCount, setCapturedCount] = useState(0);
  const [scanError, setScanError] = useState<string | null>(null);
  const [framesScanned, setFramesScanned] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inFlightRef = useRef(false);
  const snapshotsRef = useRef<File[]>([]);
  const lastSnapshotTsRef = useRef<number>(0);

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
      const res = await searchByFace(userId, file);
      setScanError(null);
      setFramesScanned((n) => n + 1);
      setLiveFaces(res.faces);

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
      setScanError((err as Error).message);
    } finally {
      inFlightRef.current = false;
    }
  }

  // Live detection loop every 750ms while camera is active and tab is visible
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      if (!document.hidden) {
        void captureCurrentFrame(false);
      }
    }, 750);
    return () => clearInterval(timer);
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
            <div style={{ marginTop: 16 }}>
              <h4 style={{ margin: "0 0 10px" }}>
                Live Detected Faces &amp; Matches ({liveFaces.length})
              </h4>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                  gap: 10,
                }}
              >
                {liveFaces.map((face, idx) => {
                  const m = face.matches[0];
                  return (
                    <div
                      key={idx}
                      className="card"
                      style={{ margin: 0, padding: 12, background: "var(--surface-2)" }}
                    >
                      <div style={{ fontWeight: 700, fontSize: "0.85rem", marginBottom: 8 }}>
                        Face #{idx + 1} · Conf {(face.det_confidence * 100).toFixed(0)}%
                      </div>
                      {!m ? (
                        <div style={{ color: "var(--muted)", fontSize: "0.82rem" }}>
                          No matching profile in database
                        </div>
                      ) : (
                        <Link
                          to={`/persons/${m.person.id}`}
                          style={{ display: "flex", alignItems: "center", gap: 10 }}
                        >
                          {m.person.primary_face_path ? (
                            <img
                              src={storageUrl(m.person.primary_face_path)}
                              alt={m.person.name ?? "Match"}
                              style={{
                                width: 54,
                                height: 54,
                                borderRadius: 10,
                                objectFit: "cover",
                              }}
                            />
                          ) : (
                            <div
                              className="person-placeholder"
                              style={{ width: 54, height: 54, borderRadius: 10 }}
                            >
                              N/A
                            </div>
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="person-name">
                              {m.person.name ?? "Unnamed Person"}
                            </div>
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
      )}
    </div>
  );
}
