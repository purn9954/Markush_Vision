import { DragEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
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
  reprocessMedia,
  storageUrl,
  updatePersonDetails,
  uploadMedia,
} from "../api";
import { FaceDetectionOverlay } from "../components/FaceDetectionOverlay";
import { FaceScanLoader } from "../components/FaceScanLoader";
import { LiveCameraPanel } from "../components/LiveCameraPanel";
import { useUi } from "../components/ToastContext";

interface FaceDraftDetails {
  name: string;
  location: string;
  occupation: string;
  tags: string;
  bio: string;
}

interface StagedItem extends StagedUploadResponse {
  previewImageUrl: string;
  selected: number[];
  focusedFaceIdx: number;
  drafts: Record<number, FaceDraftDetails>;
  committing?: boolean;
}

type IngestTab = "upload" | "camera" | "bulk";

const EMPTY_DRAFT: FaceDraftDetails = {
  name: "",
  location: "",
  occupation: "",
  tags: "",
  bio: "",
};

export function AddFacePage({ userId }: { userId: string }) {
  const { notify, setGlobalLoading } = useUi();
  const [activeTab, setActiveTab] = useState<IngestTab>("upload");
  const [dragActive, setDragActive] = useState(false);
  const [reviewBeforeSave, setReviewBeforeSave] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [stagedItems, setStagedItems] = useState<StagedItem[]>([]);
  const [savedLinks, setSavedLinks] = useState<Array<{ personId: string; label: string }>>([]);
  const [jobs, setJobs] = useState<MediaRecord[]>([]);
  const [folderPath, setFolderPath] = useState("");
  const [importing, setImporting] = useState(false);
  const [summary, setSummary] = useState<MediaSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failedFiles, setFailedFiles] = useState<Array<{ name: string; reason: string }>>([]);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number; filename: string } | null>(null);
  const [jobsPage, setJobsPage] = useState(1);
  const JOBS_PAGE_SIZE = 20;
  const cancelUploadRef = useRef(false);

  const refreshSummary = useCallback(async () => {
    try {
      const s = await getMediaSummary(userId);
      setSummary(s);
    } catch {
      // Ignore transient polling errors
    }
  }, [userId]);

  useEffect(() => {
    void refreshSummary();
  }, [refreshSummary]);

  const hasActiveJobs = jobs.some((j) => j.status === "pending" || j.status === "processing");
  const hasActiveBulk = summary ? summary.pending > 0 || summary.processing > 0 : false;

  useEffect(() => {
    if (!hasActiveBulk) return;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      void refreshSummary().finally(() => {
        inFlight = false;
      });
    }, 2500);
    return () => clearInterval(timer);
  }, [hasActiveBulk, refreshSummary]);

  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;

  useEffect(() => {
    if (!hasActiveJobs) return;
    let inFlight = false;
    const timer = setInterval(async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const current = jobsRef.current;
        const activeIds = new Set(
          current
            .filter((j) => j.status === "pending" || j.status === "processing")
            .slice(0, 12)
            .map((j) => j.id)
        );
        const updated = await Promise.all(
          current.map(async (j) => {
            if (activeIds.has(j.id)) {
              try {
                const next = await getMediaStatus(userId, j.id);
                if (next.status === "completed") {
                  notify(`"${next.original_filename}" complete (${next.faces_detected} face(s))`, "ok");
                } else if (next.status === "failed") {
                  notify(`"${next.original_filename}" failed`, "err");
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
        await refreshSummary();
      } finally {
        inFlight = false;
      }
    }, 2500);

    return () => clearInterval(timer);
  }, [hasActiveJobs, userId, notify]);

  async function handleFolderImport(e: FormEvent) {
    e.preventDefault();
    if (!folderPath.trim()) return;
    setImporting(true);
    setGlobalLoading(true);
    setError(null);
    try {
      const res = await importFolder(userId, folderPath.trim());
      notify(`Queued ${res.imported_count} files (${res.images} images, ${res.videos} videos)`, "ok");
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

    cancelUploadRef.current = false;
    setActiveTab("upload");
    setUploading(true);
    setGlobalLoading(true);
    setError(null);
    setFailedFiles([]);
    setUploadProgress({ done: 0, total: fileArray.length, filename: fileArray[0]?.name ?? "" });

    let processedCount = 0;
    let failedCount = 0;
    const isBulkBatch = fileArray.length > 10;

    try {
      if (isBulkBatch) {
        // Bounded 4-worker concurrent background queue so 50..10,000+ files never freeze the UI or drop on 1 bad file
        if (reviewBeforeSave) {
          notify(`Batch of ${fileArray.length} files queued directly to background workers (4 concurrent).`, "info");
        }
        let cursor = 0;
        const workers = Array.from({ length: 4 }, async () => {
          while (!cancelUploadRef.current) {
            const idx = cursor++;
            if (idx >= fileArray.length) break;
            const file = fileArray[idx];
            if (file.type.startsWith("image/")) {
              setPreviewUrl(URL.createObjectURL(file));
            }
            try {
              const res = await uploadMedia(userId, file);
              const initial = await getMediaStatus(userId, res.media_id);
              setJobs((prev) => [initial, ...prev].slice(0, 200));
            } catch (err) {
              failedCount += 1;
              setFailedFiles((prev) => [...prev, { name: file.name, reason: (err as Error).message }].slice(0, 100));
            } finally {
              processedCount += 1;
              if (processedCount % 5 === 0 || processedCount === fileArray.length) {
                setUploadProgress({ done: processedCount, total: fileArray.length, filename: file.name });
                void refreshSummary();
              }
            }
          }
        });
        await Promise.all(workers);
      } else {
        for (let i = 0; i < fileArray.length; i += 1) {
          if (cancelUploadRef.current) break;
          const file = fileArray[i];
          setUploadProgress({ done: i, total: fileArray.length, filename: file.name });
          const isImage = file.type.startsWith("image/");
          if (isImage) {
            setPreviewUrl(URL.createObjectURL(file));
          }
          try {
            if (reviewBeforeSave && isImage) {
              const previewImageUrl = URL.createObjectURL(file);
              const staged = await previewMedia(userId, file);
              if (staged.faces.length === 0) {
                if (fileArray.length <= 5) {
                  notify(`"${file.name}": 0 faces detected`, "info");
                }
              } else {
                const initialDrafts: Record<number, FaceDraftDetails> = {};
                staged.faces.forEach((f) => {
                  initialDrafts[f.index] = {
                    ...EMPTY_DRAFT,
                    name: f.matched_person?.name ?? "",
                  };
                });
                setStagedItems((prev) => [
                  {
                    ...staged,
                    previewImageUrl,
                    selected: staged.faces.map((f) => f.index),
                    focusedFaceIdx: 0,
                    drafts: initialDrafts,
                  },
                  ...prev,
                ]);
              }
            } else {
              const res = await uploadMedia(userId, file);
              const initial = await getMediaStatus(userId, res.media_id);
              setJobs((prev) => [initial, ...prev].slice(0, 200));
              if (fileArray.length <= 5) {
                notify(`Queued "${file.name}" for background processing`, "info");
              }
            }
          } catch (fileErr) {
            failedCount += 1;
            setFailedFiles((prev) => [...prev, { name: file.name, reason: (fileErr as Error).message }].slice(0, 100));
            if (fileArray.length <= 5) {
              notify(`"${file.name}" failed: ${(fileErr as Error).message}`, "err");
            }
          }
          processedCount += 1;
          setUploadProgress({ done: processedCount, total: fileArray.length, filename: file.name });
        }
      }

      if (fileArray.length > 5) {
        notify(
          cancelUploadRef.current
            ? `Cancelled · Queued ${processedCount - failedCount}/${fileArray.length} (${failedCount} failed)`
            : `Queued ${processedCount - failedCount}/${fileArray.length} file(s)${failedCount > 0 ? ` (${failedCount} failed)` : ""}`,
          cancelUploadRef.current || failedCount > 0 ? "info" : "ok"
        );
      }
      await refreshSummary();
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setUploading(false);
      setUploadProgress(null);
      setGlobalLoading(false);
    }
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    await handleFilesList(Array.from(files));
  }

  function toggleFaceSelection(stagingId: string, faceIndex: number) {
    setStagedItems((prev) =>
      prev.map((item) => {
        if (item.staging_id !== stagingId) return item;
        const exists = item.selected.includes(faceIndex);
        const nextSelected = exists
          ? item.selected.filter((i) => i !== faceIndex)
          : [...item.selected, faceIndex];
        return { ...item, selected: nextSelected };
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

  function updateFaceDraft(stagingId: string, faceIndex: number, patch: Partial<FaceDraftDetails>) {
    setStagedItems((prev) =>
      prev.map((item) => {
        if (item.staging_id !== stagingId) return item;
        const current = item.drafts[faceIndex] ?? EMPTY_DRAFT;
        return {
          ...item,
          drafts: {
            ...item.drafts,
            [faceIndex]: { ...current, ...patch },
          },
        };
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

      const newLinks: Array<{ personId: string; label: string }> = [];
      if (res.saved_persons && res.saved_persons.length > 0) {
        for (const sp of res.saved_persons) {
          const draft = item.drafts[sp.index];
          if (draft) {
            const hasAnyDetail =
              draft.name.trim() ||
              draft.location.trim() ||
              draft.occupation.trim() ||
              draft.bio.trim() ||
              draft.tags.trim();
            if (hasAnyDetail) {
              const tags = draft.tags
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean);
              await updatePersonDetails(userId, sp.person_id, {
                name: draft.name.trim() || undefined,
                location: draft.location.trim() || undefined,
                occupation: draft.occupation.trim() || undefined,
                bio: draft.bio.trim() || undefined,
                tags: tags.length > 0 ? tags : undefined,
              });
            }
            newLinks.push({
              personId: sp.person_id,
              label: draft.name.trim() || `FACE-${String(sp.index + 1).padStart(3, "0")}`,
            });
          }
        }
      }

      if (newLinks.length > 0) {
        setSavedLinks((prev) => [...newLinks, ...prev].slice(0, 12));
      }

      setStagedItems((prev) => prev.filter((x) => x.staging_id !== item.staging_id));
      await refreshSummary();
      if (res.discarded) {
        notify(`${item.filename}: all faces discarded`, "info");
      } else {
        notify(`${item.filename}: saved ${res.saved_faces} face(s) & person details`, "ok");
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

  async function handleRetryJob(job: MediaRecord) {
    try {
      await reprocessMedia(userId, job.id);
      setJobs((prev) =>
        prev.map((x) =>
          x.id === job.id ? { ...x, status: "pending", error_message: null, faces_detected: 0 } : x
        )
      );
      notify(`Re-queued "${job.original_filename}"`, "info");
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
    <div className="archive-scope">
      {/* Header & Live Telemetry Strip */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-end",
          gap: 12,
          marginBottom: 14,
        }}
      >
        <div>
          <h2 style={{ margin: 0 }}>Ingest &amp; Add Face Console</h2>
          <div style={{ color: "var(--muted)", fontSize: "0.85rem", marginTop: 3 }}>
            Detect faces, inspect clean viewports, and write person details before saving to database.
          </div>
        </div>

        {summary && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <span className="badge completed">SAVED FACES: {summary.total_faces_detected}</span>
            <span className="badge">MEDIA: {summary.completed}/{summary.total}</span>
            {(summary.pending > 0 || summary.processing > 0) && (
              <span className="badge processing">
                ACTIVE: {summary.pending + summary.processing}
              </span>
            )}
            {summary.failed > 0 && <span className="badge failed">FAILED: {summary.failed}</span>}
          </div>
        )}
      </div>

      {error && <div className="error-banner">{error}</div>}

      {/* Mode Switcher Bar */}
      <div
        className="card"
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          padding: "10px 14px",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <button
            type="button"
            className={`btn ${activeTab === "upload" ? "" : "btn-secondary"}`}
            onClick={() => setActiveTab("upload")}
          >
            1. Upload &amp; Write Details ({stagedItems.length})
          </button>
          <button
            type="button"
            className={`btn ${activeTab === "camera" ? "" : "btn-secondary"}`}
            onClick={() => setActiveTab("camera")}
          >
            2. Live Camera Capture
          </button>
          <button
            type="button"
            className={`btn ${activeTab === "bulk" ? "" : "btn-secondary"}`}
            onClick={() => setActiveTab("bulk")}
          >
            3. Server Folder Bulk Import
          </button>
        </div>

        {activeTab === "upload" && (
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: "0.8rem",
              cursor: "pointer",
              color: "var(--text)",
              background: "var(--bg-elevated)",
              padding: "5px 10px",
              borderRadius: 4,
              border: "1px solid var(--border)",
            }}
          >
            <input
              type="checkbox"
              checked={reviewBeforeSave}
              onChange={(e) => setReviewBeforeSave(e.target.checked)}
            />
            Review &amp; write details before saving
          </label>
        )}
      </div>

      {/* TAB 1: UPLOAD & WRITE DETAILS */}
      {activeTab === "upload" && (
        <>
          <div className="card" style={stagedItems.length > 0 && !uploading ? { padding: "12px 14px" } : undefined}>
            <div
              className="mono"
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                marginBottom: 10,
                fontSize: "0.72rem",
                color: "var(--muted)",
              }}
            >
              {[
                "1. SCRFD Detect",
                "2. Align 112×112",
                "3. AdaFace Embed",
                "4. Qdrant Upsert",
              ].map((step, idx) => (
                <span
                  key={step}
                  style={{
                    padding: "3px 8px",
                    borderRadius: 4,
                    border: `1px solid ${uploading ? "rgba(59, 130, 246, 0.45)" : "var(--border)"}`,
                    background: uploading ? "rgba(37, 99, 235, 0.12)" : "var(--bg-elevated)",
                    color: uploading ? "#93C5FD" : "var(--muted)",
                  }}
                >
                  {step}
                  {idx < 3 ? " →" : ""}
                </span>
              ))}
            </div>
            <label
              className={`dropzone ${dragActive ? "drag-active" : ""}`}
              style={stagedItems.length > 0 && !uploading ? { padding: "16px 14px" } : undefined}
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
              <div style={{ fontSize: stagedItems.length > 0 ? "0.9rem" : "1rem", fontWeight: 600 }}>
                {uploading
                  ? "Running SCRFD detection & quality analysis..."
                  : dragActive
                  ? "Drop media files to begin ingestion"
                  : stagedItems.length > 0
                  ? "Drop or click to add more Images or Videos"
                  : "Drag & drop or click to upload Images or Videos"}
              </div>
              <div className="mono" style={{ color: "var(--muted)", marginTop: 4, fontSize: "0.73rem" }}>
                {reviewBeforeSave
                  ? "REVIEW MODE: INSPECT PHOTO, SELECT FACES & WRITE PERSON DETAILS"
                  : "AUTO MODE: ALL DETECTED FACES INDEXED AUTOMATICALLY"}
              </div>
            </label>
          </div>

          {uploading && uploadProgress && uploadProgress.total > 1 && (
            <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "10px 14px" }}>
              <span className="mono" style={{ fontSize: "0.8rem" }}>
                Batch Upload: {uploadProgress.done} / {uploadProgress.total} ({uploadProgress.filename})
              </span>
              <button
                type="button"
                className="btn btn-danger"
                style={{ padding: "4px 10px", fontSize: "0.75rem" }}
                onClick={() => {
                  cancelUploadRef.current = true;
                  notify("Stopping batch upload...", "info");
                }}
              >
                Cancel Upload
              </button>
            </div>
          )}

          {(uploading || hasActiveJobs) && (
            <FaceScanLoader
              previewUrl={previewUrl}
              mode="detect"
              activeFilename={uploadProgress?.filename}
              currentFileIndex={uploadProgress?.done}
              totalFiles={uploadProgress?.total}
            />
          )}

          {/* Failed Upload Details */}
          {failedFiles.length > 0 && (
            <details className="error-banner" style={{ padding: "10px 14px" }}>
              <summary className="mono" style={{ cursor: "pointer", fontSize: "0.78rem", fontWeight: 700 }}>
                {failedFiles.length} FAILED UPLOAD(S) — Click to inspect reasons
              </summary>
              <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: "0.78rem" }}>
                {failedFiles.map((f, idx) => (
                  <li key={`${f.name}-${idx}`}>
                    <strong>{f.name}</strong>: {f.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {/* Recently Saved Profiles Bar */}
          {savedLinks.length > 0 && (
            <div className="ok-banner" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <span className="mono" style={{ fontSize: "0.75rem", fontWeight: 700 }}>SAVED DOSSIERS:</span>
              {savedLinks.map((s) => (
                <Link key={s.personId} to={`/persons/${s.personId}`} className="btn btn-secondary" style={{ padding: "3px 9px", fontSize: "0.75rem" }}>
                  {s.label} →
                </Link>
              ))}
            </div>
          )}

          {/* 2-Column Staged Review & Write Details Workspace */}
          {stagedItems.map((item) => {
            const focusedFace = item.faces[item.focusedFaceIdx] ?? item.faces[0];
            const focusedDraft = focusedFace
              ? item.drafts[focusedFace.index] ?? EMPTY_DRAFT
              : EMPTY_DRAFT;
            const isFocusedSelected = focusedFace
              ? item.selected.includes(focusedFace.index)
              : false;

            return (
              <div key={item.staging_id} className="card panel-accent">
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    marginBottom: 14,
                    paddingBottom: 10,
                    borderBottom: "1px solid var(--border)",
                  }}
                >
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="badge processing">STAGED REVIEW</span>
                      <h3 style={{ margin: 0 }}>{item.filename}</h3>
                    </div>
                    <div className="mono" style={{ fontSize: "0.73rem", color: "var(--muted)", marginTop: 3 }}>
                      Selected {item.selected.length} / {item.faces.length} face(s) · Click a face to select &amp; write details
                    </div>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                      onClick={() => setSelectionPreset(item.staging_id, "all")}
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                      onClick={() => setSelectionPreset(item.staging_id, "sharp")}
                    >
                      Sharp Only
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                      onClick={() => setSelectionPreset(item.staging_id, "none")}
                    >
                      Select None
                    </button>
                  </div>
                </div>

                {/* Side-by-Side: Left = Clean Photo + Face Strip | Right = Write Person Details */}
                <div className="split-2col" style={{ marginBottom: 14 }}>
                  {/* Left: Clean Photo Viewport & Selectable Face Strip */}
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <FaceDetectionOverlay
                      src={item.previewImageUrl}
                      alt={item.filename}
                      faces={item.faces.map((f) => ({
                        bbox: f.bbox,
                        det_confidence: f.det_confidence,
                        matched: item.selected.includes(f.index),
                      }))}
                      selectedIdx={item.focusedFaceIdx}
                      onSelectFace={(next) => {
                        if (next !== null) {
                          setStagedItems((prev) =>
                            prev.map((x) =>
                              x.staging_id === item.staging_id ? { ...x, focusedFaceIdx: next } : x
                            )
                          );
                        }
                      }}
                    />

                    <div>
                      <div className="field-label">Detected Faces ({item.faces.length}) — Click to Edit Details</div>
                      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }}>
                        {item.faces.map((f, arrIdx) => {
                          const isSelected = item.selected.includes(f.index);
                          const isFocused = item.focusedFaceIdx === arrIdx;
                          const isSharp = f.quality_score >= 0.45;
                          const draftName = item.drafts[f.index]?.name?.trim();
                          return (
                            <div
                              key={f.index}
                              onClick={() =>
                                setStagedItems((prev) =>
                                  prev.map((x) =>
                                    x.staging_id === item.staging_id ? { ...x, focusedFaceIdx: arrIdx } : x
                                  )
                                )
                              }
                              style={{
                                minWidth: 112,
                                maxWidth: 112,
                                borderRadius: 4,
                                overflow: "hidden",
                                cursor: "pointer",
                                background: isFocused ? "var(--accent-soft)" : "var(--bg-elevated)",
                                border: `1px solid ${
                                  isFocused ? "var(--accent)" : isSelected ? "var(--ok)" : "var(--border)"
                                }`,
                                opacity: isSelected ? 1 : 0.55,
                              }}
                            >
                              <div style={{ position: "relative" }}>
                                <img
                                  src={storageUrl(f.preview_path)}
                                  alt={`Face ${f.index + 1}`}
                                  style={{ width: "100%", height: 84, objectFit: "cover", display: "block" }}
                                />
                                <button
                                  type="button"
                                  className={`card-checkbox ${isSelected ? "checked" : ""}`}
                                  style={{ opacity: 1 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleFaceSelection(item.staging_id, f.index);
                                  }}
                                  title={isSelected ? "Deselect face" : "Select face to save"}
                                >
                                  {isSelected ? "✓" : ""}
                                </button>
                              </div>
                              <div style={{ padding: "5px 6px" }}>
                                <div className="mono" style={{ fontSize: "0.68rem", color: "var(--accent)", fontWeight: 700, display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                                  <span>F-{String(f.index + 1).padStart(2, "0")} · {isSharp ? "SHARP" : "BLUR"} ({(f.quality_score * 100).toFixed(0)}%)</span>
                                  {!isSharp && (
                                    <span style={{ fontSize: "0.6rem", padding: "1px 4px", borderRadius: 3, background: "rgba(248, 113, 113, 0.15)", color: "#F87171", border: "1px solid rgba(248, 113, 113, 0.4)" }}>
                                      BELOW GATE
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: "0.72rem", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                  {draftName || (f.matched_person?.name ?? "New Subject")}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Right: Dedicated Write Person Details Column */}
                  {focusedFace && (
                    <div
                      style={{
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border)",
                        borderRadius: 5,
                        padding: 14,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 12,
                          paddingBottom: 12,
                          marginBottom: 12,
                          borderBottom: "1px solid var(--border)",
                        }}
                      >
                        <img
                          src={storageUrl(focusedFace.preview_path)}
                          alt="Focused face"
                          style={{
                            width: 60,
                            height: 60,
                            borderRadius: 4,
                            objectFit: "cover",
                            border: "1px solid var(--border-strong)",
                          }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span className="mono" style={{ fontWeight: 700, color: "var(--accent)", fontSize: "0.82rem" }}>
                              FACE-{String(focusedFace.index + 1).padStart(3, "0")}
                            </span>
                            <span className={`badge ${isFocusedSelected ? "completed" : "pending"}`}>
                              {isFocusedSelected ? "WILL SAVE" : "EXCLUDED"}
                            </span>
                          </div>
                          <div className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)", marginTop: 3 }}>
                            Det {(focusedFace.det_confidence * 100).toFixed(1)}% · Quality{" "}
                            {(focusedFace.quality_score * 100).toFixed(0)}%
                          </div>
                          {focusedFace.matched_person && (
                            <div style={{ fontSize: "0.76rem", color: "var(--ok)", marginTop: 2 }}>
                              Matched: {focusedFace.matched_person.name ?? "Unnamed"} (
                              {Math.round(focusedFace.matched_person.similarity * 100)}%)
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          className={`btn ${isFocusedSelected ? "btn-secondary" : ""}`}
                          style={{ padding: "5px 10px", fontSize: "0.75rem" }}
                          onClick={() => toggleFaceSelection(item.staging_id, focusedFace.index)}
                        >
                          {isFocusedSelected ? "Exclude" : "Include"}
                        </button>
                      </div>

                      <div className="field-label" style={{ color: "var(--accent)", marginBottom: 10 }}>
                        Write Person Details (Saved With Face)
                      </div>

                      <div style={{ display: "grid", gap: 10 }}>
                        <div>
                          <label className="field-label">Full Name</label>
                          <input
                            className="input"
                            value={focusedDraft.name}
                            onChange={(e) =>
                              updateFaceDraft(item.staging_id, focusedFace.index, { name: e.target.value })
                            }
                            placeholder="e.g. Rajesh Sharma"
                          />
                        </div>

                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                          <div>
                            <label className="field-label">Location</label>
                            <input
                              className="input"
                              value={focusedDraft.location}
                              onChange={(e) =>
                                updateFaceDraft(item.staging_id, focusedFace.index, { location: e.target.value })
                              }
                              placeholder="City, State"
                            />
                          </div>
                          <div>
                            <label className="field-label">Occupation / Role</label>
                            <input
                              className="input"
                              value={focusedDraft.occupation}
                              onChange={(e) =>
                                updateFaceDraft(item.staging_id, focusedFace.index, { occupation: e.target.value })
                              }
                              placeholder="Role or title"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="field-label">Tags (comma-separated)</label>
                          <input
                            className="input"
                            value={focusedDraft.tags}
                            onChange={(e) =>
                              updateFaceDraft(item.staging_id, focusedFace.index, { tags: e.target.value })
                            }
                            placeholder="e.g. verified, vip, 2026"
                          />
                        </div>

                        <div>
                          <label className="field-label">Biography / Past History</label>
                          <textarea
                            className="textarea"
                            style={{ minHeight: 84 }}
                            value={focusedDraft.bio}
                            onChange={(e) =>
                              updateFaceDraft(item.staging_id, focusedFace.index, { bio: e.target.value })
                            }
                            placeholder="Background notes, context, or history..."
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={item.committing}
                    onClick={() => void handleCommitStaged(item)}
                  >
                    {item.committing
                      ? "Saving Faces & Details..."
                      : `Save Selected (${item.selected.length}) & Person Details`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={item.committing}
                    onClick={() => void handleDiscardStaged(item)}
                  >
                    Discard All
                  </button>
                </div>
              </div>
            );
          })}

          {jobs.length > 0 && (
            <div className="card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                <h3 style={{ margin: 0 }}>Recent Ingestion Queue ({jobs.length})</h3>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  {jobs.length > JOBS_PAGE_SIZE && (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: "4px 9px", fontSize: "0.75rem" }}
                        disabled={jobsPage <= 1}
                        onClick={() => setJobsPage((p) => Math.max(1, p - 1))}
                      >
                        ← Prev
                      </button>
                      <span className="mono" style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
                        {jobsPage} / {Math.ceil(jobs.length / JOBS_PAGE_SIZE)}
                      </span>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: "4px 9px", fontSize: "0.75rem" }}
                        disabled={jobsPage * JOBS_PAGE_SIZE >= jobs.length}
                        onClick={() => setJobsPage((p) => p + 1)}
                      >
                        Next →
                      </button>
                    </>
                  )}
                  <Link to="/persons" className="btn btn-secondary">
                    View Person Profiles →
                  </Link>
                </div>
              </div>
              <div>
                {jobs.slice((jobsPage - 1) * JOBS_PAGE_SIZE, jobsPage * JOBS_PAGE_SIZE).map((j) => (
                  <div key={j.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                      <div>
                        <div style={{ fontWeight: 600 }}>{j.original_filename}</div>
                        <div className="mono" style={{ fontSize: "0.73rem", color: "var(--muted)" }}>
                          {j.media_type.toUpperCase()} · {j.faces_detected} face(s) detected
                          {j.error_message ? ` · ${j.error_message}` : ""}
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {j.status === "failed" && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: "3px 9px", fontSize: "0.73rem" }}
                            onClick={() => void handleRetryJob(j)}
                          >
                            Retry
                          </button>
                        )}
                        <span className={`badge ${j.status}`}>{j.status.toUpperCase()}</span>
                      </div>
                    </div>
                    <div className="progress-track">
                      <div
                        className={`progress-fill ${
                          j.status === "pending" || j.status === "processing" ? "indeterminate" : ""
                        }`}
                        style={
                          j.status === "completed"
                            ? { width: "100%", background: "var(--ok)" }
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
        </>
      )}

      {/* TAB 2: LIVE CAMERA */}
      {activeTab === "camera" && (
        <LiveCameraPanel
          userId={userId}
          mode="add"
          onCameraStopAdd={(snapshots) => void handleFilesList(snapshots)}
        />
      )}

      {/* TAB 3: SERVER FOLDER BULK IMPORT */}
      {activeTab === "bulk" && (
        <>
          <form className="card" onSubmit={(e) => void handleFolderImport(e)}>
            <div className="field-label">Server-Side Bulk Ingestion</div>
            <h3 style={{ margin: "0 0 8px" }}>Server Folder Bulk Import</h3>
            <p style={{ color: "var(--muted)", fontSize: "0.84rem", marginTop: 0 }}>
              Recursively scan a local server directory and bulk-queue all supported images and videos
              for background face detection and indexing.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <input
                className="input"
                style={{ flex: 1, minWidth: 260 }}
                value={folderPath}
                onChange={(e) => setFolderPath(e.target.value)}
                placeholder="/path/to/images_or_videos_folder"
              />
              <button type="submit" className="btn" disabled={importing || !folderPath.trim()}>
                {importing ? "Scanning & Queuing..." : "Import Folder"}
              </button>
            </div>
          </form>

          {summary && summary.total > 0 && (
            <div className="card panel-accent">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <h3 style={{ margin: 0 }}>Overall Processing Progress</h3>
                <span className={`badge ${hasActiveBulk ? "processing" : "completed"}`}>
                  {bulkPct}% ({summary.completed + summary.failed} / {summary.total})
                </span>
              </div>
              <div className="progress-track" style={{ marginBottom: 10 }}>
                <div className="progress-fill" style={{ width: `${bulkPct}%` }} />
              </div>
              <div className="mono" style={{ display: "flex", flexWrap: "wrap", gap: 16, fontSize: "0.76rem", color: "var(--muted)" }}>
                <span>COMPLETED: <strong style={{ color: "var(--ok)" }}>{summary.completed}</strong></span>
                <span>PENDING: <strong style={{ color: "var(--warn)" }}>{summary.pending}</strong></span>
                <span>PROCESSING: <strong style={{ color: "var(--accent)" }}>{summary.processing}</strong></span>
                <span>FAILED: <strong style={{ color: "var(--err)" }}>{summary.failed}</strong></span>
                <span>FACES SAVED: <strong style={{ color: "var(--text)" }}>{summary.total_faces_detected}</strong></span>
              </div>
            </div>
          )}

          {hasActiveBulk && <FaceScanLoader previewUrl={null} mode="detect" />}
        </>
      )}
    </div>
  );
}
