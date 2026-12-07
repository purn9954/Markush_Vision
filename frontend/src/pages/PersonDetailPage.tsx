import { FormEvent, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  FaceRecord,
  LinkedPersonRecord,
  PersonRecord,
  deleteFace,
  deletePerson,
  getPersonDetail,
  linkPersonById,
  setPrimaryAvatar,
  storageUrl,
  unlinkPerson,
  updatePersonDetails,
} from "../api";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { MediaViewerModal, formatVideoTimestamp } from "../components/MediaViewerModal";
import { RelationshipGraph } from "../components/RelationshipGraph";
import { useUi } from "../components/ToastContext";

export function PersonDetailPage({ userId }: { userId: string }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { notify, setGlobalLoading } = useUi();
  const [person, setPerson] = useState<PersonRecord | null>(null);
  const [faces, setFaces] = useState<FaceRecord[]>([]);
  const [faceSort, setFaceSort] = useState<"sharpest" | "newest" | "timestamp">("sharpest");
  const [links, setLinks] = useState<LinkedPersonRecord[]>([]);
  const [viewingIdx, setViewingIdx] = useState<number | null>(null);
  const [linkTargetId, setLinkTargetId] = useState("");
  const [linkRelation, setLinkRelation] = useState("Related");
  const [linking, setLinking] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "person" }
    | { kind: "face"; faceId: string }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [occupation, setOccupation] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [bio, setBio] = useState("");

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setGlobalLoading(true);
    setError(null);
    getPersonDetail(userId, id)
      .then((res) => {
        setPerson(res.person);
        setFaces(res.faces);
        setLinks(res.links ?? []);
        setName(res.person.name ?? "");
        setLocation(res.person.location ?? "");
        setOccupation(res.person.occupation ?? "");
        setTagsText((res.person.tags ?? []).join(", "));
        setBio(res.person.bio ?? "");
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => {
        setLoading(false);
        setGlobalLoading(false);
      });
  }, [id, userId, setGlobalLoading]);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!id) return;
    setSaving(true);
    setError(null);
    try {
      const tags = tagsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const updated = await updatePersonDetails(userId, id, {
        name: name.trim() || undefined,
        location: location.trim() || undefined,
        occupation: occupation.trim() || undefined,
        bio: bio.trim() || undefined,
        tags,
      });
      setPerson(updated);
      notify("Person details & past history saved", "ok");
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setSaving(false);
    }
  }

  function copyId() {
    if (!person) return;
    void navigator.clipboard.writeText(person.id);
    notify("Copied Person ID to clipboard", "info");
  }

  function handleDeletePerson() {
    if (!person) return;
    setConfirmAction({ kind: "person" });
  }

  function handleDeleteFace(faceId: string) {
    setConfirmAction({ kind: "face", faceId });
  }

  async function executeConfirmAction() {
    if (!confirmAction) return;
    if (confirmAction.kind === "person" && person) {
      setConfirmAction(null);
      try {
        await deletePerson(userId, person.id);
        notify("Person profile deleted", "ok");
        navigate("/persons");
      } catch (err) {
        notify((err as Error).message, "err");
      }
      return;
    }

    if (confirmAction.kind === "face") {
      const faceId = confirmAction.faceId;
      setConfirmAction(null);
      try {
        await deleteFace(userId, faceId);
        setFaces((prev) => prev.filter((f) => f.id !== faceId));
        setPerson((prev) =>
          prev ? { ...prev, face_count: Math.max(0, prev.face_count - 1) } : prev
        );
        notify("Face appearance deleted", "ok");
      } catch (err) {
        notify((err as Error).message, "err");
      }
    }
  }

  async function handleLinkPerson(e: FormEvent) {
    e.preventDefault();
    if (!id || !linkTargetId.trim()) return;
    setLinking(true);
    try {
      const updatedLinks = await linkPersonById(
        userId,
        id,
        linkTargetId.trim(),
        linkRelation.trim() || "Related"
      );
      setLinks(updatedLinks);
      setLinkTargetId("");
      notify("Linked person profile!", "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setLinking(false);
    }
  }

  async function handleUnlink(targetId: string) {
    if (!id) return;
    try {
      await unlinkPerson(userId, id, targetId);
      setLinks((prev) => prev.filter((l) => l.linked_person_id !== targetId));
      notify("Profile unlinked", "info");
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  async function handleSetAvatar(faceId: string) {
    if (!id) return;
    try {
      const updated = await setPrimaryAvatar(userId, id, faceId);
      setPerson(updated);
      notify("Primary avatar updated!", "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  const sortedFaces = useMemo(() => {
    const list = [...faces];
    if (faceSort === "sharpest") {
      list.sort((a, b) => (b.quality_score ?? 0) - (a.quality_score ?? 0));
    } else if (faceSort === "timestamp") {
      list.sort((a, b) => {
        const ta = a.frame_timestamp_ms ?? Number.MAX_SAFE_INTEGER;
        const tb = b.frame_timestamp_ms ?? Number.MAX_SAFE_INTEGER;
        return ta - tb;
      });
    } else {
      list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    return list;
  }, [faces, faceSort]);

  if (loading) {
    return (
      <div className="card">
        <div className="skeleton" style={{ height: 180 }} />
      </div>
    );
  }

  if (!person) {
    return (
      <div className="card">
        <div className="error-banner">{error || "Person not found"}</div>
        <Link to="/persons" style={{ color: "var(--accent)" }}>
          ← Back to Person Data
        </Link>
      </div>
    );
  }

  return (
    <div>
      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction?.kind === "person" ? "Delete Person Dossier?" : "Delete Face Appearance?"}
        message={
          confirmAction?.kind === "person"
            ? `Delete "${person.name ?? "Unnamed Person"}" and all detected faces permanently?`
            : "Delete this face appearance and its Qdrant vector embedding?"
        }
        confirmLabel="Delete"
        onConfirm={() => void executeConfirmAction()}
        onCancel={() => setConfirmAction(null)}
      />
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 14 }}>
        <Link to="/persons" style={{ color: "var(--accent)", fontSize: "0.9rem" }}>
          ← Back to Person Data
        </Link>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            className="btn btn-secondary"
            style={{ padding: "5px 10px", fontSize: "0.78rem" }}
            onClick={copyId}
          >
            Copy ID
          </button>
          <button
            className="btn btn-secondary"
            style={{ padding: "5px 10px", fontSize: "0.78rem", color: "#fca5a5" }}
            onClick={() => void handleDeletePerson()}
          >
            Delete Person
          </button>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div
        className="card"
        style={{ display: "flex", flexWrap: "wrap", gap: 20, alignItems: "flex-start" }}
      >
        {person.primary_face_path ? (
          <img
            src={storageUrl(person.primary_face_path)}
            alt={person.name ?? "Person"}
            style={{
              width: 155,
              height: 155,
              objectFit: "cover",
              borderRadius: 14,
              border: "1px solid var(--border-strong)",
            }}
          />
        ) : (
          <div className="person-placeholder" style={{ width: 155, height: 155, borderRadius: 14 }}>
            No photo
          </div>
        )}

        <form
          style={{ flex: 1, minWidth: 260, display: "grid", gap: 12 }}
          onSubmit={(e) => void handleSave(e)}
        >
          <h2 style={{ margin: 0 }}>{person.name ?? "Unnamed Person"}</h2>

          <div>
            <label className="field-label">Name</label>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Enter person's name"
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
              <label className="field-label">Occupation</label>
              <input
                className="input"
                value={occupation}
                onChange={(e) => setOccupation(e.target.value)}
                placeholder="Role / Company"
              />
            </div>
          </div>

          <div>
            <label className="field-label">Tags (comma separated)</label>
            <input
              className="input"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="e.g., friend, conference-2025"
            />
          </div>

          <div>
            <label className="field-label">Human Past Details / Bio / History</label>
            <textarea
              className="textarea"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Write details about this human's past, where you met, timeline, notes..."
            />
          </div>

          <div>
            <button type="submit" className="btn" disabled={saving}>
              {saving ? "Saving..." : "Save Past Details"}
            </button>
          </div>
        </form>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Linked Person Profiles ({links.length})</h3>
        <form
          onSubmit={(e) => void handleLinkPerson(e)}
          style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 16 }}
        >
          <input
            className="input"
            style={{ flex: 2, minWidth: 240 }}
            value={linkTargetId}
            onChange={(e) => setLinkTargetId(e.target.value)}
            placeholder="Paste another Person ID (UUID)..."
          />
          <select
            className="select"
            style={{ flex: 1, minWidth: 140 }}
            value={linkRelation}
            onChange={(e) => setLinkRelation(e.target.value)}
          >
            <option value="Related">Related</option>
            <option value="Family">Family</option>
            <option value="Friend">Friend</option>
            <option value="Colleague">Colleague</option>
            <option value="Same Person">Same Person / Alias</option>
          </select>
          <button type="submit" className="btn" disabled={linking || !linkTargetId.trim()}>
            {linking ? "Linking..." : "Link Profile"}
          </button>
        </form>

        {links.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: "0.86rem" }}>
            No linked profiles yet. Use "Copy ID" on another person profile and paste it here.
          </div>
        ) : (
          <>
            <RelationshipGraph centerName={person.name ?? "Subject"} links={links} />
            <div className="grid">
            {links.map((l) => (
              <div key={l.linked_person_id} className="person-card">
                <Link to={`/persons/${l.linked_person_id}`}>
                  {l.primary_face_path ? (
                    <img src={storageUrl(l.primary_face_path)} alt={l.name ?? "Linked"} />
                  ) : (
                    <div className="person-placeholder">No photo</div>
                  )}
                </Link>
                <div className="person-meta">
                  <Link to={`/persons/${l.linked_person_id}`} className="person-name" style={{ display: "block" }}>
                    {l.name ?? "Unnamed Person"}
                  </Link>
                  <div className="person-sub">
                    {l.relation} · {l.face_count} appearances
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: "3px 9px", fontSize: "0.74rem", color: "#fca5a5" }}
                      onClick={() => void handleUnlink(l.linked_person_id)}
                    >
                      Unlink
                    </button>
                  </div>
                </div>
              </div>
            ))}
            </div>
          </>
        )}
      </div>

      <div className="card">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 10,
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 14,
          }}
        >
          <h3 style={{ margin: 0 }}>Detected Face Appearances ({faces.length})</h3>
          <select
            className="select"
            style={{ width: 195, padding: "6px 10px" }}
            value={faceSort}
            onChange={(e) => setFaceSort(e.target.value as "sharpest" | "newest" | "timestamp")}
          >
            <option value="sharpest">Sort: Sharpest First</option>
            <option value="newest">Sort: Newest</option>
            <option value="timestamp">Sort: Video Timestamp</option>
          </select>
        </div>
        {sortedFaces.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: "0.88rem" }}>
            No face crops recorded yet.
          </div>
        ) : (
          <div className="face-grid">
            {sortedFaces.map((f, idx) => {
              const q = f.quality_score ?? 0;
              const isSharp = q >= 0.45;
              const isPrimary = person.primary_face_path === f.crop_path;

              return (
                <div
                  key={f.id}
                  className="face-tile"
                  style={
                    isPrimary
                      ? { borderColor: "var(--ok)", boxShadow: "0 0 12px rgba(34, 197, 94, 0.25)" }
                      : undefined
                  }
                >
                  <div style={{ position: "relative" }}>
                    <img
                      src={storageUrl(f.crop_path)}
                      alt="Detected face"
                      style={{ cursor: "pointer" }}
                      onClick={() => setViewingIdx(idx)}
                      title="Click to view original image / video"
                    />
                    <span
                      className={`badge ${isSharp ? "completed" : "pending"}`}
                      style={{
                        position: "absolute",
                        top: 6,
                        left: 6,
                        padding: "2px 6px",
                        fontSize: "0.66rem",
                        background: "rgba(11, 15, 23, 0.86)",
                      }}
                    >
                      {isSharp ? "Sharp" : "Blurry"} · {q.toFixed(2)}
                    </span>
                    {f.frame_timestamp_ms !== null && (
                      <span
                        className="badge processing"
                        style={{
                          position: "absolute",
                          bottom: 6,
                          right: 6,
                          padding: "2px 6px",
                          fontSize: "0.64rem",
                          background: "rgba(11, 15, 23, 0.88)",
                        }}
                      >
                        ▶ {formatVideoTimestamp(f.frame_timestamp_ms)}
                      </span>
                    )}
                  </div>
                  <div style={{ display: "grid", gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ cursor: "pointer" }} onClick={() => setViewingIdx(idx)}>
                        {(f.det_confidence * 100).toFixed(0)}%
                        {f.frame_timestamp_ms !== null
                          ? ` · ${(f.frame_timestamp_ms / 1000).toFixed(1)}s`
                          : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteFace(f.id)}
                        style={{
                          background: "transparent",
                          border: "none",
                          color: "#fca5a5",
                          cursor: "pointer",
                          fontSize: "0.75rem",
                          fontWeight: 700,
                        }}
                        title="Delete this face"
                      >
                        ✕
                      </button>
                    </div>
                    {isPrimary ? (
                      <span
                        className="badge completed"
                        style={{ justifyContent: "center", fontSize: "0.68rem", padding: "2px 6px" }}
                      >
                        Primary Avatar
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: "3px 6px", fontSize: "0.68rem", justifyContent: "center" }}
                        onClick={() => void handleSetAvatar(f.id)}
                      >
                        Set as Primary
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {viewingIdx !== null && sortedFaces[viewingIdx] && (
        <MediaViewerModal
          userId={userId}
          mediaId={sortedFaces[viewingIdx].media_id}
          mediaType={
            sortedFaces[viewingIdx].media_type ??
            (sortedFaces[viewingIdx].frame_timestamp_ms !== null ? "video" : "image")
          }
          filename={sortedFaces[viewingIdx].original_filename}
          bbox={[
            sortedFaces[viewingIdx].bbox_x1,
            sortedFaces[viewingIdx].bbox_y1,
            sortedFaces[viewingIdx].bbox_x2,
            sortedFaces[viewingIdx].bbox_y2,
          ]}
          frameTimestampMs={sortedFaces[viewingIdx].frame_timestamp_ms}
          framePath={sortedFaces[viewingIdx].frame_path}
          hasPrev={viewingIdx > 0}
          hasNext={viewingIdx < sortedFaces.length - 1}
          onPrev={() => setViewingIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
          onNext={() =>
            setViewingIdx((i) => (i !== null && i < sortedFaces.length - 1 ? i + 1 : i))
          }
          onClose={() => setViewingIdx(null)}
        />
      )}
    </div>
  );
}
