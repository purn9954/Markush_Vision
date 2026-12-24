import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PersonRecord, listPersons, storageUrl } from "../api";
import { SkeletonGrid } from "../components/SkeletonGrid";
import { usePageState } from "../components/PageStateContext";
import { useUi } from "../components/ToastContext";
import { SearchHistoryItem, loadSearchHistory, recordSearchHistory } from "../utils/historyStore";

export function SearchPage({ userId }: { userId: string }) {
  const { setGlobalLoading } = useUi();
  const { searchState, setSearchState } = usePageState();
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState(() => searchParams.get("q") ?? searchState.query);
  const results = searchState.results;
  const setResults = (next: PersonRecord[]) =>
    setSearchState((prev) => ({ ...prev, query, results: next }));
  const [recentSearches, setRecentSearches] = useState<SearchHistoryItem[]>(() =>
    loadSearchHistory(userId)
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const paramQ = searchParams.get("q");
    if (paramQ !== null && paramQ !== query) {
      setQuery(paramQ);
    }
  }, [searchParams]);

  useEffect(() => {
    setRecentSearches(loadSearchHistory(userId));
  }, [userId]);

  useEffect(() => {
    const timer = setTimeout(async () => {
      setLoading(true);
      setGlobalLoading(true);
      setError(null);
      try {
        const data = await listPersons(userId, query, 100, 0);
        setResults(data);
        if (query.trim().length >= 2) {
          const topNames = data.slice(0, 4).map((p) => p.name || "Unnamed");
          const updated = recordSearchHistory(userId, query, data.length, topNames);
          setRecentSearches(updated);
        }
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
        setGlobalLoading(false);
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [userId, query, setGlobalLoading]);

  return (
    <div className="archive-scope">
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
          <h2 style={{ margin: 0 }}>Subject Search</h2>
          <div style={{ color: "var(--muted)", fontSize: "0.85rem", marginTop: 3 }}>
            Search stored person profiles by name, location, occupation, or biography. All searches
            are automatically saved to History.
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link to="/match" className="btn btn-secondary">
            Face Match
          </Link>
          <Link to="/history" className="btn btn-secondary">
            Search History →
          </Link>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="card">
        <input
          className="input"
          value={query}
          onChange={(e) => {
            const val = e.target.value;
            setQuery(val);
            if (val.trim()) {
              setSearchParams({ q: val }, { replace: true });
            } else {
              setSearchParams({}, { replace: true });
            }
          }}
          placeholder="Search by name, past history, city, or occupation..."
        />

        {recentSearches.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 10 }}>
            <span className="mono" style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
              RECENT:
            </span>
            {recentSearches.slice(0, 8).map((item) => (
              <button
                key={item.id}
                type="button"
                className="tag"
                style={{ cursor: "pointer", background: "var(--bg-elevated)" }}
                onClick={() => {
                  setQuery(item.query);
                  setSearchParams({ q: item.query }, { replace: true });
                }}
                title={`${item.resultCount} result(s)`}
              >
                {item.query} ({item.resultCount})
              </button>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <SkeletonGrid count={6} />
      ) : results.length === 0 ? (
        <div className="card" style={{ color: "var(--muted)" }}>
          No matching person profiles found.
        </div>
      ) : (
        <div className="grid">
          {results.map((p) => (
            <Link key={p.id} to={`/persons/${p.id}`} className="person-card">
              {p.primary_face_path ? (
                <img src={storageUrl(p.primary_face_path)} alt={p.name ?? "Unknown"} />
              ) : (
                <div className="person-placeholder">No photo</div>
              )}
              <div className="person-meta">
                <div className="person-name">{p.name ?? "Unnamed Person"}</div>
                <div className="person-sub">
                  {p.location || p.occupation || `${p.face_count} appearances`}
                </div>
                {p.tags.length > 0 && (
                  <div className="tag-row">
                    {p.tags.slice(0, 3).map((t) => (
                      <span key={t} className="tag">
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
