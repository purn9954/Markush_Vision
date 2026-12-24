import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

interface RescanBannerState {
  status: string;
  total: number;
  processed: number;
  updated: number;
  failed: number;
  stale_count?: number;
  model_version?: string;
}

export function RescanStatusBanner({ userId }: { userId: string }) {
  const [data, setData] = useState<RescanBannerState | null>(null);
  const [starting, setStarting] = useState(false);

  const idRef = useRef<number | null>(null);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch("/api/v1/admin/rescan-qdrant/status", {
          headers: { "X-User-Id": userId },
          credentials: "include",
        });
        if (!res.ok) return;
        const json = (await res.json()) as RescanBannerState;
        if (active) {
          setData(json);
          if (json.status !== "running" && (json.stale_count ?? 0) === 0) {
            if (idRef.current !== null) {
              window.clearInterval(idRef.current);
              idRef.current = null;
            }
          }
        }
      } catch {
        // Ignore transient network errors during background polling
      }
    };
    void poll();
    idRef.current = window.setInterval(() => void poll(), 30000);
    return () => {
      active = false;
      if (idRef.current !== null) {
        window.clearInterval(idRef.current);
        idRef.current = null;
      }
    };
  }, [userId]);

  if (!data) return null;
  const isRunning = data.status === "running";
  const stale = data.stale_count ?? 0;
  if (!isRunning && stale <= 0) return null;

  const pct = data.total > 0 ? Math.round((data.processed / data.total) * 100) : 0;

  async function handleStartRescan() {
    if (!userId || starting) return;
    setStarting(true);
    try {
      const res = await fetch("/api/v1/admin/rescan-qdrant?only_stale=true", {
        method: "POST",
        headers: { "X-User-Id": userId },
        credentials: "include",
      });
      if (res.ok) {
        const next = (await res.json()) as RescanBannerState;
        setData((prev) => ({ ...(prev ?? { total: 0, processed: 0, updated: 0, failed: 0 }), ...next, status: "running" }));
      }
    } catch {
      // Ignore transient errors
    } finally {
      setStarting(false);
    }
  }

  return (
    <div
      className="mono"
      role="status"
      aria-live="polite"
      style={{
        marginBottom: 14,
        padding: "10px 14px",
        borderRadius: 4,
        background: isRunning ? "rgba(37, 99, 235, 0.12)" : "rgba(251, 191, 36, 0.10)",
        border: `1px solid ${isRunning ? "rgba(59, 130, 246, 0.45)" : "rgba(251, 191, 36, 0.45)"}`,
        color: "#E5E7EB",
        fontSize: "0.78rem",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div>
          {isRunning ? (
            <span>
              <strong>QDRANT RESCAN RUNNING</strong> ({data.model_version || "adaface"}):{" "}
              {data.processed} / {data.total} ({pct}%) · {stale} stale remaining
            </span>
          ) : (
            <span>
              <strong>STALE VECTORS DETECTED:</strong> {stale} face(s) need re-embedding for{" "}
              <strong>{data.model_version || "active model"}</strong>.
            </span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {!isRunning && stale > 0 && (
            <button
              type="button"
              className="btn"
              disabled={starting}
              onClick={() => void handleStartRescan()}
              style={{ padding: "4px 10px", fontSize: "0.74rem" }}
            >
              {starting ? "Starting..." : "Start Rescan Now"}
            </button>
          )}
          <Link to="/settings" style={{ color: "#60A5FA", fontWeight: 600, textDecoration: "underline" }}>
            Open Settings →
          </Link>
        </div>
      </div>
      {isRunning && (
        <div className="progress-track" style={{ height: 4 }}>
          <div className="progress-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

