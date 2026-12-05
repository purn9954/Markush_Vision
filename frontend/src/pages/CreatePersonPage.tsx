import { FormEvent, useState } from "react";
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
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
    <div>
      <div style={{ marginBottom: 14 }}>
        <Link to="/persons" style={{ color: "var(--accent)", fontSize: "0.9rem" }}>
          ← Back to Person Data
        </Link>
      </div>
      <h2 style={{ marginTop: 0 }}>Create Person Profile (Optional)</h2>
      <p style={{ color: "var(--muted)", marginTop: -6 }}>
        Manual creation is optional — uploading images/videos creates profiles automatically.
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
            <input
              className="input"
              type="file"
              accept="image/*"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div>
              <label className="field-label">Location</label>
              <input
                className="input"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="City / Country"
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
              placeholder="e.g., family, college, 2024-event"
            />
          </div>

          <div>
            <label className="field-label">Human Past Details / History / Notes</label>
            <textarea
              className="textarea"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Add background, past events, timeline, or notes about this person..."
            />
          </div>

          <div>
            <button type="submit" className="btn" disabled={saving}>
              {saving ? "Creating..." : "Create Person Profile"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

