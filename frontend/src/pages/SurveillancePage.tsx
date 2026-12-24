import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  API_BASE,
  CameraRecord,
  CctvAlertEvent,
  PersonRecord,
  WatchlistRecord,
  addWatchlistMember,
  createCamera,
  createWatchlist,
  deleteCamera,
  deleteWatchlist,
  getWebSocketUrl,
  listCameras,
  listPersons,
  listWatchlists,
  removeWatchlistMember,
  storageUrl,
  toggleCamera,
} from "../api";
import { useUi } from "../components/ToastContext";

export function SurveillancePage({ userId }: { userId: string }) {
  const { notify } = useUi();
  const [cameras, setCameras] = useState<CameraRecord[]>([]);
  const [watchlists, setWatchlists] = useState<WatchlistRecord[]>([]);
  const [persons, setPersons] = useState<PersonRecord[]>([]);
  const [alerts, setAlerts] = useState<CctvAlertEvent[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [tick, setTick] = useState(0);

  // Add camera form
  const [camName, setCamName] = useState("");
  const [rtspUrl, setRtspUrl] = useState("");
  const [hlsUrl, setHlsUrl] = useState("");
  const [camWatchlistId, setCamWatchlistId] = useState("");
  const [addingCam, setAddingCam] = useState(false);

  // Watchlist form
  const [wlName, setWlName] = useState("");
  const [selectedWlId, setSelectedWlId] = useState("");
  const [memberPersonId, setMemberPersonId] = useState("");

  const loadAll = useCallback(async () => {
    try {
      const [cams, wls, ps] = await Promise.all([
        listCameras(userId),
        listWatchlists(userId),
        listPersons(userId, undefined, 100, 0),
      ]);
      setCameras(cams);
      setWatchlists(wls);
      setPersons(ps);
      if (!selectedWlId && wls.length > 0) {
        setSelectedWlId(wls[0].id);
      }
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }, [userId, notify, selectedWlId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // WebSocket real-time alert listener
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closedByUser = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (closedByUser) return;
      ws = new WebSocket(getWebSocketUrl());
      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        if (!closedByUser) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
      ws.onerror = () => {
        ws?.close();
      };
      ws.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data) as CctvAlertEvent;
          if (data.type === "CCTV_ALERT") {
            setAlerts((prev) => [data, ...prev].slice(0, 100));
            notify(
              `CCTV ALERT [${data.camera_name}]: ${data.matched_person} (${(data.similarity * 100).toFixed(1)}%)`,
              "err"
            );
          }
        } catch {
          // ignore non-JSON ping frames
        }
      };
    };

    connect();
    return () => {
      closedByUser = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [notify]);

  // Refresh fallback snapshot <img> every 1.2s for active cameras without HLS
  useEffect(() => {
    const hasActiveSnapshotCam = cameras.some((c) => c.is_active && !c.hls_url);
    if (!hasActiveSnapshotCam) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), 1200);
    return () => window.clearInterval(timer);
  }, [cameras]);

  async function handleAddCamera(e: FormEvent) {
    e.preventDefault();
    if (!camName.trim() || !rtspUrl.trim()) return;
    setAddingCam(true);
    try {
      const created = await createCamera(userId, {
        name: camName.trim(),
        rtsp_url: rtspUrl.trim(),
        hls_url: hlsUrl.trim() || undefined,
        watchlist_id: camWatchlistId || null,
        is_active: true,
      });
      setCameras((prev) => [created, ...prev]);
      setCamName("");
      setRtspUrl("");
      setHlsUrl("");
      notify(`Camera "${created.name}" added & activated`, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setAddingCam(false);
    }
  }

  async function handleToggle(cam: CameraRecord) {
    try {
      const updated = await toggleCamera(userId, cam.id, !cam.is_active);
      setCameras((prev) => prev.map((c) => (c.id === cam.id ? updated : c)));
      notify(
        `Camera "${updated.name}" ${updated.is_active ? "activated" : "paused"}`,
        "ok"
      );
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  async function handleDeleteCam(cam: CameraRecord) {
    try {
      await deleteCamera(userId, cam.id);
      setCameras((prev) => prev.filter((c) => c.id !== cam.id));
      notify(`Removed camera "${cam.name}"`, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  async function handleCreateWatchlist(e: FormEvent) {
    e.preventDefault();
    if (!wlName.trim()) return;
    try {
      const created = await createWatchlist(userId, wlName.trim());
      setWatchlists((prev) => [created, ...prev]);
      setSelectedWlId(created.id);
      setWlName("");
      notify(`Watchlist "${created.name}" created`, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  async function handleAddMember() {
    if (!selectedWlId || !memberPersonId) return;
    try {
      await addWatchlistMember(userId, selectedWlId, memberPersonId);
      setMemberPersonId("");
      await loadAll();
      notify("Subject added to watchlist", "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  const activeWatchlist = watchlists.find((w) => w.id === selectedWlId) || null;

  return (
    <div className="archive-scope" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 340px", gap: 18, alignItems: "start" }}>
      {/* Main Column: Active Camera Grid + Watchlist & Camera Config */}
      <div style={{ display: "grid", gap: 18 }}>
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
            <div>
              <h3 style={{ margin: 0 }}>Live RTSP / CCTV Surveillance Grid</h3>
              <div style={{ color: "var(--muted)", fontSize: "0.82rem", marginTop: 2 }}>
                In-memory FFmpeg RTSP stream decoding (2 FPS) · Watchlist-filtered AdaFace matching (≥75%)
              </div>
            </div>
            <span className={`badge ${wsConnected ? "completed" : "pending"}`}>
              {wsConnected ? "● WS ALERTS LIVE" : "○ WS RECONNECTING"}
            </span>
          </div>

          {cameras.length === 0 ? (
            <div style={{ color: "var(--muted)", fontSize: "0.88rem", padding: "18px 0" }}>
              No RTSP cameras configured yet. Add a camera below to start real-time surveillance.
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 14 }}>
              {cameras.map((cam) => (
                <div
                  key={cam.id}
                  style={{
                    border: `1px solid ${cam.is_active ? "var(--accent-border)" : "var(--border)"}`,
                    borderRadius: 6,
                    overflow: "hidden",
                    background: "var(--bg-elevated)",
                  }}
                >
                  <div style={{ aspectRatio: "16/9", background: "#05070b", position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {cam.hls_url ? (
                      <video
                        src={cam.hls_url}
                        controls
                        autoPlay
                        muted
                        playsInline
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    ) : cam.is_active ? (
                      <img
                        src={`${API_BASE}/api/v1/cameras/${cam.id}/snapshot?t=${tick}`}
                        alt={cam.name}
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.opacity = "0.25";
                        }}
                        onLoad={(e) => {
                          (e.currentTarget as HTMLImageElement).style.opacity = "1";
                        }}
                      />
                    ) : (
                      <span className="mono" style={{ color: "var(--muted)", fontSize: "0.78rem" }}>
                        FEED PAUSED
                      </span>
                    )}
                    <span
                      className={`badge ${cam.is_active ? "completed" : "pending"}`}
                      style={{ position: "absolute", top: 8, left: 8 }}
                    >
                      {cam.is_active ? "LIVE" : "PAUSED"}
                    </span>
                  </div>
                  <div style={{ padding: 10 }}>
                    <div style={{ fontWeight: 700, fontSize: "0.9rem" }}>{cam.name}</div>
                    <div className="mono" style={{ fontSize: "0.7rem", color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }}>
                      {cam.rtsp_url}
                    </div>
                    <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ flex: 1, padding: "5px 8px", fontSize: "0.76rem" }}
                        onClick={() => void handleToggle(cam)}
                      >
                        {cam.is_active ? "Pause Stream" : "Activate Stream"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                        onClick={() => void handleDeleteCam(cam)}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Add RTSP Camera */}
        <div className="card">
          <h4 style={{ marginTop: 0 }}>Add RTSP Camera Feed</h4>
          <form onSubmit={(e) => void handleAddCamera(e)} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
            <input
              className="input"
              value={camName}
              onChange={(e) => setCamName(e.target.value)}
              placeholder="Camera Name (e.g. Main Gate)"
              required
            />
            <input
              className="input"
              value={rtspUrl}
              onChange={(e) => setRtspUrl(e.target.value)}
              placeholder="rtsp://user:pass@ip:554/stream"
              required
            />
            <input
              className="input"
              value={hlsUrl}
              onChange={(e) => setHlsUrl(e.target.value)}
              placeholder="Optional HLS .m3u8 URL (for <video>)"
            />
            <select
              className="select"
              value={camWatchlistId}
              onChange={(e) => setCamWatchlistId(e.target.value)}
            >
              <option value="">All Watchlists (User Default)</option>
              {watchlists.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
            <button type="submit" className="btn" disabled={addingCam}>
              {addingCam ? "Starting..." : "+ Add & Activate Camera"}
            </button>
          </form>
        </div>

        {/* Watchlist Management */}
        <div className="card">
          <h4 style={{ marginTop: 0 }}>CCTV Watchlists</h4>
          <form onSubmit={(e) => void handleCreateWatchlist(e)} style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <input
              className="input"
              style={{ maxWidth: 260 }}
              value={wlName}
              onChange={(e) => setWlName(e.target.value)}
              placeholder="New watchlist name..."
            />
            <button type="submit" className="btn btn-secondary">
              + Create Watchlist
            </button>
          </form>

          {watchlists.length > 0 && (
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <select
                  className="select"
                  style={{ maxWidth: 240 }}
                  value={selectedWlId}
                  onChange={(e) => setSelectedWlId(e.target.value)}
                >
                  {watchlists.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.members.length})
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  style={{ maxWidth: 260 }}
                  value={memberPersonId}
                  onChange={(e) => setMemberPersonId(e.target.value)}
                >
                  <option value="">Select Person to Watch...</option>
                  {persons.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name || "Unnamed"} ({p.face_count} faces)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn"
                  disabled={!memberPersonId || !selectedWlId}
                  onClick={() => void handleAddMember()}
                >
                  + Add Subject
                </button>
                {activeWatchlist && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => {
                      void deleteWatchlist(userId, activeWatchlist.id).then(() => {
                        setSelectedWlId("");
                        void loadAll();
                      });
                    }}
                  >
                    Delete Watchlist
                  </button>
                )}
              </div>

              {activeWatchlist && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {activeWatchlist.members.map((m) => (
                    <div
                      key={m.person_id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "5px 9px",
                        borderRadius: 4,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      {m.primary_face_path && (
                        <img
                          src={storageUrl(m.primary_face_path)}
                          alt={m.name ?? "Subject"}
                          style={{ width: 26, height: 26, objectFit: "cover", borderRadius: 4 }}
                        />
                      )}
                      <Link to={`/persons/${m.person_id}`} style={{ fontSize: "0.8rem", color: "#E6EDF3", textDecoration: "none" }}>
                        {m.name || "Unnamed"}
                      </Link>
                      <button
                        type="button"
                        style={{ background: "transparent", border: "none", color: "#fca5a5", cursor: "pointer", padding: 0 }}
                        onClick={() => {
                          void removeWatchlistMember(userId, activeWatchlist.id, m.person_id).then(() => {
                            void loadAll();
                          });
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right Sidebar: Real-Time Alert Feed */}
      <div className="card" style={{ position: "sticky", top: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <h4 style={{ margin: 0 }}>Real-Time Alert Feed</h4>
          {alerts.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: "3px 8px", fontSize: "0.72rem" }}
              onClick={() => setAlerts([])}
            >
              Clear
            </button>
          )}
        </div>

        {alerts.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>
            Waiting for watchlist detections over WebSocket...
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10, maxHeight: "75vh", overflowY: "auto" }}>
            {alerts.map((a, idx) => (
              <div
                key={`${a.camera_id}-${a.person_id}-${idx}`}
                style={{
                  padding: 10,
                  borderRadius: 6,
                  background: "rgba(239, 68, 68, 0.1)",
                  border: "1px solid rgba(239, 68, 68, 0.4)",
                  display: "grid",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.75rem" }}>
                  <strong style={{ color: "#fca5a5" }}>{a.camera_name}</strong>
                  <span className="mono" style={{ color: "#3fb950" }}>
                    {(a.similarity * 100).toFixed(1)}%
                  </span>
                </div>
                {a.snapshot_jpeg_b64 && (
                  <img
                    src={`data:image/jpeg;base64,${a.snapshot_jpeg_b64}`}
                    alt={`Alert frame from ${a.camera_name}`}
                    style={{
                      width: "100%",
                      maxHeight: 140,
                      objectFit: "cover",
                      borderRadius: 4,
                      border: "1px solid var(--border)",
                    }}
                  />
                )}
                <Link
                  to={`/persons/${a.person_id}`}
                  style={{ fontWeight: 700, color: "#E6EDF3", textDecoration: "none", fontSize: "0.9rem" }}
                >
                  {a.matched_person} ↗
                </Link>
                <div className="mono" style={{ fontSize: "0.68rem", color: "var(--muted)" }}>
                  {new Date(a.timestamp).toLocaleTimeString()}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

