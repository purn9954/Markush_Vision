import { useCallback, useEffect, useState } from "react";
import { VirtualGrid } from "../components/ui/VirtualGrid";
import {
  MediaRecord,
  deleteMedia,
  listMedia,
  mediaFileUrl,
  reprocessMedia,
  verifyMediaHash,
} from "../api";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { MediaViewerModal } from "../components/MediaViewerModal";
import { SkeletonGrid } from "../components/SkeletonGrid";
import { useUi } from "../components/ToastContext";

export function MediaGalleryPage({ userId }: { userId: string }) {
  const { notify, setGlobalLoading } = useUi();
  const [items, setItems] = useState<MediaRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [viewingIdx, setViewingIdx] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmState, setConfirmState] = useState<
    | { kind: "single"; media: MediaRecord }
    | { kind: "bulk" }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  const PAGE_SIZE = 60;

  const load = useCallback(async () => {
    setLoading(true);
    setGlobalLoading(true);
    setError(null);
    try {
      const data = await listMedia(userId, {
        status: statusFilter || undefined,
        media_type: typeFilter || undefined,
        limit: PAGE_SIZE,
        offset: 0,
      });
      setItems(data);
      setHasMore(data.length === PAGE_SIZE);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
      setGlobalLoading(false);
    }
  }, [userId, statusFilter, typeFilter, setGlobalLoading]);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const next = await listMedia(userId, {
        status: statusFilter || undefined,
        media_type: typeFilter || undefined,
        limit: PAGE_SIZE,
        offset: items.length,
      });
      setItems((prev) => [...prev, ...next]);
      setHasMore(next.length === PAGE_SIZE);
    } catch (e) {
      notify((e as Error).message, "err");
    } finally {
      setLoadingMore(false);
    }
  }

  function handleDelete(m: MediaRecord) {
    setConfirmState({ kind: "single", media: m });
  }

  async function executeConfirmedDelete() {
    if (!confirmState) return;
    if (confirmState.kind === "single") {
      const m = confirmState.media;
      setConfirmState(null);
      try {
        await deleteMedia(userId, m.id);
        setItems((prev) => prev.filter((x) => x.id !== m.id));
        setSelectedIds((prev) => prev.filter((id) => id !== m.id));
        notify("Media deleted", "ok");
      } catch (e) {
        notify((e as Error).message, "err");
      }
      return;
    }

    setConfirmState(null);
    setBulkBusy(true);
    try {
      for (const id of selectedIds) {
        await deleteMedia(userId, id);
      }
      setItems((prev) => prev.filter((x) => !selectedIds.includes(x.id)));
      notify(`Deleted ${selectedIds.length} media item(s)`, "ok");
      setSelectedIds([]);
    } catch (e) {
      notify((e as Error).message, "err");
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleReprocess(m: MediaRecord) {
    try {
      await reprocessMedia(userId, m.id);
      setItems((prev) =>
        prev.map((x) => (x.id === m.id ? { ...x, status: "pending", faces_detected: 0 } : x))
      );
      notify(`Re-queued "${m.original_filename}"`, "info");
    } catch (e) {
      notify((e as Error).message, "err");
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  async function handleBulkReprocess() {
    if (selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      for (const id of selectedIds) {
        await reprocessMedia(userId, id);
      }
      setItems((prev) =>
        prev.map((x) =>
          selectedIds.includes(x.id) ? { ...x, status: "pending", faces_detected: 0 } : x
        )
      );
      notify(`Re-queued ${selectedIds.length} media item(s)`, "info");
      setSelectedIds([]);
    } catch (e) {
      notify((e as Error).message, "err");
    } finally {
      setBulkBusy(false);
    }
  }

  function handleBulkDelete() {
    if (selectedIds.length === 0) return;
    setConfirmState({ kind: "bulk" });
  }

  return (
    <div className="archive-scope">
      <ConfirmDialog
        open={confirmState !== null}
        title={confirmState?.kind === "bulk" ? "Delete Selected Media?" : "Delete Media File?"}
        message={
          confirmState?.kind === "bulk"
            ? `Delete ${selectedIds.length} selected media item(s) and their detected faces?`
            : `Delete "${confirmState?.kind === "single" ? confirmState.media.original_filename : ""}" and its detected faces?`
        }
        confirmLabel="Delete"
        onConfirm={() => void executeConfirmedDelete()}
        onCancel={() => setConfirmState(null)}
      />
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 16,
        }}
      >
        <div>
          <h2 style={{ margin: 0 }}>Bulk Media Gallery</h2>
          <p style={{ color: "var(--muted)", margin: "4px 0 0", fontSize: "0.88rem" }}>
            Inspect, view, re-process, or multi-select &amp; bulk delete uploaded or folder-imported media.
          </p>
        </div>
        <button className="btn btn-secondary" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      <div
        className="card"
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          alignItems: "center",
          padding: "12px 16px",
        }}
      >
        <select
          className="select"
          style={{ width: 170 }}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">Status: All</option>
          <option value="completed">Completed</option>
          <option value="pending">Pending</option>
          <option value="processing">Processing</option>
          <option value="failed">Failed</option>
        </select>

        <select
          className="select"
          style={{ width: 160 }}
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
        >
          <option value="">Type: All</option>
          <option value="image">Images</option>
          <option value="video">Videos</option>
        </select>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {loading ? (
        <SkeletonGrid count={8} />
      ) : items.length === 0 ? (
        <div className="card" style={{ color: "var(--muted)" }}>
          No media files found for this filter.
        </div>
      ) : (
        <VirtualGrid
          items={items}
          minColWidth={220}
          gap={14}
          estimateRowHeight={350}
          getKey={(m) => m.id}
          renderItem={(m, idx) => {
            const isChecked = selectedIds.includes(m.id);
            return (
              <div className="card-select-wrap">
                <button
                  type="button"
                  className={`card-checkbox ${isChecked ? "checked" : ""}`}
                  onClick={() => toggleSelect(m.id)}
                  title="Select media"
                >
                  {isChecked ? "✓" : ""}
                </button>
                <div className="person-card">
                  <div
                    style={{ cursor: "pointer" }}
                    onClick={() => setViewingIdx(idx)}
                    title="Click to view original media"
                  >
                    {m.media_type === "image" ? (
                      <img
                        src={mediaFileUrl(m.id, userId)}
                        alt={m.original_filename}
                        loading="lazy"
                      />
                    ) : (
                      <div className="person-placeholder" style={{ fontWeight: 700 }}>
                        ▶ VIDEO
                      </div>
                    )}
                  </div>
                  <div className="person-meta">
                    <div className="person-name" title={m.original_filename}>
                      {m.original_filename}
                    </div>
                    <div
                      className="person-sub"
                      style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }}
                    >
                      <span>{m.faces_detected} faces</span>
                      <span className={`badge ${m.status}`}>{m.status}</span>
                    </div>
                    <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                      <button
                        className="btn btn-secondary"
                        style={{ padding: "4px 8px", fontSize: "0.74rem", flex: 1 }}
                        onClick={() => setViewingIdx(idx)}
                      >
                        View
                      </button>
                      <button
                        className="btn btn-secondary"
                        style={{ padding: "4px 8px", fontSize: "0.74rem", color: "#58A6FF" }}
                        onClick={() => {
                          void (async () => {
                            try {
                              const res = await verifyMediaHash(userId, m.id);
                              if (res.match) {
                                notify(
                                  `Integrity Verified (SHA-256: ${res.current_hash.slice(0, 12)}…)`,
                                  "ok"
                                );
                              } else {
                                notify(
                                  `TAMPER ALERT! Hash mismatch: expected ${res.original_hash.slice(0, 12)}…, got ${res.current_hash.slice(0, 12)}…`,
                                  "err"
                                );
                              }
                            } catch (err) {
                              notify((err as Error).message, "err");
                            }
                          })();
                        }}
                        title="Verify SHA-256 Evidence Chain of Custody"
                      >
                        Verify Integrity
                      </button>
                      <button
                        className="btn btn-secondary"
                        style={{ padding: "4px 8px", fontSize: "0.74rem" }}
                        onClick={() => void handleReprocess(m)}
                        title="Re-run face detection"
                      >
                        ↻
                      </button>
                      <button
                        className="btn btn-secondary"
                        style={{ padding: "4px 8px", fontSize: "0.74rem", color: "#fca5a5" }}
                        onClick={() => void handleDelete(m)}
                        title="Delete media"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          }}
        />
      )}

      {hasMore && (
        <div style={{ textAlign: "center", marginTop: 20 }}>
          <button
            className="btn btn-secondary"
            onClick={() => void loadMore()}
            disabled={loadingMore}
          >
            {loadingMore ? "Loading..." : "Load More Media"}
          </button>
        </div>
      )}

      {selectedIds.length > 0 && (
        <div className="bulk-bar">
          <span style={{ fontWeight: 700, fontSize: "0.9rem" }}>
            {selectedIds.length} selected
          </span>
          <button
            className="btn"
            disabled={bulkBusy}
            onClick={() => void handleBulkReprocess()}
          >
            Re-process Selected
          </button>
          <button
            className="btn btn-secondary"
            style={{ color: "#fca5a5" }}
            disabled={bulkBusy}
            onClick={() => void handleBulkDelete()}
          >
            Delete Selected
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => setSelectedIds([])}
          >
            Clear
          </button>
        </div>
      )}

      {viewingIdx !== null && items[viewingIdx] && (
        <MediaViewerModal
          userId={userId}
          mediaId={items[viewingIdx].id}
          mediaType={items[viewingIdx].media_type}
          filename={items[viewingIdx].original_filename}
          hasPrev={viewingIdx > 0}
          hasNext={viewingIdx < items.length - 1}
          onPrev={() => setViewingIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
          onNext={() =>
            setViewingIdx((i) => (i !== null && i < items.length - 1 ? i + 1 : i))
          }
          onClose={() => setViewingIdx(null)}
        />
      )}
    </div>
  );
}
