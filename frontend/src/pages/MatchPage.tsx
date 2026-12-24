import { DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PersonRecord, SearchFaceResult, searchByFace, storageUrl, updatePersonDetails } from "../api";
import { EmptyState } from "../components/EmptyState";
import { FaceDetectionOverlay } from "../components/FaceDetectionOverlay";
import { FaceScanLoader } from "../components/FaceScanLoader";
import { LiveCameraPanel } from "../components/LiveCameraPanel";
import { SavedMatchItem, usePageState } from "../components/PageStateContext";
import { VideoFaceOverlayPlayer } from "../components/VideoFaceOverlayPlayer";
import { useUi } from "../components/ToastContext";
import { imageUrlToCompactDataUrl, saveMatchHistoryItem } from "../utils/historyStore";

interface MatchItemResult {
  id: string;
  filename: string;
  mediaType: "image" | "video";
  framesAnalyzed?: number;
  frameWidth?: number | null;
  frameHeight?: number | null;
  previewUrl: string;
  faces: SearchFaceResult[];
  error?: string;
}

type ResultFilter = "all" | "matched" | "unmatched";
type ViewMode = "split" | "table";
type SortMode = "order" | "similarity" | "timestamp";

function isVideoFile(file: File): boolean {
  if (file.type.startsWith("video/")) return true;
  return /\.(mp4|mov|mkv|avi|webm|m4v)$/i.test(file.name);
}

function formatTimestamp(ms?: number | null): string | null {
  if (ms === null || ms === undefined) return null;
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(2).padStart(5, "0");
  return `${String(mins).padStart(2, "0")}:${secs}`;
}

function QueryFaceCrop({
  src,
  bbox,
  cropDataUrl,
  size = 56,
}: {
  src: string;
  bbox: [number, number, number, number];
  cropDataUrl?: string | null;
  size?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (cropDataUrl) return;
    const img = new Image();
    img.src = src;
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const [x1, y1, x2, y2] = bbox;
      const w = Math.max(1, x2 - x1);
      const h = Math.max(1, y2 - y1);
      const padX = w * 0.12;
      const padY = h * 0.12;
      const sx = Math.max(0, x1 - padX);
      const sy = Math.max(0, y1 - padY);
      const sw = Math.min(img.naturalWidth - sx, w + padX * 2);
      const sh = Math.min(img.naturalHeight - sy, h + padY * 2);

      canvas.width = size;
      canvas.height = size;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, size, size);
    };
  }, [src, bbox, cropDataUrl, size]);

  if (cropDataUrl) {
    return (
      <img
        src={cropDataUrl}
        alt="Query face"
        style={{
          width: size,
          height: size,
          borderRadius: 4,
          objectFit: "cover",
          border: "1px solid var(--border-strong)",
          background: "var(--bg-elevated)",
          flexShrink: 0,
        }}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        borderRadius: 4,
        objectFit: "cover",
        border: "1px solid var(--border-strong)",
        background: "var(--bg-elevated)",
        flexShrink: 0,
      }}
    />
  );
}

function SimilarityRing({ score }: { score: number }) {
  const pct = Math.min(100, Math.max(0, Math.round(score * 100)));
  const r = 19;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - pct / 100);
  const stroke = pct >= 60 ? "var(--ok)" : pct >= 45 ? "var(--accent)" : "var(--warn)";

  return (
    <div className="sim-ring" title={`Similarity: ${(score * 100).toFixed(1)}%`}>
      <svg width="48" height="48" viewBox="0 0 48 48">
        <circle cx="24" cy="24" r={r} fill="none" stroke="rgba(148, 163, 184, 0.18)" strokeWidth="4" />
        <circle
          cx="24"
          cy="24"
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          transform="rotate(-90 24 24)"
        />
      </svg>
      <div className="sim-ring-text">{pct}%</div>
    </div>
  );
}

export function MatchPage({ userId }: { userId: string }) {
  const { notify, setGlobalLoading } = useUi();
  const { matchState, setMatchState } = usePageState();
  const [dragActive, setDragActive] = useState(false);
  const [sourceTab, setSourceTab] = useState<"files" | "camera">("files");
  const [matching, setMatching] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [activePreview, setActivePreview] = useState<string | null>(null);
  const items = matchState.items as MatchItemResult[];
  const setItems = (
    next: MatchItemResult[] | ((prev: MatchItemResult[]) => MatchItemResult[])
  ) =>
    setMatchState((prev) => ({
      ...prev,
      items: typeof next === "function" ? (next(prev.items as MatchItemResult[]) as SavedMatchItem[]) : (next as SavedMatchItem[]),
    }));
  const selectedFaceByItem = matchState.selectedFaceByItem;
  const setSelectedFaceByItem = (
    next:
      | Record<string, number | null>
      | ((prev: Record<string, number | null>) => Record<string, number | null>)
  ) =>
    setMatchState((prev) => ({
      ...prev,
      selectedFaceByItem: typeof next === "function" ? next(prev.selectedFaceByItem) : next,
    }));
  const filter = matchState.resultFilter;
  const setFilter = (next: ResultFilter) => setMatchState((prev) => ({ ...prev, resultFilter: next }));
  const sortBy = matchState.sortMode;
  const setSortBy = (next: SortMode) => setMatchState((prev) => ({ ...prev, sortMode: next }));
  const viewMode = matchState.viewMode;
  const setViewMode = (next: ViewMode) => setMatchState((prev) => ({ ...prev, viewMode: next }));
  const [editingPerson, setEditingPerson] = useState<PersonRecord | null>(null);
  const [editForm, setEditForm] = useState({ name: "", location: "", occupation: "", tags: "", bio: "" });
  const [savingEdit, setSavingEdit] = useState(false);
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [resultPage, setResultPage] = useState(1);
  const RESULT_PAGE_SIZE = 12;
  const cancelBatchRef = useRef(false);
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter(
      (f) => f.type.startsWith("image/") || isVideoFile(f)
    );
    if (files.length === 0) {
      notify("Please select valid image or video files", "err");
      return;
    }

    cancelBatchRef.current = false;
    setMatching(true);
    setGlobalLoading(true);
    setError(null);
    items.forEach((old) => {
      if (old.previewUrl) URL.revokeObjectURL(old.previewUrl);
    });
    setItems([]);
    setResultPage(1);
    setSelectedFaceByItem({});
    setEditingPerson(null);
    setProgress({ done: 0, total: files.length });
    const firstIsVideo = isVideoFile(files[0]);
    setActivePreview(firstIsVideo ? null : URL.createObjectURL(files[0]));

    const results: MatchItemResult[] = new Array(files.length);
    let cursor = 0;
    const concurrency = Math.min(3, files.length);

    async function worker() {
      while (true) {
        if (cancelBatchRef.current) break;
        const idx = cursor++;
        if (idx >= files.length) break;
        const file = files[idx];
        const video = isVideoFile(file);
        const previewUrl = URL.createObjectURL(file);
        if (!video) setActivePreview(previewUrl);

        try {
          const res = await searchByFace(userId, file);
          results[idx] = {
            id: `${idx}-${file.name}`,
            filename: file.name,
            mediaType: res.media_type ?? (video ? "video" : "image"),
            framesAnalyzed: res.frames_analyzed,
            frameWidth: res.frame_width ?? null,
            frameHeight: res.frame_height ?? null,
            previewUrl,
            faces: res.faces,
          };
        } catch (err) {
          results[idx] = {
            id: `${idx}-${file.name}`,
            filename: file.name,
            mediaType: video ? "video" : "image",
            previewUrl,
            faces: [],
            error: (err as Error).message,
          };
        }

        setProgress((prev) => ({ ...prev, done: prev.done + 1 }));
      }
    }

    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      const completed = results.filter(Boolean);
      setItems(completed);
      const initialSel: Record<string, number | null> = {};
      completed.forEach((r) => {
        initialSel[r.id] = r.faces.length > 0 ? 0 : null;
      });
      setSelectedFaceByItem(initialSel);

      const totalFaces = completed.reduce((sum, r) => sum + r.faces.length, 0);
      const totalMatched = completed.reduce(
        (sum, r) => sum + r.faces.filter((f) => f.matches.length > 0).length,
        0
      );
      notify(
        cancelBatchRef.current
          ? `Cancelled · Kept ${completed.length} / ${files.length} file(s) · ${totalFaces} face(s)`
          : `Processed ${completed.length} file(s) · ${totalFaces} face(s) · ${totalMatched} matched`,
        cancelBatchRef.current ? "info" : "ok"
      );
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setMatching(false);
      setGlobalLoading(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragActive(false);
    void handleFiles(e.dataTransfer.files);
  }

  function startQuickEdit(person: PersonRecord) {
    setEditingPerson(person);
    setEditForm({
      name: person.name ?? "",
      location: person.location ?? "",
      occupation: person.occupation ?? "",
      tags: person.tags.join(", "),
      bio: person.bio ?? "",
    });
  }

  async function saveQuickEdit() {
    if (!editingPerson) return;
    setSavingEdit(true);
    try {
      const tags = editForm.tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const updated = await updatePersonDetails(userId, editingPerson.id, {
        name: editForm.name.trim() || undefined,
        location: editForm.location.trim() || undefined,
        occupation: editForm.occupation.trim() || undefined,
        bio: editForm.bio.trim() || undefined,
        tags,
      });
      setItems((prev) =>
        prev.map((item) => ({
          ...item,
          faces: item.faces.map((f) => ({
            ...f,
            matches: f.matches.map((m) =>
              m.person.id === updated.id ? { ...m, person: updated } : m
            ),
          })),
        }))
      );
      setEditingPerson(null);
      notify("Person details updated", "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleSaveToHistory(item: MatchItemResult) {
    let imageDataUrl: string | null = null;
    let scale = 1;
    if (item.mediaType === "image") {
      const compact = await imageUrlToCompactDataUrl(item.previewUrl);
      if (compact) {
        imageDataUrl = compact.dataUrl;
        scale = compact.scale;
      }
    }

    const scaledFaces = item.faces.map((f) => ({
      ...f,
      bbox: [
        f.bbox[0] * scale,
        f.bbox[1] * scale,
        f.bbox[2] * scale,
        f.bbox[3] * scale,
      ] as [number, number, number, number],
    }));

    saveMatchHistoryItem(userId, {
      id: `${Date.now()}-${item.id}`,
      userId,
      savedAt: new Date().toISOString(),
      filename: item.filename,
      mediaType: item.mediaType,
      framesAnalyzed: item.framesAnalyzed,
      imageDataUrl,
      faces: scaledFaces,
    });
    setSavedIds((prev) => ({ ...prev, [item.id]: true }));
    notify(`Saved "${item.filename}" to Match History`, "ok");
  }

  async function handleSaveAllToHistory() {
    for (const item of items) {
      if (!savedIds[item.id]) {
        await handleSaveToHistory(item);
      }
    }
  }

  function exportJsonReport() {
    const payload = items.map((item) => ({
      filename: item.filename,
      media_type: item.mediaType,
      frames_analyzed: item.framesAnalyzed ?? 1,
      faces: item.faces.map((f, idx) => ({
        face_id: `FACE-${String(idx + 1).padStart(3, "0")}`,
        det_confidence: f.det_confidence,
        frame_timestamp_ms: f.frame_timestamp_ms ?? null,
        bbox: f.bbox,
        matches: f.matches.map((m) => ({
          similarity: m.similarity,
          person_id: m.person.id,
          name: m.person.name,
          occupation: m.person.occupation,
          location: m.person.location,
        })),
      })),
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `markush-match-report-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const summary = useMemo(() => {
    let totalFaces = 0;
    let matchedFaces = 0;
    let topSimilarity = 0;
    const uniquePersonIds = new Set<string>();

    for (const item of items) {
      for (const face of item.faces) {
        totalFaces++;
        if (face.matches.length > 0) {
          matchedFaces++;
          const top = face.matches[0];
          if (top.similarity > topSimilarity) topSimilarity = top.similarity;
          uniquePersonIds.add(top.person.id);
        }
      }
    }

    return {
      filesCount: items.length,
      totalFaces,
      matchedFaces,
      unmatchedFaces: totalFaces - matchedFaces,
      uniqueIdentities: uniquePersonIds.size,
      topSimilarityPct: topSimilarity > 0 ? (topSimilarity * 100).toFixed(1) : null,
    };
  }, [items]);

  const flatRows = useMemo(() => {
    const rows: Array<{
      item: MatchItemResult;
      face: SearchFaceResult;
      faceIdx: number;
    }> = [];
    for (const item of items) {
      item.faces.forEach((face, faceIdx) => {
        const hasMatch = face.matches.length > 0;
        if (filter === "matched" && !hasMatch) return;
        if (filter === "unmatched" && hasMatch) return;
        rows.push({ item, face, faceIdx });
      });
    }
    if (sortBy === "similarity") {
      rows.sort((a, b) => (b.face.matches[0]?.similarity ?? -1) - (a.face.matches[0]?.similarity ?? -1));
    } else if (sortBy === "timestamp") {
      rows.sort((a, b) => (a.face.frame_timestamp_ms ?? 0) - (b.face.frame_timestamp_ms ?? 0));
    }
    return rows;
  }, [items, filter, sortBy]);

  const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="archive-scope">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          marginBottom: 14,
        }}
      >
        <div>
          <h2 style={{ margin: 0 }}>Face Match Workstation</h2>
          <div style={{ color: "var(--muted)", fontSize: "0.85rem", marginTop: 3 }}>
            Clean photo/video viewport on the left · Full matched person details &amp; quick edit on the right.
          </div>
          <div className="mono" style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 6, fontSize: "0.72rem" }}>
            <span style={{ color: "#34D399" }}>■ Above Threshold</span>
            <span style={{ color: "#FBBF24" }}>■ Borderline (35–48%)</span>
            <span style={{ color: "#F87171" }}>■ Below Threshold</span>
          </div>
        </div>
        {items.length > 0 && !matching && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn" onClick={() => void handleSaveAllToHistory()}>
              Save All to History
            </button>
            <button type="button" className="btn btn-secondary" onClick={exportJsonReport}>
              Export Report (JSON)
            </button>
            <Link to="/history" className="btn btn-secondary">
              View History →
            </Link>
          </div>
        )}
      </div>

      {error && <div className="error-banner">{error}</div>}

      {/* Source Mode Switcher */}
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
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className={`btn ${sourceTab === "files" ? "" : "btn-secondary"}`}
            onClick={() => setSourceTab("files")}
          >
            1. Upload Images &amp; Videos
          </button>
          <button
            type="button"
            className={`btn ${sourceTab === "camera" ? "" : "btn-secondary"}`}
            onClick={() => setSourceTab("camera")}
          >
            2. Live Camera Feed
          </button>
        </div>
        {items.length > 0 && sourceTab === "files" && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setItems([]);
              setSelectedFaceByItem({});
              setEditingPerson(null);
              setError(null);
            }}
          >
            Clear Results
          </button>
        )}
      </div>

      {sourceTab === "camera" && <LiveCameraPanel userId={userId} mode="match" />}

      {sourceTab === "files" && (
        <div className="card" style={items.length > 0 && !matching ? { padding: "12px 14px" } : undefined}>
          <label
            className={`dropzone ${dragActive ? "drag-active" : ""}`}
            style={items.length > 0 && !matching ? { padding: "16px 14px" } : undefined}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
          >
            <input
              type="file"
              accept="image/*,video/*,.mp4,.mov,.mkv,.avi,.webm"
              multiple
              style={{ display: "none" }}
              onChange={(e) => void handleFiles(e.target.files)}
              disabled={matching}
            />
            <div style={{ fontSize: items.length > 0 ? "0.9rem" : "0.98rem", fontWeight: 600 }}>
              {matching
                ? `Analyzing ${progress.done} / ${progress.total} file(s)...`
                : dragActive
                ? "Drop photos or videos here to match"
                : items.length > 0
                ? "Drop or click to run another batch of photos or videos"
                : "Drag & drop or click to select photos or videos"}
            </div>
            <div className="mono" style={{ color: "var(--muted)", marginTop: 4, fontSize: "0.73rem" }}>
              IMAGES (JPG, PNG, WEBP) · VIDEOS (MP4, MOV, MKV, AVI, WEBM) · MULTI-FILE BATCH
            </div>
          </label>

          {matching && progress.total > 1 && (
            <div style={{ marginTop: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.8rem", marginBottom: 6, gap: 8 }}>
                <span>Batch Progress</span>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span className="mono">
                    {progress.done} / {progress.total} ({pct}%)
                  </span>
                  <button
                    type="button"
                    className="btn btn-danger"
                    style={{ padding: "3px 10px", fontSize: "0.75rem" }}
                    onClick={() => {
                      cancelBatchRef.current = true;
                      notify("Stopping batch after active files complete...", "info");
                    }}
                  >
                    Cancel Batch
                  </button>
                </div>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
        </div>
      )}

      {matching && (
        <FaceScanLoader
          previewUrl={activePreview}
          mode="match"
          currentFileIndex={progress.done}
          totalFiles={progress.total}
        />
      )}

      {!matching && items.length > 0 && (
        <>
          <div className="stats-grid">
            <div className="stat-card">
              <div className="field-label" style={{ marginBottom: 0 }}>Files Analyzed</div>
              <div className="stat-value">{summary.filesCount}</div>
            </div>
            <div className="stat-card">
              <div className="field-label" style={{ marginBottom: 0 }}>Faces / Tracks</div>
              <div className="stat-value">{summary.totalFaces}</div>
            </div>
            <div className="stat-card" style={{ borderTopColor: "var(--ok)" }}>
              <div className="field-label" style={{ marginBottom: 0 }}>Matched Faces</div>
              <div className="stat-value" style={{ color: "var(--ok)" }}>
                {summary.matchedFaces}
                <span className="mono" style={{ fontSize: "0.78rem", color: "var(--muted)", marginLeft: 8 }}>
                  ({summary.uniqueIdentities} unique)
                </span>
              </div>
            </div>
            <div className="stat-card" style={{ borderTopColor: "var(--accent)" }}>
              <div className="field-label" style={{ marginBottom: 0 }}>Top Similarity</div>
              <div className="stat-value" style={{ color: "var(--accent)" }}>
                {summary.topSimilarityPct ? `${summary.topSimilarityPct}%` : "—"}
              </div>
            </div>
          </div>

          <div
            className="card"
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              padding: "10px 14px",
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <span className="field-label" style={{ margin: "0 4px 0 0" }}>Filter:</span>
              <button
                type="button"
                className={`btn ${filter === "all" ? "" : "btn-secondary"}`}
                onClick={() => setFilter("all")}
              >
                All ({summary.totalFaces})
              </button>
              <button
                type="button"
                className={`btn ${filter === "matched" ? "" : "btn-secondary"}`}
                onClick={() => setFilter("matched")}
              >
                Matched ({summary.matchedFaces})
              </button>
              <button
                type="button"
                className={`btn ${filter === "unmatched" ? "" : "btn-secondary"}`}
                onClick={() => setFilter("unmatched")}
              >
                Unmatched ({summary.unmatchedFaces})
              </button>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <select
                className="select"
                style={{ width: "auto", padding: "6px 10px", fontSize: "0.8rem" }}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortMode)}
                aria-label="Sort results"
              >
                <option value="order">Sort: Detection Order</option>
                <option value="similarity">Sort: Highest Similarity</option>
                <option value="timestamp">Sort: Video Timestamp</option>
              </select>

              <button
                type="button"
                className={`btn ${viewMode === "split" ? "" : "btn-secondary"}`}
                onClick={() => setViewMode("split")}
              >
                Side-by-Side View
              </button>
              <button
                type="button"
                className={`btn ${viewMode === "table" ? "" : "btn-secondary"}`}
                onClick={() => setViewMode("table")}
              >
                Table
              </button>
            </div>
          </div>
        </>
      )}

      {!matching && items.length === 0 && sourceTab === "files" && (
        <EmptyState
          title="No media analyzed yet"
          description="Upload one or more photos or videos above, or switch to Live Camera Feed to run SCRFD detection and AdaFace 512-D Qdrant similarity search."
        />
      )}

      {/* Comparison Table View */}
      {!matching && items.length > 0 && viewMode === "table" && (
        <div className="card" style={{ padding: 0, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem", textAlign: "left" }}>
            <thead>
              <tr style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--border)" }}>
                <th style={{ padding: "11px 14px" }} className="field-label">Query Face</th>
                <th style={{ padding: "11px 14px" }} className="field-label">ID / Source</th>
                <th style={{ padding: "11px 14px" }} className="field-label">Top Candidate</th>
                <th style={{ padding: "11px 14px" }} className="field-label">Person Details</th>
                <th style={{ padding: "11px 14px" }} className="field-label">Similarity</th>
                <th style={{ padding: "11px 14px" }} className="field-label">Action</th>
              </tr>
            </thead>
            <tbody>
              {flatRows.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 24, textAlign: "center", color: "var(--muted)" }}>
                    No faces match the selected filter.
                  </td>
                </tr>
              ) : (
                flatRows.map(({ item, face, faceIdx }) => {
                  const top = face.matches[0];
                  const ts = formatTimestamp(face.frame_timestamp_ms);
                  return (
                    <tr key={`${item.id}-${faceIdx}`} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px 14px" }}>
                        <QueryFaceCrop
                          src={item.previewUrl}
                          bbox={face.bbox}
                          cropDataUrl={face.crop_data_url}
                          size={50}
                        />
                      </td>
                      <td style={{ padding: "10px 14px" }}>
                        <div className="mono" style={{ fontWeight: 600, color: "var(--accent)" }}>
                          FACE-{String(faceIdx + 1).padStart(3, "0")}
                        </div>
                        <div style={{ fontSize: "0.8rem", marginTop: 2 }}>{item.filename}</div>
                        <div className="mono" style={{ fontSize: "0.71rem", color: "var(--muted)" }}>
                          Det {(face.det_confidence * 100).toFixed(1)}%{ts ? ` · @ ${ts}` : ""}
                        </div>
                      </td>
                      <td style={{ padding: "10px 14px" }}>
                        {top ? (
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            {top.person.primary_face_path ? (
                              <img
                                src={storageUrl(top.person.primary_face_path)}
                                alt={top.person.name ?? "Match"}
                                style={{
                                  width: 46,
                                  height: 46,
                                  borderRadius: 4,
                                  objectFit: "cover",
                                  border: "1px solid var(--border-strong)",
                                }}
                              />
                            ) : (
                              <div className="person-placeholder" style={{ width: 46, height: 46, borderRadius: 4 }}>
                                N/A
                              </div>
                            )}
                            <div>
                              <div style={{ fontWeight: 600 }}>{top.person.name ?? "Unnamed Subject"}</div>
                              <div className="mono" style={{ fontSize: "0.71rem", color: "var(--muted)" }}>
                                {top.person.face_count} record(s)
                              </div>
                            </div>
                          </div>
                        ) : (
                          <span className="badge pending">NO MATCH FOUND</span>
                        )}
                      </td>
                      <td style={{ padding: "10px 14px", maxWidth: 280 }}>
                        {top ? (
                          <div>
                            {top.person.occupation && <div style={{ fontSize: "0.8rem" }}>{top.person.occupation}</div>}
                            {top.person.location && (
                              <div style={{ fontSize: "0.75rem", color: "var(--muted)", marginTop: 2 }}>
                                {top.person.location}
                              </div>
                            )}
                            {top.person.tags.length > 0 && (
                              <div className="tag-row" style={{ marginTop: 4 }}>
                                {top.person.tags.slice(0, 3).map((t) => (
                                  <span key={t} className="tag">{t}</span>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span style={{ color: "var(--muted)" }}>—</span>
                        )}
                      </td>
                      <td style={{ padding: "10px 14px" }}>
                        {top ? <SimilarityRing score={top.similarity} /> : <span className="mono">—</span>}
                      </td>
                      <td style={{ padding: "10px 14px" }}>
                        {top ? (
                          <Link to={`/persons/${top.person.id}`} className="btn btn-secondary">
                            Open Profile
                          </Link>
                        ) : (
                          <Link to="/persons/new" className="btn btn-secondary">
                            Create Profile
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* 2-Column Side-by-Side View: Left = Clean Photo/Video | Right = Person Details */}
      {!matching && viewMode === "split" && items.length > RESULT_PAGE_SIZE && (
        <div
          className="card"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 10,
            padding: "10px 14px",
          }}
        >
          <span className="mono" style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
            Showing {(resultPage - 1) * RESULT_PAGE_SIZE + 1}–{Math.min(resultPage * RESULT_PAGE_SIZE, items.length)} of {items.length} files
          </span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: "4px 10px", fontSize: "0.78rem" }}
              disabled={resultPage <= 1}
              onClick={() => setResultPage((p) => Math.max(1, p - 1))}
            >
              ← Prev
            </button>
            <span className="mono" style={{ fontSize: "0.8rem" }}>
              Page {resultPage} / {Math.ceil(items.length / RESULT_PAGE_SIZE)}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: "4px 10px", fontSize: "0.78rem" }}
              disabled={resultPage * RESULT_PAGE_SIZE >= items.length}
              onClick={() => setResultPage((p) => p + 1)}
            >
              Next →
            </button>
          </div>
        </div>
      )}
      {!matching &&
        viewMode === "split" &&
        items
          .slice((resultPage - 1) * RESULT_PAGE_SIZE, resultPage * RESULT_PAGE_SIZE)
          .map((item) => {
          const selectedIdx = selectedFaceByItem[item.id] ?? null;

          let visibleFaces = item.faces
            .map((face, idx) => ({ face, idx }))
            .filter(({ face }) => {
              if (filter === "matched") return face.matches.length > 0;
              if (filter === "unmatched") return face.matches.length === 0;
              return true;
            });

          if (sortBy === "similarity") {
            visibleFaces = [...visibleFaces].sort(
              (a, b) => (b.face.matches[0]?.similarity ?? -1) - (a.face.matches[0]?.similarity ?? -1)
            );
          } else if (sortBy === "timestamp") {
            visibleFaces = [...visibleFaces].sort(
              (a, b) => (a.face.frame_timestamp_ms ?? 0) - (b.face.frame_timestamp_ms ?? 0)
            );
          }

          const activeFaceObj =
            selectedIdx !== null && item.faces[selectedIdx]
              ? { face: item.faces[selectedIdx], idx: selectedIdx }
              : visibleFaces[0] ?? null;

          const topMatch = activeFaceObj?.face.matches[0] ?? null;

          return (
            <div key={item.id} className="card">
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
                    <span className="badge">{item.mediaType.toUpperCase()}</span>
                    <h3 style={{ margin: 0 }}>{item.filename}</h3>
                  </div>
                  <div className="mono" style={{ fontSize: "0.73rem", color: "var(--muted)", marginTop: 4 }}>
                    {item.error
                      ? item.error
                      : item.mediaType === "video"
                      ? `${item.framesAnalyzed ?? 0} frame(s) sampled · ${item.faces.length} deduplicated face track(s)`
                      : `${item.faces.length} face(s) detected · Use viewport controls to toggle Boxes, Labels, Grid, or Zoom`}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  {savedIds[item.id] ? (
                    <Link to="/history" className="badge completed" style={{ padding: "5px 10px" }}>
                      Saved to History ✓
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleSaveToHistory(item)}
                    >
                      Save Result to History
                    </button>
                  )}
                </div>
              </div>

              {/* 2-Column Split: Left = Proper Photo/Video View | Right = Face & Person Details */}
              <div className="split-2col">
                {/* LEFT SIDE: Clean Photo/Video + Detected Faces Strip */}
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {item.mediaType === "video" ? (
                    <VideoFaceOverlayPlayer
                      src={item.previewUrl}
                      frameWidth={item.frameWidth}
                      frameHeight={item.frameHeight}
                      externalVideoRef={(el) => {
                        videoRefs.current[item.id] = el;
                      }}
                      tracks={item.faces.map((f, fIdx) => ({
                        id: `${item.id}-${fIdx}`,
                        label: f.matches[0]?.person.name ?? `FACE-${String(fIdx + 1).padStart(3, "0")}`,
                        matched: f.matches.length > 0,
                        isWatchlist: Boolean(f.matches[0]?.person.is_watchlist),
                        similarity: f.matches[0]?.similarity ?? null,
                        bestTimestampMs: f.frame_timestamp_ms,
                        bestBbox: f.bbox,
                        observations: f.observations,
                      }))}
                      selectedIndex={activeFaceObj?.idx ?? null}
                      onSelectTrack={(next) =>
                        setSelectedFaceByItem((prev) => ({ ...prev, [item.id]: next }))
                      }
                    />
                  ) : (
                    <FaceDetectionOverlay
                      src={item.previewUrl}
                      alt={item.filename}
                      faces={item.faces.map((f) => ({
                        bbox: f.bbox,
                        person_bbox: f.person_bbox,
                        det_confidence: f.det_confidence,
                        blur_score: f.blur_score,
                        matched: f.matches.length > 0,
                      }))}
                      selectedIdx={activeFaceObj?.idx ?? null}
                      onSelectFace={(next) =>
                        setSelectedFaceByItem((prev) => ({ ...prev, [item.id]: next }))
                      }
                    />
                  )}

                  {/* Compact Horizontal Face Selector Strip */}
                  {visibleFaces.length > 0 && (
                    <div>
                      <div className="field-label">
                        Detected Faces ({visibleFaces.length}) — Click to Inspect Person Details
                      </div>
                      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }}>
                        {visibleFaces.map(({ face, idx }) => {
                          const isSelected = activeFaceObj?.idx === idx;
                          const ts = formatTimestamp(face.frame_timestamp_ms);
                          const hasMatch = face.matches.length > 0;
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setSelectedFaceByItem((prev) => ({ ...prev, [item.id]: idx }));
                                setEditingPerson(null);
                                if (
                                  item.mediaType === "video" &&
                                  face.frame_timestamp_ms !== null &&
                                  face.frame_timestamp_ms !== undefined
                                ) {
                                  const vid = videoRefs.current[item.id];
                                  if (vid) vid.currentTime = face.frame_timestamp_ms / 1000;
                                }
                              }}
                              style={{
                                minWidth: 110,
                                padding: 6,
                                borderRadius: 4,
                                textAlign: "left",
                                cursor: "pointer",
                                color: "var(--text)",
                                background: isSelected ? "var(--accent-soft)" : "var(--bg-elevated)",
                                border: `1px solid ${
                                  isSelected ? "var(--accent)" : hasMatch ? "rgba(32, 214, 160, 0.4)" : "var(--border)"
                                }`,
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                                <QueryFaceCrop
                                  src={item.previewUrl}
                                  bbox={face.bbox}
                                  cropDataUrl={face.crop_data_url}
                                  size={38}
                                />
                                <div>
                                  <div className="mono" style={{ fontSize: "0.7rem", fontWeight: 700, color: "var(--accent)" }}>
                                    F-{String(idx + 1).padStart(2, "0")}
                                  </div>
                                  <div className="mono" style={{ fontSize: "0.66rem", color: hasMatch ? "var(--ok)" : "var(--warn)" }}>
                                    {hasMatch ? `${Math.round(face.matches[0].similarity * 100)}%` : "NONE"}
                                  </div>
                                </div>
                              </div>
                              {ts && (
                                <div className="mono" style={{ fontSize: "0.65rem", color: "var(--muted)" }}>
                                  @ {ts}
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* RIGHT SIDE: Dedicated Face & Person Details Column */}
                <div
                  style={{
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border)",
                    borderRadius: 5,
                    padding: 16,
                  }}
                >
                  {!activeFaceObj ? (
                    <div style={{ color: "var(--muted)", fontSize: "0.86rem" }}>
                      {item.faces.length === 0 ? "No faces detected in this file." : "Select a face on the left."}
                    </div>
                  ) : (
                    <>
                      {/* Selected Face Header */}
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                          paddingBottom: 12,
                          marginBottom: 14,
                          borderBottom: "1px solid var(--border)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <QueryFaceCrop
                            src={item.previewUrl}
                            bbox={activeFaceObj.face.bbox}
                            cropDataUrl={activeFaceObj.face.crop_data_url}
                            size={52}
                          />
                          <div>
                            <div className="mono" style={{ fontWeight: 700, color: "var(--accent)", fontSize: "0.85rem" }}>
                              FACE-{String(activeFaceObj.idx + 1).padStart(3, "0")}
                            </div>
                            <div className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
                              Detection: {(activeFaceObj.face.det_confidence * 100).toFixed(1)}%
                              {formatTimestamp(activeFaceObj.face.frame_timestamp_ms)
                                ? ` · @ ${formatTimestamp(activeFaceObj.face.frame_timestamp_ms)}`
                                : ""}
                            </div>
                          </div>
                        </div>
                        {topMatch ? (
                          <span className="badge completed">MATCH FOUND</span>
                        ) : (
                          <span className="badge pending">NO MATCH FOUND</span>
                        )}
                      </div>

                      {!topMatch ? (
                        <div>
                          <p style={{ color: "var(--muted)", fontSize: "0.85rem", marginTop: 0 }}>
                            No indexed person profile matched above the similarity threshold.
                          </p>
                          <Link to="/persons/new" className="btn">
                            Create New Person Profile →
                          </Link>
                        </div>
                      ) : (
                        <>
                          {/* Top Matched Person Full Details */}
                          <div style={{ display: "flex", gap: 14, alignItems: "flex-start", marginBottom: 14 }}>
                            {topMatch.person.primary_face_path ? (
                              <img
                                src={storageUrl(topMatch.person.primary_face_path)}
                                alt={topMatch.person.name ?? "Matched person"}
                                style={{
                                  width: 84,
                                  height: 84,
                                  borderRadius: 5,
                                  objectFit: "cover",
                                  border: "1px solid var(--ok)",
                                  flexShrink: 0,
                                }}
                              />
                            ) : (
                              <div className="person-placeholder" style={{ width: 84, height: 84, borderRadius: 5, flexShrink: 0 }}>
                                N/A
                              </div>
                            )}

                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                                <h3 style={{ margin: 0, fontSize: "1.1rem" }}>
                                  {topMatch.person.name ?? "Unnamed Subject"}
                                </h3>
                                <SimilarityRing score={topMatch.similarity} />
                              </div>
                              {topMatch.person.is_watchlist && (
                                <div
                                  style={{
                                    marginTop: 4,
                                    padding: "4px 8px",
                                    borderRadius: 4,
                                    border: "1px solid rgba(255, 82, 99, 0.55)",
                                    background: "rgba(255, 82, 99, 0.14)",
                                    color: "#FF5263",
                                    fontFamily: "'JetBrains Mono', monospace",
                                    fontSize: "0.74rem",
                                    fontWeight: 700,
                                  }}
                                >
                                  WATCHLIST ALERT{topMatch.person.watchlist_reason ? ` — ${topMatch.person.watchlist_reason}` : ""}
                                </div>
                              )}
                              <div className="mono" style={{ fontSize: "0.75rem", color: "var(--ok)", marginTop: 2 }}>
                                Similarity: {(topMatch.similarity * 100).toFixed(1)}% · {topMatch.person.face_count} face(s)
                              </div>
                              {topMatch.person.occupation && (
                                <div style={{ fontSize: "0.84rem", marginTop: 5 }}>
                                  <strong>Role:</strong> {topMatch.person.occupation}
                                </div>
                              )}
                              {topMatch.person.location && (
                                <div style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: 2 }}>
                                  <strong>Location:</strong> {topMatch.person.location}
                                </div>
                              )}
                            </div>
                          </div>

                          {topMatch.person.tags.length > 0 && (
                            <div className="tag-row" style={{ marginBottom: 12 }}>
                              {topMatch.person.tags.map((t) => (
                                <span key={t} className="tag">{t}</span>
                              ))}
                            </div>
                          )}

                          {topMatch.person.bio && (
                            <div
                              style={{
                                background: "var(--surface)",
                                border: "1px solid var(--border)",
                                borderRadius: 4,
                                padding: "10px 12px",
                                fontSize: "0.81rem",
                                lineHeight: 1.5,
                                whiteSpace: "pre-wrap",
                                maxHeight: 170,
                                overflowY: "auto",
                                marginBottom: 12,
                              }}
                            >
                              {topMatch.person.bio}
                            </div>
                          )}

                          {/* Inline Quick-Edit Details */}
                          {editingPerson?.id === topMatch.person.id ? (
                            <div
                              style={{
                                background: "var(--surface)",
                                border: "1px solid var(--accent-border)",
                                borderRadius: 4,
                                padding: 12,
                                marginBottom: 12,
                                display: "grid",
                                gap: 8,
                              }}
                            >
                              <div className="field-label" style={{ color: "var(--accent)", margin: 0 }}>
                                Edit Person Details
                              </div>
                              <input
                                className="input"
                                placeholder="Full Name"
                                value={editForm.name}
                                onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                              />
                              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                                <input
                                  className="input"
                                  placeholder="Location"
                                  value={editForm.location}
                                  onChange={(e) => setEditForm((f) => ({ ...f, location: e.target.value }))}
                                />
                                <input
                                  className="input"
                                  placeholder="Occupation"
                                  value={editForm.occupation}
                                  onChange={(e) => setEditForm((f) => ({ ...f, occupation: e.target.value }))}
                                />
                              </div>
                              <input
                                className="input"
                                placeholder="Tags (comma-separated)"
                                value={editForm.tags}
                                onChange={(e) => setEditForm((f) => ({ ...f, tags: e.target.value }))}
                              />
                              <textarea
                                className="textarea"
                                style={{ minHeight: 70 }}
                                placeholder="Biography / Notes"
                                value={editForm.bio}
                                onChange={(e) => setEditForm((f) => ({ ...f, bio: e.target.value }))}
                              />
                              <div style={{ display: "flex", gap: 8 }}>
                                <button
                                  type="button"
                                  className="btn"
                                  disabled={savingEdit}
                                  onClick={() => void saveQuickEdit()}
                                >
                                  {savingEdit ? "Saving..." : "Save Details"}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary"
                                  onClick={() => setEditingPerson(null)}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
                              <Link to={`/persons/${topMatch.person.id}`} className="btn">
                                Open Full Dossier →
                              </Link>
                              <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={() => startQuickEdit(topMatch.person)}
                              >
                                Edit Person Details
                              </button>
                            </div>
                          )}

                          {/* Runner-up Candidates */}
                          {activeFaceObj.face.matches.length > 1 && (
                            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
                              <div className="field-label">Other Candidate Matches</div>
                              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                {activeFaceObj.face.matches.slice(1).map((m, idx) => (
                                  <Link
                                    key={m.person.id}
                                    to={`/persons/${m.person.id}`}
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "space-between",
                                      padding: "6px 8px",
                                      borderRadius: 4,
                                      background: "var(--surface)",
                                      border: "1px solid var(--border)",
                                      fontSize: "0.8rem",
                                    }}
                                  >
                                    <span>
                                      <span className="mono" style={{ color: "var(--muted)", marginRight: 6 }}>
                                        #{idx + 2}
                                      </span>
                                      {m.person.name ?? "Unnamed Subject"}
                                    </span>
                                    <span className="mono" style={{ color: "var(--accent)" }}>
                                      {(m.similarity * 100).toFixed(1)}%
                                    </span>
                                  </Link>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
    </div>
  );
}
