import { DragEvent, FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  MediaRecord,
  MediaSummary,
  StagedUploadResponse,
  commitStagedMedia,
  discardStagedMedia,
  getMediaStatus,
  getMediaSummary,
  importFolder,
  previewMedia,
  storageUrl,
  uploadMedia,
} from "../api";
import { FaceScanLoader } from "../components/FaceScanLoader";
import { LiveCameraPanel } from "../components/LiveCameraPanel";
import { useUi } from "../components/ToastContext";

interface StagedItem extends StagedUploadResponse {
  selected: number[];
  committing?: boolean;
}

export function AddFacePage({ userId }: { userId: string }) {
  const { notify, setGlobalLoading } = useUi();
  const [reviewBeforeSave, setReviewBeforeSave] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [stagedItems, setStagedItems] = useState<StagedItem[]>([]);
  const [jobs, setJobs] = useState<MediaRecord[]>([]);
  const [folderPath, setFolderPath] = useState("");
  const [importing, setImporting] = useState(false);
  const [summary, setSummary] = useState<MediaSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasActiveJobs = jobs.some((j) => j.status === "pending" || j.status === "processing");
  const hasActiveBulk = summary !== null && summary.pending + summary.processing > 0;

  const refreshSummary = useCallback(async () => {
    try {
      const s = await getMediaSummary(userId);
      setSummary(s);
    } catch {
      // ignore transient poll errors
    }
  }, [userId]);

  useEffect(() => {
    void refreshSummary();
  }, [refreshSummary]);

  useEffect(() => {
    if (!hasActiveBulk && !hasActiveJobs) return;
    const timer = setInterval(() => {
      void refreshSummary();
    }, 2000);
    return () => clearInterval(timer);
  }, [hasActiveBulk, hasActiveJobs, refreshSummary]);

  useEffect(() => {
    if (!hasActiveJobs) return;

    const timer = setInterval(async () => {
      const updated = await Promise.all(
        jobs.map(async (j) => {
          if (j.status === "pending" || j.status === "processing") {
            try {
              const next = await getMediaStatus(userId, j.id);
              if (next.status === "completed") {
                notify(
                  `${next.original_filename}: ${next.faces_detected} faces detected & profiled`,
                  "ok"
                );
              } else if (next.status === "failed") {
                notify(`${next.original_filename}: failed`, "err");
              }
              return next;
            } catch {
              return j;
            }
          }
          return j;
        })
      );
      setJobs(updated);
    }, 1500);

    return () => clearInterval(timer);
  }, [hasActiveJobs, jobs, userId, notify]);

  async function handleFolderImport(e: FormEvent) {
    e.preventDefault();
    if (!folderPath.trim()) return;
    setImporting(true);
    setGlobalLoading(true);
    setError(null);
    try {
      const res = await importFolder(userId, folderPath.trim());
      notify(
        `Queued ${res.imported_count} files (${res.images} images, ${res.videos} videos)`,
        "ok"
      );
      await refreshSummary();
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setImporting(false);
      setGlobalLoading(false);
    }
  }

  async function handleFilesList(fileArray: File[]) {
    if (fileArray.length === 0) return;
    const first = fileArray[0];
    if (first.type.startsWith("image/")) {
      setPreviewUrl(URL.createObjectURL(first));
    } else {
      setPreviewUrl(null);
    }

    setUploading(true);
    setGlobalLoading(true);
    setError(null);
    try {
      for (const file of fileArray) {
        const isImage = file.type.startsWith("image/");
        if (reviewBeforeSave && isImage) {
          const staged = await previewMedia(userId, file);
          setStagedItems((prev) => [
            {
              ...staged,
              selected: staged.faces.map((f) => f.index),
            },
            ...prev,
          ]);
          notify(
            `${staged.filename}: ${staged.faces.length} face(s) detected — select which to save`,
            "info"
          );
        } else {
          const res = await uploadMedia(userId, file);
          const initial = await getMediaStatus(userId, res.media_id);
          setJobs((prev) => [initial, ...prev]);
        }
      }
      await refreshSummary();
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setUploading(false);
      setGlobalLoading(false);
    }
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    await handleFilesList(Array.from(files));
  }

  function toggleFaceSelection(stagingId: string, faceIdx: number) {
    setStagedItems((prev) =>
      prev.map((item) => {
        if (item.staging_id !== stagingId) return item;
        const exists = item.selected.includes(faceIdx);
        return {
          ...item,
          selected: exists
            ? item.selected.filter((i) => i !== faceIdx)
            : [...item.selected, faceIdx],
        };
      })
    );
  }

  function setSelectionPreset(stagingId: string, mode: "all" | "none" | "sharp") {
    setStagedItems((prev) =>
      prev.map((item) => {
        if (item.staging_id !== stagingId) return item;
        const next =
          mode === "all"
            ? item.faces.map((f) => f.index)
            : mode === "none"
            ? []
            : item.faces.filter((f) => f.quality_score >= 0.45).map((f) => f.index);
        return { ...item, selected: next };
      })
    );
  }

  async function handleCommitStaged(item: StagedItem) {
    setStagedItems((prev) =>
      prev.map((x) => (x.staging_id === item.staging_id ? { ...x, committing: true } : x))
    );
    setGlobalLoading(true);
    try {
      const res = await commitStagedMedia(userId, item.staging_id, item.selected);
      setStagedItems((prev) => prev.filter((x) => x.staging_id !== item.staging_id));
      await refreshSummary();
      if (res.discarded) {
        notify(`${item.filename}: all faces discarded`, "info");
      } else {
        notify(
          `${item.filename}: saved ${res.saved_faces} selected face(s) & deleted unselected`,
          "ok"
        );
      }
    } catch (err) {
      notify((err as Error).message, "err");
      setStagedItems((prev) =>
        prev.map((x) => (x.staging_id === item.staging_id ? { ...x, committing: false } : x))
      );
    } finally {
      setGlobalLoading(false);
    }
  }

  async function handleDiscardStaged(item: StagedItem) {
    try {
      await discardStagedMedia(userId, item.staging_id);
      setStagedItems((prev) => prev.filter((x) => x.staging_id !== item.staging_id));
      notify(`Discarded "${item.filename}"`, "info");
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  function handleDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragActive(false);
    void handleFiles(e.dataTransfer.files);
  }

  const bulkPct =
    summary && summary.total > 0
      ? Math.round(((summary.completed + summary.failed) / summary.total) * 100)
      : 0;

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Add Face (Review &amp; Bulk Upload)</h2>
      <p style={{ color: "var(--muted)", marginTop: -6 }}>
        Upload images to review &amp; select which detected faces to save (unselected faces are
        deleted), or use <strong>Server Folder Import</strong> for 7,000+ images.
      </p>

      {error && <div className="error-banner">{error}</div>}

      <LiveCameraPanel
        userId={userId}
        mode="add"
        onCameraStopAdd={(snapshots) => void handleFilesList(snapshots)}
      />

      {/* Browser Drag & Drop Upload with Review Toggle */}
      <div className="card">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            marginBottom: 14,
          }}
        >
          <h3 style={{ margin: 0 }}>Upload Images or Videos</h3>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: "0.86rem",
              cursor: "pointer",
              color: "var(--text)",
              background: "var(--surface-2)",
              padding: "6px 12px",
              borderRadius: 9,
              border: "1px solid var(--border)",
            }}
          >
            <input
              type="checkbox"
              checked={reviewBeforeSave}
              onChange={(e) => setReviewBeforeSave(e.target.checked)}
            />
            Ask &amp; select faces before saving to database
          </label>
        </div>

        <label
          className={`dropzone ${dragActive ? "drag-active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
        >
          <input
            type="file"
            accept="image/*,video/*"
            multiple
            style={{ display: "none" }}
            onChange={(e) => void handleFiles(e.target.files)}
            disabled={uploading}
          />
          <div style={{ fontSize: "1.08rem", fontWeight: 700 }}>
            {uploading
              ? "Detecting faces..."
              : dragActive
              ? "Drop files here to start AI scan"
              : "Drag & drop or click to upload Images or Videos"}
          </div>
          <div style={{ color: "var(--muted)", marginTop: 6, fontSize: "0.85rem" }}>
            {reviewBeforeSave
              ? "Images will pause for you to select which faces to add to the database"
              : "All detected faces will be saved automatically"}
          </div>
        </label>
      </div>

      {/* Interactive Staged Face Review Cards */}
      {stagedItems.map((item) => (
        <div
          key={item.staging_id}
          className="card"
          style={{ borderColor: "rgba(59, 130, 246, 0.5)" }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 10,
              marginBottom: 14,
            }}
          >
            <div>
              <h3 style={{ margin: 0 }}>
                Review Detected Faces: {item.filename} ({item.faces.length} found)
              </h3>
              <div style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: 3 }}>
                Selected <strong>{item.selected.length}</strong> of {item.faces.length} — unselected
                faces will be deleted
              </div>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: "5px 10px", fontSize: "0.78rem" }}
                onClick={() => setSelectionPreset(item.staging_id, "all")}
              >
                Select All
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: "5px 10px", fontSize: "0.78rem" }}
                onClick={() => setSelectionPreset(item.staging_id, "sharp")}
              >
                Sharp Only
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: "5px 10px", fontSize: "0.78rem" }}
                onClick={() => setSelectionPreset(item.staging_id, "none")}
              >
                Select None
              </button>
            </div>
          </div>

          {item.faces.length === 0 ? (
            <div style={{ color: "var(--muted)", marginBottom: 14 }}>
              No faces were detected in this image.
            </div>
          ) : (
            <div className="face-grid" style={{ marginBottom: 16 }}>
              {item.faces.map((f) => {
                const isSelected = item.selected.includes(f.index);
                const isSharp = f.quality_score >= 0.45;
                return (
                  <div
                    key={f.index}
                    className="face-tile"
                    onClick={() => toggleFaceSelection(item.staging_id, f.index)}
                    style={{
                      cursor: "pointer",
                      borderColor: isSelected ? "var(--accent)" : "var(--border)",
                      opacity: isSelected ? 1 : 0.45,
                      boxShadow: isSelected ? "0 0 12px rgba(59, 130, 246, 0.3)" : undefined,
                    }}
                  >
                    <div style={{ position: "relative" }}>
                      <img src={storageUrl(f.preview_path)} alt={`Face ${f.index + 1}`} />
                      <span
                        className={`card-checkbox ${isSelected ? "checked" : ""}`}
                        style={{ opacity: 1 }}
                      >
                        {isSelected ? "✓" : ""}
                      </span>
                      <span
                        className={`badge ${isSharp ? "completed" : "pending"}`}
                        style={{
                          position: "absolute",
                          bottom: 6,
                          left: 6,
                          padding: "2px 6px",
                          fontSize: "0.64rem",
                          background: "rgba(11, 15, 23, 0.85)",
                        }}
                      >
                        {isSharp ? "Sharp" : "Blurry"}
                      </span>
                    </div>
                    <div>
                      <div style={{ fontWeight: 600, color: "var(--text)", fontSize: "0.74rem" }}>
                        {f.matched_person
                          ? `Match: ${f.matched_person.name ?? "Unnamed"} (${Math.round(
                              f.matched_person.similarity * 100
                            )}%)`
                          : "New Person"}
                      </div>
                      <div>Conf: {(f.det_confidence * 100).toFixed(0)}%</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            <button
              type="button"
              className="btn"
              disabled={item.committing}
              onClick={() => void handleCommitStaged(item)}
            >
              {item.committing
                ? "Saving..."
                : `Save Selected (${item.selected.length}) & Delete Others`}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ color: "#fca5a5" }}
              disabled={item.committing}
              onClick={() => void handleDiscardStaged(item)}
            >
              Discard All
            </button>
          </div>
        </div>
      ))}

      {/* Option 3: Server-Side Folder Import */}
      <form className="card" onSubmit={(e) => void handleFolderImport(e)}>
        <h3 style={{ marginTop: 0 }}>Server Folder Bulk Import (7,000+ Images)</h3>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <input
            className="input"
            style={{ flex: 1, minWidth: 260 }}
            value={folderPath}
            onChange={(e) => setFolderPath(e.target.value)}
            placeholder="/home/purn/my_7000_images"
          />
          <button type="submit" className="btn" disabled={importing || !folderPath.trim()}>
            {importing ? "Scanning & Queuing..." : "Import Folder"}
          </button>
        </div>
      </form>

      {/* Overall Bulk Progress Bar */}
      {summary && summary.total > 0 && (
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>Overall Processing Progress</h3>
            <span className={`badge ${hasActiveBulk ? "processing" : "completed"}`}>
              {bulkPct}% ({summary.completed + summary.failed} / {summary.total})
            </span>
          </div>
          <div className="progress-track" style={{ marginBottom: 10 }}>
            <div className="progress-fill" style={{ width: `${bulkPct}%` }} />
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 16, fontSize: "0.84rem", color: "var(--muted)" }}>
            <span>Completed: <strong style={{ color: "var(--ok)" }}>{summary.completed}</strong></span>
            <span>Pending: <strong style={{ color: "var(--warn)" }}>{summary.pending}</strong></span>
            <span>Processing: <strong style={{ color: "var(--accent)" }}>{summary.processing}</strong></span>
            <span>Failed: <strong style={{ color: "var(--err)" }}>{summary.failed}</strong></span>
            <span>Faces Saved: <strong style={{ color: "var(--text)" }}>{summary.total_faces_detected}</strong></span>
          </div>
        </div>
      )}

      {(uploading || hasActiveJobs || hasActiveBulk) && (
        <FaceScanLoader previewUrl={previewUrl} mode="detect" />
      )}

      {jobs.length > 0 && (
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0 }}>Recent Auto-Saved Uploads</h3>
            <Link to="/persons" className="btn btn-secondary">
              View Person Profiles →
            </Link>
          </div>
          <div style={{ marginTop: 12 }}>
            {jobs.map((j) => (
              <div
                key={j.id}
                style={{
                  padding: "12px 0",
                  borderBottom: "1px solid var(--border)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 8,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{j.original_filename}</div>
                    <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                      {j.media_type} · {j.faces_detected} faces detected
                      {j.error_message ? ` · ${j.error_message}` : ""}
                    </div>
                  </div>
                  <span className={`badge ${j.status}`}>{j.status}</span>
                </div>
                <div className="progress-track">
                  <div
                    className={`progress-fill ${
                      j.status === "pending" || j.status === "processing" ? "indeterminate" : ""
                    }`}
                    style={
                      j.status === "completed"
                        ? { width: "100%" }
                        : j.status === "failed"
                        ? { width: "100%", background: "var(--err)" }
                        : undefined
                    }
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
