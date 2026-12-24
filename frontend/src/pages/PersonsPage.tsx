import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { VirtualGrid } from "../components/ui/VirtualGrid";
import {
  CoAppearancePair,
  DuplicateSuggestion,
  PersonRecord,
  autoLinkCoAppearances,
  bulkDeletePersons,
  bulkMergePersons,
  deletePerson,
  discoverCoAppearances,
  linkPersonById,
  listPersons,
  mergePersons,
  storageUrl,
  suggestDuplicates,
} from "../api";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EmptyState, SkeletonGrid } from "../components/ui/Primitives";
import { useUi } from "../components/ToastContext";

type FilterMode = "all" | "named" | "unnamed" | "with_bio";
type SortMode = "recent" | "appearances" | "name";

export function PersonsPage({ userId }: { userId: string }) {
  const { notify, setGlobalLoading } = useUi();
  const [persons, setPersons] = useState<PersonRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [sort, setSort] = useState<SortMode>("recent");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [scanningDupes, setScanningDupes] = useState(false);
  const [suggestions, setSuggestions] = useState<DuplicateSuggestion[] | null>(null);
  const [coAppearances, setCoAppearances] = useState<CoAppearancePair[] | null>(null);
  const [scanningCo, setScanningCo] = useState(false);
  const [autoLinkingCo, setAutoLinkingCo] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmState, setConfirmState] = useState<
    | { kind: "single"; person: PersonRecord }
    | { kind: "bulk" }
    | null
  >(null);

  const PAGE_SIZE = 200;

  const load = useCallback(async () => {
    setLoading(true);
    setGlobalLoading(true);
    setError(null);
    try {
      const data = await listPersons(userId, undefined, PAGE_SIZE, 0);
      setPersons(data);
      setHasMore(data.length === PAGE_SIZE);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
      setGlobalLoading(false);
    }
  }, [userId, setGlobalLoading]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const next = await listPersons(userId, undefined, PAGE_SIZE, persons.length);
      setPersons((prev) => [...prev, ...next]);
      setHasMore(next.length === PAGE_SIZE);
    } catch (e) {
      notify((e as Error).message, "err");
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    let list = [...persons];
    if (filter === "named") list = list.filter((p) => Boolean(p.name));
    if (filter === "unnamed") list = list.filter((p) => !p.name);
    if (filter === "with_bio") list = list.filter((p) => Boolean(p.bio));

    if (sort === "appearances") {
      list.sort((a, b) => b.face_count - a.face_count);
    } else if (sort === "name") {
      list.sort((a, b) => (a.name ?? "zzz").localeCompare(b.name ?? "zzz"));
    }
    return list;
  }, [persons, filter, sort]);

  function handleDeletePerson(e: React.MouseEvent, person: PersonRecord) {
    e.preventDefault();
    e.stopPropagation();
    setConfirmState({ kind: "single", person });
  }

  async function executeConfirmedDelete() {
    if (!confirmState) return;
    if (confirmState.kind === "single") {
      const person = confirmState.person;
      setConfirmState(null);
      try {
        await deletePerson(userId, person.id);
        setPersons((prev) => prev.filter((p) => p.id !== person.id));
        notify("Person profile deleted", "ok");
      } catch (err) {
        notify((err as Error).message, "err");
      }
      return;
    }

    setConfirmState(null);
    setBulkBusy(true);
    try {
      await bulkDeletePersons(userId, selectedIds);
      setPersons((prev) => prev.filter((p) => !selectedIds.includes(p.id)));
      setSelectedIds([]);
      notify(`Deleted ${selectedIds.length} profile(s)`, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleDropMerge(e: React.DragEvent, mainPerson: PersonRecord) {
    e.preventDefault();
    setDragOverId(null);
    const childId = draggedId || e.dataTransfer.getData("text/plain");
    setDraggedId(null);
    if (!childId || childId === mainPerson.id) return;

    const child = persons.find((p) => p.id === childId);
    try {
      await mergePersons(userId, mainPerson.id, childId);
      setPersons((prev) =>
        prev
          .filter((p) => p.id !== childId)
          .map((p) =>
            p.id === mainPerson.id
              ? { ...p, face_count: p.face_count + (child?.face_count ?? 0) }
              : p
          )
      );
      notify(
        `Linked into "${mainPerson.name ?? "Main Profile"}". All faces are now inside this profile.`,
        "ok"
      );
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  async function handleDiscoverCoAppearances() {
    setScanningCo(true);
    setGlobalLoading(true);
    try {
      const pairs = await discoverCoAppearances(userId);
      setCoAppearances(pairs);
      notify(
        pairs.length === 0
          ? "No shared-media co-appearances found yet."
          : `Found ${pairs.length} co-appearing pair(s) across media.`,
        "info"
      );
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setScanningCo(false);
      setGlobalLoading(false);
    }
  }

  async function handleAutoLinkAllCo() {
    setAutoLinkingCo(true);
    setGlobalLoading(true);
    try {
      const res = await autoLinkCoAppearances(userId, 1);
      notify(`Auto-linked ${res.linked_pairs_count} co-appearing pair(s) into Relationship Graphs.`, "ok");
      const refreshed = await discoverCoAppearances(userId);
      setCoAppearances(refreshed);
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setAutoLinkingCo(false);
      setGlobalLoading(false);
    }
  }

  async function handleFindDuplicates() {
    setScanningDupes(true);
    setGlobalLoading(true);
    try {
      const found = await suggestDuplicates(userId);
      setSuggestions(found);
      notify(
        found.length === 0
          ? "No borderline duplicate profiles found"
          : `Found ${found.length} possible duplicate pair(s)`,
        "info"
      );
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setScanningDupes(false);
      setGlobalLoading(false);
    }
  }

  async function handleAcceptDuplicate(s: DuplicateSuggestion) {
    try {
      await mergePersons(userId, s.person_a.id, s.person_b.id);
      setPersons((prev) =>
        prev
          .filter((p) => p.id !== s.person_b.id)
          .map((p) =>
            p.id === s.person_a.id
              ? { ...p, face_count: p.face_count + s.person_b.face_count }
              : p
          )
      );
      setSuggestions((prev) =>
        prev
          ? prev.filter(
            (x) =>
              x.person_a.id !== s.person_b.id &&
              x.person_b.id !== s.person_b.id
          )
          : null
      );
      notify("Merged into same person profile!", "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  function toggleSelect(e: React.MouseEvent, id: string) {
    e.preventDefault();
    e.stopPropagation();
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  async function handleBulkMerge() {
    if (selectedIds.length < 2) return;
    setBulkBusy(true);
    const [mainId, ...childIds] = selectedIds;
    try {
      await bulkMergePersons(userId, selectedIds, mainId);
      const addedFaces = persons
        .filter((p) => childIds.includes(p.id))
        .reduce((acc, p) => acc + p.face_count, 0);
      setPersons((prev) =>
        prev
          .filter((p) => !childIds.includes(p.id))
          .map((p) => (p.id === mainId ? { ...p, face_count: p.face_count + addedFaces } : p))
      );
      setSelectedIds([]);
      notify(`Merged ${selectedIds.length} profiles into one!`, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setBulkBusy(false);
    }
  }

  function handleBulkExportPdf() {
    if (selectedIds.length === 0) return;
    const selected = persons.filter((p) => selectedIds.includes(p.id));
    const win = window.open("", "_blank");
    if (!win) {
      notify("Please allow pop-ups to export PDF.", "err");
      return;
    }
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const cardsHtml = selected
      .map((p) => {
        const cfEntries = Object.entries(p.custom_fields || {}).filter(([, v]) => v);
        const cfHtml = cfEntries.length
          ? `<div style="margin-top:6px;font-size:11px;color:#334155;">${cfEntries
              .map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(String(v))}`)
              .join(" &middot; ")}</div>`
          : "";
        return `
          <div style="border:1px solid #cbd5e1;border-radius:6px;padding:12px;margin-bottom:12px;display:flex;gap:14px;page-break-inside:avoid;">
            <img src="${esc(storageUrl(p.primary_face_path))}" style="width:76px;height:76px;object-fit:cover;border-radius:6px;border:1px solid #94a3b8;" />
            <div style="flex:1;">
              <div style="font-size:15px;font-weight:700;color:#0f172a;">${esc(p.name || "Unnamed Subject")}</div>
              <div style="font-size:11px;color:#64748b;margin-top:2px;">ID: ${esc(p.id)} &middot; ${p.face_count} appearance(s)</div>
              ${p.occupation || p.location ? `<div style="font-size:12px;color:#334155;margin-top:4px;">${esc([p.occupation, p.location].filter(Boolean).join(" · "))}</div>` : ""}
              ${p.bio ? `<div style="font-size:12px;color:#1e293b;margin-top:4px;">${esc(p.bio)}</div>` : ""}
              ${cfHtml}
            </div>
          </div>`;
      })
      .join("");
    win.document.write(`<!doctype html><html><head><title>Selected Subjects Dossier</title></head><body style="font-family:system-ui,sans-serif;padding:24px;max-width:820px;margin:0 auto;">
      <h1 style="margin:0 0 4px;">Markush Vision — Bulk Subject Dossier</h1>
      <p style="color:#64748b;font-size:12px;margin:0 0 18px;">Exported ${selected.length} selected profile(s) &middot; ${new Date().toLocaleString()}</p>
      ${cardsHtml}
      <script>setTimeout(() => window.print(), 400);</script>
    </body></html>`);
    win.document.close();
  }

  function handleBulkDelete() {
    if (selectedIds.length === 0) return;
    setConfirmState({ kind: "bulk" });
  }

  return (
    <div className="archive-scope">
      <ConfirmDialog
        open={confirmState !== null}
        title={confirmState?.kind === "bulk" ? "Delete Selected Profiles?" : "Delete Person Profile?"}
        message={
          confirmState?.kind === "bulk"
            ? `Delete ${selectedIds.length} selected person profile(s) and all associated face crops?`
            : `Delete "${confirmState?.kind === "single" ? confirmState.person.name ?? "Unnamed Person" : ""}" and all their face crops?`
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
          <h2 style={{ margin: 0 }}>Person Data &amp; Past Details</h2>
          <p style={{ color: "var(--muted)", margin: "4px 0 0", fontSize: "0.88rem" }}>
            Drag &amp; drop one person card onto another to link/merge them — linked profiles hide
            from this list and all their faces appear inside the main profile.
          </p>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <button
            className="btn btn-secondary"
            onClick={() => void handleDiscoverCoAppearances()}
            disabled={scanningCo}
          >
            {scanningCo ? "Scanning Media..." : "Who Appears Together"}
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => void handleFindDuplicates()}
            disabled={scanningDupes}
          >
            {scanningDupes ? "Scanning Qdrant..." : "Find Possible Duplicates"}
          </button>
          <button className="btn btn-secondary" onClick={() => void load()}>
            Refresh
          </button>
          <Link to="/persons/new" className="btn">
            + Create Person (Optional)
          </Link>
        </div>
      </div>

      {coAppearances && (
        <div className="card panel-accent" style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
            <div>
              <h3 style={{ margin: 0 }}>Who Appears Together ({coAppearances.length})</h3>
              <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>
                Indexed profiles detected together in the same photos or videos.
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {coAppearances.some((p) => !p.already_linked) && (
                <button className="btn" disabled={autoLinkingCo} onClick={() => void handleAutoLinkAllCo()}>
                  {autoLinkingCo ? "Linking..." : "Auto-Link All Unlinked"}
                </button>
              )}
              <button className="btn btn-secondary" onClick={() => setCoAppearances(null)}>
                Close
              </button>
            </div>
          </div>

          {coAppearances.length === 0 ? (
            <div style={{ color: "var(--muted)", fontSize: "0.86rem" }}>
              No shared-media co-appearances found yet.
            </div>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {coAppearances.map((pair) => (
                <div
                  key={`${pair.person_a.id}-${pair.person_b.id}`}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: 12,
                    borderRadius: 6,
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <img
                      src={storageUrl(pair.person_a.primary_face_path)}
                      alt=""
                      style={{ width: 48, height: 48, borderRadius: 6, objectFit: "cover" }}
                    />
                    <span style={{ fontWeight: 700, color: "#20D6A0" }}>↔</span>
                    <img
                      src={storageUrl(pair.person_b.primary_face_path)}
                      alt=""
                      style={{ width: 48, height: 48, borderRadius: 6, objectFit: "cover" }}
                    />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>
                        <Link to={`/persons/${pair.person_a.id}`} style={{ color: "var(--text)", textDecoration: "none" }}>
                          {pair.person_a.name ?? "Unnamed"}
                        </Link>
                        {" & "}
                        <Link to={`/persons/${pair.person_b.id}`} style={{ color: "var(--text)", textDecoration: "none" }}>
                          {pair.person_b.name ?? "Unnamed"}
                        </Link>
                      </div>
                      <div style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
                        Shared Media: <strong>{pair.shared_media_count}</strong>
                        {pair.sample_filenames.length > 0 ? ` (${pair.sample_filenames.slice(0, 2).join(", ")})` : ""}
                      </div>
                    </div>
                  </div>
                  <div>
                    {pair.already_linked ? (
                      <span className="badge completed">Linked in Graph</span>
                    ) : (
                      <button
                        className="btn btn-secondary"
                        onClick={() => {
                          void (async () => {
                            try {
                              await linkPersonById(userId, pair.person_a.id, pair.person_b.id, "Co-Appears With");
                              setCoAppearances((prev) =>
                                prev
                                  ? prev.map((x) =>
                                      x.person_a.id === pair.person_a.id && x.person_b.id === pair.person_b.id
                                        ? { ...x, already_linked: true }
                                        : x
                                    )
                                  : prev
                              );
                              notify("Linked Co-Appears With in Relationship Graph.", "ok");
                            } catch (err) {
                              notify((err as Error).message, "err");
                            }
                          })();
                        }}
                      >
                        + Link Co-Appears With
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {suggestions && (
        <div className="card panel-accent">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>Possible Same Person ({suggestions.length})</h3>
            <button className="btn btn-secondary" onClick={() => setSuggestions(null)}>
              Close
            </button>
          </div>
          {suggestions.length === 0 ? (
            <div style={{ color: "var(--muted)", fontSize: "0.86rem" }}>
              No borderline duplicate pairs found between 35% and 48% similarity.
            </div>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {suggestions.map((s) => (
                <div
                  key={`${s.person_a.id}-${s.person_b.id}`}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: 12,
                    borderRadius: 12,
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <img
                      src={storageUrl(s.person_a.primary_face_path)}
                      alt=""
                      style={{ width: 52, height: 52, borderRadius: 10, objectFit: "cover" }}
                    />
                    <span style={{ fontWeight: 700, color: "var(--accent)" }}>↔</span>
                    <img
                      src={storageUrl(s.person_b.primary_face_path)}
                      alt=""
                      style={{ width: 52, height: 52, borderRadius: 10, objectFit: "cover" }}
                    />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>
                        {s.person_a.name ?? "Unnamed"} &amp; {s.person_b.name ?? "Unnamed"}
                      </div>
                      <div style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
                        Similarity {(s.similarity * 100).toFixed(1)}% ·{" "}
                        {s.person_a.face_count} + {s.person_b.face_count} faces
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button className="btn" onClick={() => void handleAcceptDuplicate(s)}>
                      Merge (Same Person)
                    </button>
                    <button
                      className="btn btn-secondary"
                      onClick={() =>
                        setSuggestions((prev) =>
                          prev
                            ? prev.filter(
                              (x) =>
                                !(
                                  x.person_a.id === s.person_a.id &&
                                  x.person_b.id === s.person_b.id
                                )
                            )
                            : null
                        )
                      }
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Filter & Sort Toolbar */}
      <div
        className="card"
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
          alignItems: "center",
          justifyContent: "space-between",
          padding: "12px 16px",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {(
            [
              ["all", "All"],
              ["named", "Named"],
              ["unnamed", "Unnamed"],
              ["with_bio", "Has Past Details"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={`btn ${filter === key ? "" : "btn-secondary"}`}
              style={{ padding: "6px 12px", fontSize: "0.8rem" }}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <select
            className="select"
            style={{ width: 165, padding: "7px 10px" }}
            value={sort}
            onChange={(e) => setSort(e.target.value as SortMode)}
          >
            <option value="recent">Sort: Most Recent</option>
            <option value="appearances">Sort: Appearances</option>
            <option value="name">Sort: Name A–Z</option>
          </select>
          <button
            className="btn btn-secondary"
            style={{ padding: "7px 12px" }}
            onClick={() => setView(view === "grid" ? "list" : "grid")}
          >
            {view === "grid" ? "List" : "Grid"}
          </button>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {loading ? (
        <SkeletonGrid count={8} />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No person profiles match this filter"
          description="Try clearing the search query or switch filter chips."
        />
      ) : view === "grid" ? (
        <VirtualGrid
          items={filtered}
          minColWidth={220}
          gap={14}
          estimateRowHeight={400}
          getKey={(p) => p.id}
          renderItem={(p) => {
            const isChecked = selectedIds.includes(p.id);
            return (
              <div className="card-select-wrap">
                <button
                  type="button"
                  className={`card-checkbox ${isChecked ? "checked" : ""}`}
                  onClick={(e) => toggleSelect(e, p.id)}
                  title="Select profile"
                >
                  {isChecked ? "✓" : ""}
                </button>
                <Link
                  to={`/persons/${p.id}`}
                  className={`person-card ${dragOverId === p.id ? "drag-over" : ""}`}
                  draggable
                  onDragStart={(e) => {
                    setDraggedId(p.id);
                    e.dataTransfer.setData("text/plain", p.id);
                  }}
                  onDragEnd={() => {
                    setDraggedId(null);
                    setDragOverId(null);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (draggedId && draggedId !== p.id) {
                      setDragOverId(p.id);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverId === p.id) setDragOverId(null);
                  }}
                  onDrop={(e) => void handleDropMerge(e, p)}
                >
                  {p.primary_face_path ? (
                    <img
                      src={storageUrl(p.primary_face_path)}
                      alt={p.name ?? "Unknown"}
                      loading="lazy"
                      style={{ aspectRatio: "4 / 5", width: "100%", objectFit: "cover" }}
                    />
                  ) : (
                    <div className="person-placeholder" style={{ aspectRatio: "4 / 5" }}>
                      No photo
                    </div>
                  )}
                  <div className="person-meta">
                    <div className="person-name" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {p.name ?? "Unnamed Person"}
                      </span>
                      {p.is_watchlist && (
                        <span className="badge" style={{ color: "#FF5263", borderColor: "rgba(255,82,99,0.5)", fontSize: "0.62rem" }}>
                          WATCHLIST
                        </span>
                      )}
                    </div>
                    <div className="person-sub">
                      {p.face_count} {p.face_count === 1 ? "appearance" : "appearances"}
                      {p.location ? ` · ${p.location}` : ""}
                    </div>
                    {p.bio && (
                      <div
                        style={{
                          fontSize: "0.75rem",
                          color: "var(--muted)",
                          marginTop: 4,
                          display: "-webkit-box",
                          WebkitLineClamp: 3,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {p.bio}
                      </div>
                    )}
                    {p.tags.length > 0 && (
                      <div className="tag-row">
                        {p.tags.slice(0, 3).map((t) => (
                          <span key={t} className="tag">
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                    <div style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: "4px 10px", fontSize: "0.75rem", color: "#fca5a5" }}
                        onClick={(e) => void handleDeletePerson(e, p)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </Link>
              </div>
            );
          }}
        />
      ) : (
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          {filtered.map((p) => (
            <Link
              key={p.id}
              to={`/persons/${p.id}`}
              draggable
              onDragStart={(e) => {
                setDraggedId(p.id);
                e.dataTransfer.setData("text/plain", p.id);
              }}
              onDragEnd={() => {
                setDraggedId(null);
                setDragOverId(null);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (draggedId && draggedId !== p.id) {
                  setDragOverId(p.id);
                }
              }}
              onDragLeave={() => {
                if (dragOverId === p.id) setDragOverId(null);
              }}
              onDrop={(e) => void handleDropMerge(e, p)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 14,
                padding: "12px 16px",
                borderBottom: "1px solid var(--border)",
                background: dragOverId === p.id ? "rgba(34, 197, 94, 0.14)" : undefined,
              }}
            >
              {p.primary_face_path ? (
                <img
                  src={storageUrl(p.primary_face_path)}
                  alt={p.name ?? "Unknown"}
                  style={{ width: 52, height: 52, borderRadius: 10, objectFit: "cover" }}
                />
              ) : (
                <div
                  className="person-placeholder"
                  style={{ width: 52, height: 52, borderRadius: 10, fontSize: "0.7rem" }}
                >
                  N/A
                </div>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{p.name ?? "Unnamed Person"}</div>
                <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                  {p.location || p.occupation || "No location/occupation"} · {p.face_count} appearances
                </div>
              </div>
              <span className="badge">{p.bio ? "Has Past Details" : "Add Past"}</span>
            </Link>
          ))}
        </div>
      )}

      {hasMore && (
        <div style={{ textAlign: "center", marginTop: 20 }}>
          <button className="btn btn-secondary" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? "Loading more..." : "Load More Profiles"}
          </button>
        </div>
      )}

      {selectedIds.length > 0 && (
        <div className="bulk-bar">
          <span style={{ fontWeight: 700, fontSize: "0.9rem" }}>
            {selectedIds.length} selected
          </span>
          {selectedIds.length >= 2 && (
            <button
              className="btn"
              disabled={bulkBusy}
              onClick={() => void handleBulkMerge()}
            >
              Merge Selected
            </button>
          )}
          <button
            className="btn btn-secondary"
            disabled={bulkBusy}
            onClick={handleBulkExportPdf}
          >
            Export to PDF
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
    </div>
  );
}
