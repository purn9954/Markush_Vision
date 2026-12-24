import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { createManualPerson } from "../api";

export function CreatePersonPage({ userId }: { userId: string }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [occupation, setOccupation] = useState("");
  const [tags, setTags] = useState("");
  const [bio, setBio] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setPhotoPreview(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPhotoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() && !file) {
      setError("Please provide at least a Full Name or a Face Photo.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const created = await createManualPerson(userId, {
        name,
        bio,
        location,
        occupation,
        tags,
        file,
      });
      navigate(`/persons/${created.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="archive-scope">
      <div style={{ marginBottom: 14 }}>
        <Link to="/persons" style={{ color: "var(--accent)", fontSize: "0.9rem" }}>
          ← Back to Person Profiles
        </Link>
      </div>
      <h2 style={{ marginTop: 0 }}>Create Person Dossier</h2>
      <p style={{ color: "var(--muted)", marginTop: -6 }}>
        Create a profile manually with a photograph and metadata, or upload media on Ingest &amp; Add Face.
      </p>

      {error && <div className="error-banner">{error}</div>}

      <form className="card" onSubmit={(e) => void handleSubmit(e)}>
        <div style={{ display: "grid", gap: 14 }}>
          <div>
            <label className="field-label">Full Name</label>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Rahul Sharma"
            />
          </div>

          <div>
            <label className="field-label">Face Photo (optional — indexes into Qdrant)</label>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
              {photoPreview && (
                <img
                  src={photoPreview}
                  alt="Selected portrait preview"
                  style={{
                    width: 72,
                    height: 72,
                    borderRadius: 4,
                    objectFit: "cover",
                    border: "1px solid var(--accent-border)",
                  }}
                />
              )}
              <input
                className="input"
                style={{ flex: 1, minWidth: 220 }}
                type="file"
                accept="image/*"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              {file && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setFile(null)}
                >
                  Clear Photo
                </button>
              )}
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 12 }}>
            <div>
              <label className="field-label">Location</label>
              <input
                className="input"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="City / State / Country"
              />
            </div>
            <div>
              <label className="field-label">Occupation / Role</label>
              <input
                className="input"
                value={occupation}
                onChange={(e) => setOccupation(e.target.value)}
                placeholder="Role or organization"
              />
            </div>
          </div>

          <div>
            <label className="field-label">Tags (comma separated)</label>
            <input
              className="input"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="e.g., verified, vip, 2026"
            />
          </div>

          <div>
            <label className="field-label">Biography / Past History / Notes</label>
            <textarea
              className="textarea"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Add background, past events, timeline, or notes about this person..."
            />
          </div>

          <div style={{ display: "flex", gap: 10 }}>
            <button type="submit" className="btn" disabled={saving}>
              {saving ? "Creating..." : "Create Person Profile"}
            </button>
            <Link to="/persons" className="btn btn-secondary">
              Cancel
            </Link>
          </div>
        </div>
      </form>
    </div>
  );
}
