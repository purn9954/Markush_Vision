import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PersonRecord, listPersons, storageUrl } from "../api";
import { SkeletonGrid } from "../components/SkeletonGrid";
import { useUi } from "../components/ToastContext";

export function SearchPage({ userId }: { userId: string }) {
  const { setGlobalLoading } = useUi();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PersonRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(async () => {
      setLoading(true);
      setGlobalLoading(true);
      setError(null);
      try {
        const data = await listPersons(userId, query, 100, 0);
        setResults(data);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
        setGlobalLoading(false);
      }
    }, 220);

    return () => clearTimeout(timer);
  }, [userId, query, setGlobalLoading]);

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>User / Person Search</h2>
      <p style={{ color: "var(--muted)", marginTop: -6 }}>
        Search stored person profiles by name, human past details (bio), location, or occupation.
        To search by photo, use{" "}
        <Link to="/match" style={{ color: "var(--accent)" }}>
          Face Match
        </Link>
        .
      </p>

      {error && <div className="error-banner">{error}</div>}

      <div className="card">
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name, past history, city, or occupation..."
        />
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
                {p.bio && (
                  <div
                    className="person-sub"
                    style={{
                      marginTop: 6,
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {p.bio}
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
