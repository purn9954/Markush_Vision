import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { DashboardStats, PersonRecord, getDashboardStats, listPersons, storageUrl } from "../api";
import { SkeletonGrid } from "../components/SkeletonGrid";

export function DashboardPage({ userId }: { userId: string }) {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [recentPersons, setRecentPersons] = useState<PersonRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [facesPerSec, setFacesPerSec] = useState<number>(0);
  const prevSampleRef = useRef<{ faces: number; ts: number } | null>(null);

  const fetchDashboard = (cancelledRef?: { current: boolean }) => {
    setLoading(true);
    setLoadError(null);
    Promise.all([getDashboardStats(userId), listPersons(userId, undefined, 6, 0)])
      .then(([s, p]) => {
        if (cancelledRef?.current) return;
        setStats(s);
        setRecentPersons(p);
        prevSampleRef.current = { faces: s.total_faces, ts: Date.now() };
      })
      .catch((err) => {
        if (cancelledRef?.current) return;
        setLoadError(err instanceof Error ? err.message : "Unable to reach backend API");
      })
      .finally(() => {
        if (!cancelledRef?.current) setLoading(false);
      });
  };

  useEffect(() => {
    const cancelledRef = { current: false };
    fetchDashboard(cancelledRef);
    return () => {
      cancelledRef.current = true;
    };
  }, [userId]);

  const isWorkerActive =
    stats !== null && stats.media_pending + stats.media_processing > 0;

  useEffect(() => {
    if (!isWorkerActive) {
      setFacesPerSec(0);
      return;
    }

    let inFlight = false;
    const timer = setInterval(async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const [s, p] = await Promise.all([
          getDashboardStats(userId),
          listPersons(userId, undefined, 6, 0),
        ]);
        const now = Date.now();
        if (prevSampleRef.current) {
          const dt = (now - prevSampleRef.current.ts) / 1000;
          const df = s.total_faces - prevSampleRef.current.faces;
          if (dt > 0.2 && df >= 0) {
            setFacesPerSec(Number((df / dt).toFixed(1)));
          }
        }
        prevSampleRef.current = { faces: s.total_faces, ts: now };
        setStats(s);
        setRecentPersons(p);
      } catch {
        // ignore transient poll errors
      } finally {
        inFlight = false;
      }
    }, 2500);

    return () => clearInterval(timer);
  }, [isWorkerActive, userId]);

  const workerPct =
    stats && stats.media_total > 0
      ? Math.round(((stats.media_completed + stats.media_failed) / stats.media_total) * 100)
      : 0;

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Dashboard</h2>

      {loadError && (
        <div
          className="error-banner"
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}
        >
          <span>Backend connection error: {loadError}</span>
          <button type="button" className="btn btn-secondary" onClick={() => fetchDashboard()}>
            Retry
          </button>
        </div>
      )}

      {isWorkerActive && stats && (
        <div className="card panel-accent">
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 10,
              marginBottom: 10,
            }}
          >
            <div>
              <div style={{ fontWeight: 700, fontSize: "1rem" }}>
                Live Background Worker Processing
              </div>
              <div style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: 2 }}>
                {(stats.media_completed + stats.media_failed).toLocaleString()} /{" "}
                {stats.media_total.toLocaleString()} media files · {stats.media_pending.toLocaleString()} pending ·{" "}
                {stats.media_processing} active
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span className="badge processing">{facesPerSec.toFixed(1)} faces/sec</span>
              <span className="badge completed">{workerPct}%</span>
            </div>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${workerPct}%` }} />
          </div>
        </div>
      )}

      <div className="stats-grid">
        <div className="stat-card">
          <div style={{ color: "var(--muted)", fontSize: "0.82rem" }}>Person Profiles</div>
          <div className="stat-value">
            {loading || !stats ? "…" : stats.total_persons.toLocaleString()}
          </div>
        </div>
        <div className="stat-card">
          <div style={{ color: "var(--muted)", fontSize: "0.82rem" }}>Total Face Appearances</div>
          <div className="stat-value">
            {loading || !stats ? "…" : stats.total_faces.toLocaleString()}
          </div>
        </div>
        <div className="stat-card">
          <div style={{ color: "var(--muted)", fontSize: "0.82rem" }}>With Name / Past Details</div>
          <div className="stat-value">
            {loading || !stats ? "…" : stats.documented_persons.toLocaleString()}
          </div>
        </div>
        <div className="stat-card">
          <div style={{ color: "var(--muted)", fontSize: "0.82rem" }}>Media Processed</div>
          <div className="stat-value">
            {loading || !stats
              ? "…"
              : `${stats.media_completed.toLocaleString()} / ${stats.media_total.toLocaleString()}`}
          </div>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Quick Actions</h3>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <Link to="/add-face" className="btn">
            Upload Image / Video (Auto-Detect)
          </Link>
          <Link to="/match" className="btn btn-secondary">
            Match a Face
          </Link>
          <Link to="/search" className="btn btn-secondary">
            Search People
          </Link>
          <Link to="/persons" className="btn btn-secondary">
            Open Person Data &amp; Add Past Details
          </Link>
          <Link to="/persons/new" className="btn btn-secondary">
            + Optional Manual Person
          </Link>
        </div>
      </div>

      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>Recent Person Profiles</h3>
          <Link to="/persons" style={{ color: "var(--accent)", fontSize: "0.9rem" }}>
            View all →
          </Link>
        </div>
        {loading ? (
          <SkeletonGrid count={6} />
        ) : recentPersons.length === 0 ? (
          <div style={{ color: "var(--muted)" }}>
            No profiles yet. Upload an image or video in Add Face to get started.
          </div>
        ) : (
          <div className="grid">
            {recentPersons.map((p) => (
              <Link key={p.id} to={`/persons/${p.id}`} className="person-card">
                {p.primary_face_path ? (
                  <img src={storageUrl(p.primary_face_path)} alt={p.name ?? "Unknown"} />
                ) : (
                  <div className="person-placeholder">No photo</div>
                )}
                <div className="person-meta">
                  <div className="person-name">{p.name ?? "Unnamed Person"}</div>
                  <div className="person-sub">{p.face_count} appearances</div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
