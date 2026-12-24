import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  cancelJob,
  getWikiSyncStatus,
  JobsListResponse,
  listJobs,
  pauseWikiSync,
  retryAllFailedJobs,
  retryFailedWikiSync,
  retryJob,
  startWikiSync,
  stopWikiSync,
  WikiSyncStatusResponse,
} from "../api";
import { EmptyState } from "../components/EmptyState";
import { useUi } from "../components/ToastContext";

interface Props {
  userId: string;
}

const STATUS_STYLE: Record<string, { color: string; bg: string; border: string }> = {
  pending: { color: "#F4B942", bg: "rgba(244, 185, 66, 0.12)", border: "rgba(244, 185, 66, 0.35)" },
  processing: { color: "#00C8FF", bg: "rgba(0, 200, 255, 0.12)", border: "rgba(0, 200, 255, 0.35)" },
  completed: { color: "#20D6A0", bg: "rgba(32, 214, 160, 0.12)", border: "rgba(32, 214, 160, 0.35)" },
  failed: { color: "#FF5263", bg: "rgba(255, 82, 99, 0.12)", border: "rgba(255, 82, 99, 0.35)" },
  cancelled: { color: "#8A9BB0", bg: "rgba(138, 155, 176, 0.12)", border: "rgba(138, 155, 176, 0.35)" },
};

export function JobsPage({ userId }: Props) {
  const { notify, setGlobalLoading } = useUi();
  const [data, setData] = useState<JobsListResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [retryingAll, setRetryingAll] = useState(false);
  const [wikiSync, setWikiSync] = useState<WikiSyncStatusResponse | null>(null);
  const [wikiBusy, setWikiBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [res, wres] = await Promise.all([
        listJobs(userId, statusFilter, 150),
        getWikiSyncStatus(userId),
      ]);
      setData(res);
      setWikiSync(wres);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to load jobs", "err");
    } finally {
      setLoading(false);
    }
  }, [userId, statusFilter, notify]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const hasActive =
    (data ? data.counts.pending + data.counts.processing > 0 : false) ||
    Boolean(wikiSync?.runner.running);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!autoRefresh) return;
    let inFlight = false;
    const intervalMs = hasActive ? 2500 : 8000;
    const timer = setInterval(() => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      void loadRef.current().finally(() => {
        inFlight = false;
      });
    }, intervalMs);
    return () => clearInterval(timer);
  }, [autoRefresh, hasActive]);

  const handleRetry = async (mediaId: string) => {
    try {
      await retryJob(userId, mediaId);
      notify("Job re-queued for processing.", "ok");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Retry failed", "err");
    }
  };

  const handleCancel = async (jobId: string) => {
    try {
      await cancelJob(userId, jobId);
      notify("Job cancelled.", "ok");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Cancel failed", "err");
    }
  };

  const handleRetryAllFailed = async () => {
    setRetryingAll(true);
    setGlobalLoading(true);
    try {
      const res = await retryAllFailedJobs(userId);
      notify(`Re-queued ${res.requeued_count} failed/cancelled job(s).`, "ok");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Bulk retry failed", "err");
    } finally {
      setRetryingAll(false);
      setGlobalLoading(false);
    }
  };

  const counts = data?.counts ?? { pending: 0, processing: 0, completed: 0, failed: 0, cancelled: 0 };
  const jobs = data?.jobs ?? [];

  return (
    <div className="archive-scope" style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      <div
        style={{
          padding: "16px 20px",
          background: "#10161E",
          border: "1px solid #263443",
          borderRadius: "4px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div>
          <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#00C8FF" }}>
            SYSTEM OPERATIONS // BACKGROUND QUEUE
          </div>
          <h1 style={{ margin: "4px 0 0", fontSize: "20px", fontWeight: 600, color: "#E6EDF3" }}>
            Background Jobs &amp; Sync Manager
          </h1>
          <p style={{ margin: "4px 0 0", fontSize: "13px", color: "#8A9BB0" }}>
            Monitor active, completed, failed, and cancelled media processing jobs in real time with retry and cancel controls.
          </p>
        </div>

        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "12px",
              color: "#E6EDF3",
              padding: "6px 10px",
              background: "#151D27",
              border: "1px solid #263443",
              borderRadius: "4px",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            <span>Live Auto-Refresh</span>
          </label>
          <button
            type="button"
            onClick={() => void load()}
            className="btn btn-secondary"
          >
            Refresh
          </button>
          {counts.failed + counts.cancelled > 0 && (
            <button
              type="button"
              disabled={retryingAll}
              onClick={() => void handleRetryAllFailed()}
              className="btn"
            >
              {retryingAll ? "Retrying..." : `Retry All Failed (${counts.failed + counts.cancelled})`}
            </button>
          )}
        </div>
      </div>

      {/* Bulk Resumable Wikipedia Sync Manager */}
      {wikiSync && (
        <div
          style={{
            background: "#10161E",
            border: "1px solid rgba(0, 200, 255, 0.35)",
            borderRadius: "4px",
            padding: "16px 20px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
            <div>
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#00C8FF" }}>
                RESUMABLE WIKIPEDIA SYNC QUEUE //{" "}
                {wikiSync.runner.running
                  ? wikiSync.runner.paused
                    ? "PAUSED"
                    : "RUNNING"
                  : "IDLE"}
              </div>
              <h2 style={{ margin: "2px 0 0", fontSize: "16px", color: "#E6EDF3" }}>
                Bulk Person Wikipedia Sync ({wikiSync.counts.synced} / {wikiSync.counts.total} synced ·{" "}
                {wikiSync.counts.pending} pending)
              </h2>
              {wikiSync.runner.current_person_name && (
                <div style={{ fontSize: "12px", color: "#20D6A0", marginTop: "3px", fontFamily: "'JetBrains Mono', monospace" }}>
                  ACTIVE: {wikiSync.runner.current_person_name}
                </div>
              )}
              {wikiSync.runner.last_message && (
                <div style={{ fontSize: "12px", color: "#8A9BB0", marginTop: "2px" }}>
                  {wikiSync.runner.last_message}
                </div>
              )}
            </div>

            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              {(!wikiSync.runner.running || wikiSync.runner.paused) && wikiSync.counts.pending > 0 && (
                <button
                  type="button"
                  disabled={wikiBusy}
                  onClick={() => {
                    setWikiBusy(true);
                    void startWikiSync(userId)
                      .then(() => {
                        notify("Started pending Wikipedia sync from next unsynced person.", "ok");
                        return load();
                      })
                      .catch((e) => notify((e as Error).message, "err"))
                      .finally(() => setWikiBusy(false));
                  }}
                  style={{
                    padding: "7px 14px",
                    borderRadius: "4px",
                    border: "1px solid #20D6A0",
                    background: "rgba(32, 214, 160, 0.14)",
                    color: "#20D6A0",
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: "11px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {wikiSync.runner.paused ? "RESUME SYNC" : "START PENDING SYNC"}
                </button>
              )}
              {wikiSync.runner.running && (
                <>
                  <button
                    type="button"
                    disabled={wikiBusy}
                    onClick={() => {
                      setWikiBusy(true);
                      void pauseWikiSync(userId)
                        .then(() => load())
                        .catch((e) => notify((e as Error).message, "err"))
                        .finally(() => setWikiBusy(false));
                    }}
                    style={{
                      padding: "7px 14px",
                      borderRadius: "4px",
                      border: "1px solid #F4B942",
                      background: "rgba(244, 185, 66, 0.14)",
                      color: "#F4B942",
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "11px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {wikiSync.runner.paused ? "RESUME" : "PAUSE"}
                  </button>
                  <button
                    type="button"
                    disabled={wikiBusy}
                    onClick={() => {
                      setWikiBusy(true);
                      void stopWikiSync(userId)
                        .then(() => {
                          notify("Stopping Wikipedia sync cleanly after current person.", "info");
                          return load();
                        })
                        .catch((e) => notify((e as Error).message, "err"))
                        .finally(() => setWikiBusy(false));
                    }}
                    style={{
                      padding: "7px 14px",
                      borderRadius: "4px",
                      border: "1px solid #FF5263",
                      background: "rgba(255, 82, 99, 0.14)",
                      color: "#FF5263",
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: "11px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    STOP
                  </button>
                </>
              )}
              {wikiSync.counts.failed + wikiSync.counts.skipped > 0 && (
                <button
                  type="button"
                  disabled={wikiBusy}
                  onClick={() => {
                    setWikiBusy(true);
                    void retryFailedWikiSync(userId)
                      .then((r) => {
                        notify(`Re-queued ${r.reset_count} failed/skipped person(s) to pending.`, "ok");
                        return load();
                      })
                      .catch((e) => notify((e as Error).message, "err"))
                      .finally(() => setWikiBusy(false));
                  }}
                  className="btn btn-secondary"
                >
                  Re-queue Failed/Skipped ({wikiSync.counts.failed + wikiSync.counts.skipped})
                </button>
              )}
            </div>
          </div>

          <div
            style={{
              height: "8px",
              background: "#080B0F",
              border: "1px solid #263443",
              borderRadius: "4px",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${wikiSync.counts.total > 0 ? ((wikiSync.counts.total - wikiSync.counts.pending) / wikiSync.counts.total) * 100 : 0}%`,
                height: "100%",
                background: "#20D6A0",
                transition: "width 0.3s ease",
              }}
            />
          </div>

          {wikiSync.pending_persons.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "10px", color: "#8A9BB0" }}>
                NEXT PENDING:
              </span>
              {wikiSync.pending_persons.slice(0, 8).map((p) => (
                <Link
                  key={p.id}
                  to={`/persons/${p.id}`}
                  style={{
                    padding: "3px 8px",
                    borderRadius: "4px",
                    background: "#080B0F",
                    border: "1px solid #263443",
                    color: "#E6EDF3",
                    fontSize: "11px",
                    textDecoration: "none",
                  }}
                >
                  {p.name ?? "Unnamed"}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      {/* KPI Strip */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "12px" }}>
        {[
          { key: "pending", label: "Pending", val: counts.pending, color: "#F4B942" },
          { key: "processing", label: "Processing", val: counts.processing, color: "#00C8FF" },
          { key: "completed", label: "Completed", val: counts.completed, color: "#20D6A0" },
          { key: "failed", label: "Failed", val: counts.failed, color: "#FF5263" },
          { key: "cancelled", label: "Cancelled", val: counts.cancelled, color: "#8A9BB0" },
        ].map((k) => (
          <div
            key={k.key}
            style={{
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: "4px",
              padding: "12px 14px",
            }}
          >
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", color: "#8A9BB0" }}>
              {k.label.toUpperCase()}
            </div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "22px", fontWeight: 700, color: k.color, marginTop: "4px" }}>
              {k.val}
            </div>
          </div>
        ))}
      </div>

      {/* Filter Tabs */}
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        {(["all", "pending", "processing", "completed", "failed", "cancelled"] as const).map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            style={{
              padding: "6px 12px",
              borderRadius: "4px",
              border: `1px solid ${statusFilter === st ? "#00C8FF" : "#263443"}`,
              background: statusFilter === st ? "rgba(0, 200, 255, 0.12)" : "#10161E",
              color: statusFilter === st ? "#00C8FF" : "#8A9BB0",
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: "11px",
              textTransform: "uppercase",
              cursor: "pointer",
            }}
          >
            {st}
          </button>
        ))}
      </div>

      {/* Jobs Table */}
      {loading && !data ? (
        <div className="card" style={{ textAlign: "center", color: "#8A9BB0" }}>
          LOADING BACKGROUND JOBS...
        </div>
      ) : jobs.length === 0 ? (
        <EmptyState
          title="No jobs found"
          description="No background processing jobs match the selected filter."
        />
      ) : (
        <div
          style={{
            background: "#10161E",
            border: "1px solid #263443",
            borderRadius: "4px",
            overflowX: "auto",
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #263443", color: "#8A9BB0", fontFamily: "'JetBrains Mono', monospace", fontSize: "11px", textAlign: "left" }}>
                <th style={{ padding: "10px 12px" }}>STATUS</th>
                <th style={{ padding: "10px 12px" }}>MEDIA FILE</th>
                <th style={{ padding: "10px 12px" }}>TYPE</th>
                <th style={{ padding: "10px 12px" }}>FACES</th>
                <th style={{ padding: "10px 12px" }}>ATTEMPTS</th>
                <th style={{ padding: "10px 12px" }}>CREATED</th>
                <th style={{ padding: "10px 12px" }}>DETAILS</th>
                <th style={{ padding: "10px 12px", textAlign: "right" }}>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const st = STATUS_STYLE[j.status] ?? STATUS_STYLE.pending;
                return (
                  <tr key={j.id} style={{ borderBottom: "1px solid #1C2632" }}>
                    <td style={{ padding: "10px 12px" }}>
                      <span
                        style={{
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: "10px",
                          color: st.color,
                          background: st.bg,
                          border: `1px solid ${st.border}`,
                          padding: "2px 7px",
                          borderRadius: "4px",
                          textTransform: "uppercase",
                        }}
                      >
                        {j.status}
                      </span>
                    </td>
                    <td style={{ padding: "10px 12px", color: "#E6EDF3", fontWeight: 600 }}>
                      {j.original_filename}
                    </td>
                    <td style={{ padding: "10px 12px", color: "#8A9BB0", fontFamily: "'JetBrains Mono', monospace" }}>
                      {j.media_type}
                    </td>
                    <td style={{ padding: "10px 12px", color: "#E6EDF3", fontFamily: "'JetBrains Mono', monospace" }}>
                      {j.faces_detected}
                    </td>
                    <td style={{ padding: "10px 12px", color: "#8A9BB0", fontFamily: "'JetBrains Mono', monospace" }}>
                      {j.attempts}/{j.max_attempts}
                    </td>
                    <td style={{ padding: "10px 12px", color: "#8A9BB0", fontFamily: "'JetBrains Mono', monospace", fontSize: "11px" }}>
                      {new Date(j.created_at).toLocaleString()}
                    </td>
                    <td style={{ padding: "10px 12px", color: "#FF5263", maxWidth: "240px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {j.last_error ?? "—"}
                    </td>
                    <td style={{ padding: "10px 12px", textAlign: "right", whiteSpace: "nowrap" }}>
                      {(j.status === "pending" || j.status === "processing") && (
                        <button
                          type="button"
                          onClick={() => void handleCancel(j.id)}
                          style={{
                            padding: "4px 9px",
                            borderRadius: "4px",
                            border: "1px solid rgba(255, 82, 99, 0.4)",
                            background: "rgba(255, 82, 99, 0.1)",
                            color: "#FF5263",
                            fontSize: "11px",
                            cursor: "pointer",
                          }}
                        >
                          Cancel
                        </button>
                      )}
                      {(j.status === "failed" || j.status === "cancelled") && (
                        <button
                          type="button"
                          onClick={() => void handleRetry(j.media_id)}
                          style={{
                            padding: "4px 9px",
                            borderRadius: "4px",
                            border: "1px solid #00C8FF",
                            background: "rgba(0, 200, 255, 0.12)",
                            color: "#00C8FF",
                            fontSize: "11px",
                            cursor: "pointer",
                          }}
                        >
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

