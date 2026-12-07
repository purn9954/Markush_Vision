import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { storageUrl } from "../api";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EmptyState } from "../components/EmptyState";
import { FaceDetectionOverlay } from "../components/FaceDetectionOverlay";
import { useUi } from "../components/ToastContext";
import {
  SavedMatchHistoryItem,
  SearchHistoryItem,
  clearMatchHistory,
  clearSearchHistory,
  deleteMatchHistoryItem,
  deleteSearchHistoryItem,
  loadMatchHistory,
  loadSearchHistory,
} from "../utils/historyStore";

type HistoryTab = "matches" | "searches";

function formatTimestamp(ms?: number | null): string | null {
  if (ms === null || ms === undefined) return null;
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(2).padStart(5, "0");
  return `${String(mins).padStart(2, "0")}:${secs}`;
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

export function HistoryPage({ userId }: { userId: string }) {
  const { notify } = useUi();
  const [tab, setTab] = useState<HistoryTab>("matches");
  const [matches, setMatches] = useState<SavedMatchHistoryItem[]>(() => loadMatchHistory(userId));
  const [searches, setSearches] = useState<SearchHistoryItem[]>(() => loadSearchHistory(userId));
  const [filterText, setFilterText] = useState("");
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [selectedFaceIdx, setSelectedFaceIdx] = useState<number>(0);
  const [confirmClear, setConfirmClear] = useState<HistoryTab | null>(null);

  useEffect(() => {
    const m = loadMatchHistory(userId);
    const s = loadSearchHistory(userId);
    setMatches(m);
    setSearches(s);
    setSelectedMatchId(m[0]?.id ?? null);
    setSelectedFaceIdx(0);
  }, [userId]);

  const filteredMatches = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return matches;
    return matches.filter((m) => {
      if (m.filename.toLowerCase().includes(q)) return true;
      return m.faces.some((f) =>
        f.matches.some(
          (cand) =>
            (cand.person.name ?? "").toLowerCase().includes(q) ||
            (cand.person.location ?? "").toLowerCase().includes(q) ||
            (cand.person.occupation ?? "").toLowerCase().includes(q)
        )
      );
    });
  }, [matches, filterText]);

  const activeItem =
    filteredMatches.find((m) => m.id === selectedMatchId) ?? filteredMatches[0] ?? null;

  const activeFace = activeItem?.faces[selectedFaceIdx] ?? activeItem?.faces[0] ?? null;
  const activeFaceIdx = activeItem?.faces[selectedFaceIdx] ? selectedFaceIdx : 0;
  const topMatch = activeFace?.matches[0] ?? null;

  function handleDeleteMatch(id: string) {
    const next = deleteMatchHistoryItem(userId, id);
    setMatches(next);
    if (selectedMatchId === id) {
      setSelectedMatchId(next[0]?.id ?? null);
      setSelectedFaceIdx(0);
    }
    notify("Removed saved match from history", "info");
  }

  function handleDeleteSearch(id: string) {
    const next = deleteSearchHistoryItem(userId, id);
    setSearches(next);
    notify("Removed search entry", "info");
  }

  function handleConfirmClear() {
    if (confirmClear === "matches") {
      clearMatchHistory(userId);
      setMatches([]);
      setSelectedMatchId(null);
      notify("Cleared all saved match history", "info");
    } else if (confirmClear === "searches") {
      clearSearchHistory(userId);
      setSearches([]);
      notify("Cleared all search history", "info");
    }
    setConfirmClear(null);
  }

  return (
    <div>
      <ConfirmDialog
        open={confirmClear !== null}
        title={confirmClear === "matches" ? "Clear Match History?" : "Clear Search History?"}
        message={
          confirmClear === "matches"
            ? "This will permanently remove all saved face match snapshots and results from your browser history."
            : "This will permanently remove all saved subject search queries from your browser history."
        }
        confirmLabel="Clear All"
        onConfirm={handleConfirmClear}
        onCancel={() => setConfirmClear(null)}
      />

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
          <h2 style={{ margin: 0 }}>Investigation History</h2>
          <div style={{ color: "var(--muted)", fontSize: "0.85rem", marginTop: 3 }}>
            View saved face match photos &amp; results without re-scanning, or replay past subject searches.
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link to="/match" className="btn btn-secondary">
            New Face Match
          </Link>
          <Link to="/search" className="btn btn-secondary">
            New Search
          </Link>
        </div>
      </div>

      {/* Tab & Filter Bar */}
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
            className={`btn ${tab === "matches" ? "" : "btn-secondary"}`}
            onClick={() => setTab("matches")}
          >
            Saved Face Matches ({matches.length})
          </button>
          <button
            type="button"
            className={`btn ${tab === "searches" ? "" : "btn-secondary"}`}
            onClick={() => setTab("searches")}
          >
            Subject Search History ({searches.length})
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {tab === "matches" && matches.length > 0 && (
            <>
              <input
                className="input"
                style={{ width: 220, padding: "6px 10px", fontSize: "0.82rem" }}
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter by file or person..."
              />
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setConfirmClear("matches")}
              >
                Clear All
              </button>
            </>
          )}
          {tab === "searches" && searches.length > 0 && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => setConfirmClear("searches")}
            >
              Clear All
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: SAVED FACE MATCHES */}
      {tab === "matches" && (
        <>
          {filteredMatches.length === 0 ? (
            <EmptyState
              title="No saved face match history"
              description="Run a Face Match on any photo or video and click 'Save Result to History' to keep the image and matched person details here permanently."
              action={
                <Link to="/match" className="btn">
                  Go to Face Match →
                </Link>
              }
            />
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(250px, 310px) 1fr",
                gap: 16,
                alignItems: "start",
              }}
            >
              {/* Saved Match List */}
              <div className="card" style={{ padding: 10, maxHeight: 720, overflowY: "auto" }}>
                <div className="field-label" style={{ padding: "4px 6px" }}>
                  Saved Sessions ({filteredMatches.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {filteredMatches.map((m) => {
                    const isSelected = activeItem?.id === m.id;
                    const matchedCnt = m.faces.filter((f) => f.matches.length > 0).length;
                    const bestSim = m.faces.reduce(
                      (max, f) => Math.max(max, f.matches[0]?.similarity ?? 0),
                      0
                    );
                    const thumb = m.imageDataUrl || m.faces[0]?.crop_data_url || null;

                    return (
                      <div
                        key={m.id}
                        onClick={() => {
                          setSelectedMatchId(m.id);
                          setSelectedFaceIdx(0);
                        }}
                        style={{
                          display: "flex",
                          gap: 10,
                          padding: 9,
                          borderRadius: 4,
                          cursor: "pointer",
                          background: isSelected ? "var(--accent-soft)" : "var(--bg-elevated)",
                          border: `1px solid ${isSelected ? "var(--accent)" : "var(--border)"}`,
                        }}
                      >
                        {thumb ? (
                          <img
                            src={thumb}
                            alt={m.filename}
                            style={{
                              width: 52,
                              height: 52,
                              borderRadius: 4,
                              objectFit: "cover",
                              border: "1px solid var(--border-strong)",
                              flexShrink: 0,
                            }}
                          />
                        ) : (
                          <div
                            className="person-placeholder"
                            style={{ width: 52, height: 52, borderRadius: 4, fontSize: "0.68rem", flexShrink: 0 }}
                          >
                            {m.mediaType.toUpperCase()}
                          </div>
                        )}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 600, fontSize: "0.84rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                            {m.filename}
                          </div>
                          <div className="mono" style={{ fontSize: "0.68rem", color: "var(--muted)", marginTop: 2 }}>
                            {new Date(m.savedAt).toLocaleString()}
                          </div>
                          <div style={{ display: "flex", gap: 5, marginTop: 4, flexWrap: "wrap" }}>
                            <span className="badge">{m.faces.length} face(s)</span>
                            {matchedCnt > 0 ? (
                              <span className="badge completed">
                                {matchedCnt} matched · {Math.round(bestSim * 100)}%
                              </span>
                            ) : (
                              <span className="badge pending">0 matched</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Saved Match Forensic Detail Viewer */}
              {activeItem && (
                <div className="card panel-accent">
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                      paddingBottom: 12,
                      marginBottom: 14,
                      borderBottom: "1px solid var(--border)",
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="badge completed">SAVED SNAPSHOT</span>
                        <h3 style={{ margin: 0 }}>{activeItem.filename}</h3>
                      </div>
                      <div className="mono" style={{ fontSize: "0.73rem", color: "var(--muted)", marginTop: 3 }}>
                        Saved {new Date(activeItem.savedAt).toLocaleString()} · {activeItem.mediaType.toUpperCase()} ·{" "}
                        {activeItem.faces.length} face(s)
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                      onClick={() => handleDeleteMatch(activeItem.id)}
                    >
                      Delete Snapshot
                    </button>
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "minmax(280px, 1.1fr) minmax(280px, 1fr)",
                      gap: 18,
                      alignItems: "start",
                    }}
                  >
                    {/* Left: Saved Photo with FaceDetectionOverlay + Face Strip */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      {activeItem.imageDataUrl ? (
                        <FaceDetectionOverlay
                          src={activeItem.imageDataUrl}
                          alt={activeItem.filename}
                          faces={activeItem.faces.map((f) => ({
                            bbox: f.bbox,
                            det_confidence: f.det_confidence,
                            matched: f.matches.length > 0,
                          }))}
                          selectedIdx={activeFaceIdx}
                          onSelectFace={(next) => {
                            if (next !== null) setSelectedFaceIdx(next);
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            padding: 20,
                            borderRadius: 4,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border)",
                            color: "var(--muted)",
                            fontSize: "0.84rem",
                          }}
                        >
                          Video session snapshot — select any tracked face crop below to inspect matched person details.
                        </div>
                      )}

                      {activeItem.faces.length > 0 && (
                        <div>
                          <div className="field-label">Saved Face Detections ({activeItem.faces.length})</div>
                          <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }}>
                            {activeItem.faces.map((f, idx) => {
                              const isSel = activeFaceIdx === idx;
                              const ts = formatTimestamp(f.frame_timestamp_ms);
                              const hasMatch = f.matches.length > 0;
                              return (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => setSelectedFaceIdx(idx)}
                                  style={{
                                    minWidth: 106,
                                    padding: 6,
                                    borderRadius: 4,
                                    textAlign: "left",
                                    cursor: "pointer",
                                    color: "var(--text)",
                                    background: isSel ? "var(--accent-soft)" : "var(--bg-elevated)",
                                    border: `1px solid ${
                                      isSel ? "var(--accent)" : hasMatch ? "rgba(32, 214, 160, 0.4)" : "var(--border)"
                                    }`,
                                  }}
                                >
                                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    {f.crop_data_url ? (
                                      <img
                                        src={f.crop_data_url}
                                        alt={`Face ${idx + 1}`}
                                        style={{ width: 38, height: 38, borderRadius: 3, objectFit: "cover" }}
                                      />
                                    ) : (
                                      <div className="person-placeholder" style={{ width: 38, height: 38, fontSize: "0.65rem" }}>
                                        F-{idx + 1}
                                      </div>
                                    )}
                                    <div>
                                      <div className="mono" style={{ fontSize: "0.7rem", fontWeight: 700, color: "var(--accent)" }}>
                                        F-{String(idx + 1).padStart(2, "0")}
                                      </div>
                                      <div className="mono" style={{ fontSize: "0.66rem", color: hasMatch ? "var(--ok)" : "var(--warn)" }}>
                                        {hasMatch ? `${Math.round(f.matches[0].similarity * 100)}%` : "NONE"}
                                      </div>
                                    </div>
                                  </div>
                                  {ts && (
                                    <div className="mono" style={{ fontSize: "0.64rem", color: "var(--muted)", marginTop: 3 }}>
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

                    {/* Right: Saved Person Details */}
                    <div
                      style={{
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border)",
                        borderRadius: 5,
                        padding: 15,
                      }}
                    >
                      {!activeFace ? (
                        <div style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                          No faces were recorded in this snapshot.
                        </div>
                      ) : !topMatch ? (
                        <div>
                          <span className="badge pending" style={{ marginBottom: 8 }}>NO MATCH FOUND</span>
                          <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>
                            No matching profile was found at the time this photo was scanned.
                          </div>
                        </div>
                      ) : (
                        <>
                          <div style={{ display: "flex", gap: 12, alignItems: "flex-start", marginBottom: 12 }}>
                            {topMatch.person.primary_face_path ? (
                              <img
                                src={storageUrl(topMatch.person.primary_face_path)}
                                alt={topMatch.person.name ?? "Match"}
                                style={{
                                  width: 78,
                                  height: 78,
                                  borderRadius: 4,
                                  objectFit: "cover",
                                  border: "1px solid var(--ok)",
                                  flexShrink: 0,
                                }}
                              />
                            ) : (
                              <div className="person-placeholder" style={{ width: 78, height: 78, borderRadius: 4, flexShrink: 0 }}>
                                N/A
                              </div>
                            )}

                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                <h3 style={{ margin: 0, fontSize: "1.05rem" }}>
                                  {topMatch.person.name ?? "Unnamed Subject"}
                                </h3>
                                <SimilarityRing score={topMatch.similarity} />
                              </div>
                              <div className="mono" style={{ fontSize: "0.73rem", color: "var(--ok)", marginTop: 2 }}>
                                Similarity: {(topMatch.similarity * 100).toFixed(1)}%
                              </div>
                              {topMatch.person.occupation && (
                                <div style={{ fontSize: "0.82rem", marginTop: 4 }}>
                                  <strong>Role:</strong> {topMatch.person.occupation}
                                </div>
                              )}
                              {topMatch.person.location && (
                                <div style={{ fontSize: "0.8rem", color: "var(--muted)", marginTop: 2 }}>
                                  <strong>Location:</strong> {topMatch.person.location}
                                </div>
                              )}
                            </div>
                          </div>

                          {topMatch.person.tags.length > 0 && (
                            <div className="tag-row" style={{ marginBottom: 10 }}>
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
                                fontSize: "0.8rem",
                                lineHeight: 1.5,
                                whiteSpace: "pre-wrap",
                                maxHeight: 160,
                                overflowY: "auto",
                                marginBottom: 12,
                              }}
                            >
                              {topMatch.person.bio}
                            </div>
                          )}

                          <Link to={`/persons/${topMatch.person.id}`} className="btn">
                            Open Live Dossier →
                          </Link>

                          {activeFace.matches.length > 1 && (
                            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10, marginTop: 12 }}>
                              <div className="field-label">Other Saved Candidates</div>
                              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                {activeFace.matches.slice(1).map((m, i) => (
                                  <Link
                                    key={m.person.id}
                                    to={`/persons/${m.person.id}`}
                                    style={{
                                      display: "flex",
                                      justifyContent: "space-between",
                                      padding: "6px 8px",
                                      borderRadius: 4,
                                      background: "var(--surface)",
                                      border: "1px solid var(--border)",
                                      fontSize: "0.8rem",
                                    }}
                                  >
                                    <span>#{i + 2} {m.person.name ?? "Unnamed Subject"}</span>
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
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* TAB 2: SUBJECT SEARCH HISTORY */}
      {tab === "searches" && (
        <>
          {searches.length === 0 ? (
            <EmptyState
              title="No subject search history yet"
              description="Every search you run on Subject Search is automatically recorded here so you can jump back to past queries anytime."
              action={
                <Link to="/search" className="btn">
                  Go to Subject Search →
                </Link>
              }
            />
          ) : (
            <div className="card" style={{ padding: 0, overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem", textAlign: "left" }}>
                <thead>
                  <tr style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--border)" }}>
                    <th style={{ padding: "11px 14px" }} className="field-label">Search Query</th>
                    <th style={{ padding: "11px 14px" }} className="field-label">Results</th>
                    <th style={{ padding: "11px 14px" }} className="field-label">Top Matches</th>
                    <th style={{ padding: "11px 14px" }} className="field-label">Searched At</th>
                    <th style={{ padding: "11px 14px" }} className="field-label">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {searches.map((s) => (
                    <tr key={s.id} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "10px 14px", fontWeight: 600 }}>{s.query}</td>
                      <td style={{ padding: "10px 14px" }}>
                        <span className="badge">{s.resultCount} found</span>
                      </td>
                      <td style={{ padding: "10px 14px" }}>
                        {s.topNames.length > 0 ? (
                          <div className="tag-row" style={{ marginTop: 0 }}>
                            {s.topNames.map((n, idx) => (
                              <span key={idx} className="tag">{n}</span>
                            ))}
                          </div>
                        ) : (
                          <span style={{ color: "var(--muted)" }}>—</span>
                        )}
                      </td>
                      <td className="mono" style={{ padding: "10px 14px", fontSize: "0.74rem", color: "var(--muted)" }}>
                        {new Date(s.searchedAt).toLocaleString()}
                      </td>
                      <td style={{ padding: "10px 14px" }}>
                        <div style={{ display: "flex", gap: 8 }}>
                          <Link
                            to={`/search?q=${encodeURIComponent(s.query)}`}
                            className="btn btn-secondary"
                            style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                          >
                            Re-run →
                          </Link>
                          <button
                            type="button"
                            className="btn btn-danger"
                            style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                            onClick={() => handleDeleteSearch(s.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

