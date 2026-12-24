import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  CoAppearancePair,
  FaceRecord,
  LinkedPersonRecord,
  PersonFileRecord,
  PersonInvestigationBadge,
  PersonRecord,
  PersonTimelineEvent,
  SocialLink,
  WebSearchResponse,
  applyWebSearchToPerson,
  deleteFace,
  deletePerson,
  deletePersonFile,
  getCustomFieldSchema,
  getPersonCoAppearances,
  getPersonTimeline,
  verifyMediaHash,
  getPersonDetail,
  importWikipediaProfile,
  linkPersonById,
  listPinnedPersons,
  parseSocialLinks,
  setPersonPinned,
  setPersonWatchlist,
  setPrimaryAvatar,
  storageUrl,
  unlinkPerson,
  updatePersonDetails,
  uploadPersonFacePhotos,
  uploadPersonFile,
  webSearchForPerson,
} from "../api";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { MediaViewerModal, formatVideoTimestamp } from "../components/MediaViewerModal";
import { RelationshipGraph } from "../components/RelationshipGraph";
import { useUi } from "../components/ToastContext";
import { downloadPersonDossierPdf } from "../utils/pdfDossier";
import { MAX_PINNED_PROFILES } from "../utils/pinnedProfiles";

const SOCIAL_PLATFORMS = [
  "Wikipedia",
  "IMDb",
  "Instagram",
  "X / Twitter",
  "LinkedIn",
  "Facebook",
  "YouTube",
  "GitHub",
  "Telegram",
  "Website",
  "Other",
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isWikipediaUrl(url: string): boolean {
  return url.toLowerCase().includes(".wikipedia.org/");
}

export function PersonDetailPage({ userId }: { userId: string }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { notify, setGlobalLoading } = useUi();

  const [person, setPerson] = useState<PersonRecord | null>(null);
  const [faces, setFaces] = useState<FaceRecord[]>([]);
  const [faceSort, setFaceSort] = useState<"sharpest" | "newest" | "timestamp">("sharpest");
  const [links, setLinks] = useState<LinkedPersonRecord[]>([]);
  const [files, setFiles] = useState<PersonFileRecord[]>([]);
  const [investigations, setInvestigations] = useState<PersonInvestigationBadge[]>([]);
  const [viewingIdx, setViewingIdx] = useState<number | null>(null);

  const [linkTargetId, setLinkTargetId] = useState("");
  const [linkRelation, setLinkRelation] = useState("Related");
  const [linking, setLinking] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editTab, setEditTab] = useState<"details" | "socials" | "files" | "photos">("details");
  const [newFaceFiles, setNewFaceFiles] = useState<File[]>([]);
  const [uploadingFaces, setUploadingFaces] = useState(false);

  const [wikiLoading, setWikiLoading] = useState(false);

  // Web Search (Wikipedia / Commons / Google) Selective Import State
  const [webSearchOpen, setWebSearchOpen] = useState(false);
  const [webQuery, setWebQuery] = useState("");
  const [webSearching, setWebSearching] = useState(false);
  const [webResults, setWebResults] = useState<WebSearchResponse | null>(null);
  const [selName, setSelName] = useState(false);
  const [selOccupation, setSelOccupation] = useState(true);
  const [selLocation, setSelLocation] = useState(true);
  const [selAbout, setSelAbout] = useState(true);
  const [selBio, setSelBio] = useState(true);
  const [selLinks, setSelLinks] = useState(true);
  const [selImages, setSelImages] = useState<Record<string, boolean>>({});
  const [customImgInput, setCustomImgInput] = useState("");
  const [extraImages, setExtraImages] = useState<Array<{ url: string; source: string; title: string }>>([]);
  const [applyingWeb, setApplyingWeb] = useState(false);

  // Co-Appearances State
  const [coPairs, setCoPairs] = useState<CoAppearancePair[] | null>(null);
  const [scanningCo, setScanningCo] = useState(false);

  // Pin to Dashboard State (max 6, synced in PostgreSQL across desktop & phone)
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [visibleFaceCount, setVisibleFaceCount] = useState(24);
  const [timelineEvents, setTimelineEvents] = useState<PersonTimelineEvent[]>([]);
  const [timelineFilter, setTimelineFilter] = useState<"all" | "investigation" | "media" | "cctv">("all");
  useEffect(() => {
    setVisibleFaceCount(24);
    listPinnedPersons(userId)
      .then((res) => setPinnedIds(res.persons.map((p) => p.id)))
      .catch(() => {});
    if (id) {
      getPersonTimeline(userId, id)
        .then(setTimelineEvents)
        .catch(() => setTimelineEvents([]));
    }
  }, [userId, id]);

  const [confirmAction, setConfirmAction] = useState<
    | { kind: "person" }
    | { kind: "face"; faceId: string }
    | { kind: "file"; file: PersonFileRecord }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  // Edit Sub-UI state
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [occupation, setOccupation] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [about, setAbout] = useState("");
  const [bio, setBio] = useState("");
  const [customFieldSchema, setCustomFieldSchema] = useState<string[]>([]);
  const [customFields, setCustomFields] = useState<Record<string, string>>({});

  const [socialLinks, setSocialLinks] = useState<SocialLink[]>([]);
  const [socialPlatform, setSocialPlatform] = useState("Wikipedia");
  const [socialHandle, setSocialHandle] = useState("");
  const [socialUrl, setSocialUrl] = useState("");
  const [savingSocial, setSavingSocial] = useState(false);

  const [attachFile, setAttachFile] = useState<File | null>(null);
  const [attachDesc, setAttachDesc] = useState("");
  const [uploadingFile, setUploadingFile] = useState(false);

  const activeProfileRef = useRef<string | undefined>(id);
  activeProfileRef.current = id;

  const loadDetail = useCallback(async () => {
    if (!id) return;
    const requestedId = id;
    setLoading(true);
    setGlobalLoading(true);
    setError(null);
    try {
      const res = await getPersonDetail(userId, requestedId);
      if (activeProfileRef.current !== requestedId) return;
      setPerson(res.person);
      setFaces(res.faces);
      setLinks(res.links ?? []);
      setFiles(res.files ?? []);
      setInvestigations(res.investigations ?? []);
      setName(res.person.name ?? "");
      setLocation(res.person.location ?? "");
      setOccupation(res.person.occupation ?? "");
      setTagsText((res.person.tags ?? []).join(", "));
      setAbout(res.person.about ?? "");
      setBio(res.person.bio ?? "");
      const parsedLinks = parseSocialLinks(res.person.social_links);
      setSocialLinks(parsedLinks);
      const cfRaw = res.person.custom_fields && typeof res.person.custom_fields === "object"
        ? res.person.custom_fields
        : {};
      const cfNormalized: Record<string, string> = {};
      for (const [k, v] of Object.entries(cfRaw)) {
        cfNormalized[k] = v == null ? "" : String(v);
      }
      setCustomFields(cfNormalized);
      void getCustomFieldSchema(userId)
        .then((schema) => setCustomFieldSchema(schema))
        .catch(() => {});
    } catch (e) {
      if (activeProfileRef.current === requestedId) {
        setError((e as Error).message);
      }
    } finally {
      if (activeProfileRef.current === requestedId) {
        setLoading(false);
        setGlobalLoading(false);
      }
    }
  }, [id, userId, setGlobalLoading]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const completenessPct = useMemo(() => {
    if (!person) return 0;
    const checks = [
      Boolean(person.name?.trim()),
      Boolean(person.primary_face_path),
      Boolean(person.location?.trim()),
      Boolean(person.occupation?.trim()),
      person.tags.length > 0,
      Boolean(person.about?.trim()),
      Boolean(person.bio?.trim()),
      socialLinks.length > 0,
      files.length > 0,
    ];
    return Math.round((checks.filter(Boolean).length / checks.length) * 100);
  }, [person, socialLinks.length, files.length]);

  const structuredSections = useMemo(() => {
    const raw = person?.bio ?? "";
    const facts: Array<{ key: string; value: string }> = [];
    const proseLines: string[] = [];
    let mode: "none" | "facts" | "prose" = "prose";

    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (t === "=== STRUCTURED PROFILE FACTS ===") {
        mode = "facts";
        continue;
      }
      if (t === "=== ARTICLE SUMMARY & BIOGRAPHY ===") {
        mode = "prose";
        continue;
      }
      if (mode === "facts" && t.includes(":")) {
        const idx = t.indexOf(":");
        const k = t.slice(0, idx).trim();
        const v = t.slice(idx + 1).trim();
        if (k && v) facts.push({ key: k, value: v });
      } else if (t) {
        proseLines.push(t);
      }
    }
    return { facts, prose: proseLines.join("\n") };
  }, [person?.bio]);

  const bioBlocks = useMemo(() => {
    const blocks: Array<{
      heading: string;
      paragraphs: string[];
      bullets: string[];
    }> = [];
    let current: { heading: string; paragraphs: string[]; bullets: string[] } = {
      heading: "Overview",
      paragraphs: [],
      bullets: [],
    };

    for (const line of structuredSections.prose.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith("## ")) {
        if (current.paragraphs.length > 0 || current.bullets.length > 0) {
          blocks.push(current);
        }
        current = {
          heading: t.slice(3).trim(),
          paragraphs: [],
          bullets: [],
        };
      } else if (t.startsWith("• ")) {
        current.bullets.push(t.slice(2).trim());
      } else {
        current.paragraphs.push(t);
      }
    }

    if (current.paragraphs.length > 0 || current.bullets.length > 0) {
      blocks.push(current);
    }
    return blocks;
  }, [structuredSections.prose]);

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

      await updatePersonDetails(userId, id, {
        name: name.trim(),
        location: location.trim(),
        occupation: occupation.trim(),
        about: about.trim(),
        bio: bio.trim(),
        tags,
        custom_fields: customFields,
      });
      await loadDetail();
      setEditOpen(false);
      notify("Profile details & extracted URLs saved", "ok");
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setSaving(false);
    }
  }

  async function handleAddSocialLink(e: FormEvent) {
    e.preventDefault();
    if (!id) return;
    const rawUrl = socialUrl.trim();
    if (!rawUrl) return;
    const normalizedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;

    const nextLinks: SocialLink[] = [
      ...socialLinks,
      {
        platform: socialPlatform,
        url: normalizedUrl,
        handle: socialHandle.trim() || undefined,
      },
    ];

    setSavingSocial(true);
    try {
      await updatePersonDetails(userId, id, { social_links: nextLinks });
      setSocialHandle("");
      setSocialUrl("");
      await loadDetail();
      notify("Social/Web link added", "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setSavingSocial(false);
    }
  }

  async function handleRemoveSocialLink(idx: number) {
    if (!id) return;
    const nextLinks = socialLinks.filter((_, i) => i !== idx);
    setSavingSocial(true);
    try {
      await updatePersonDetails(userId, id, { social_links: nextLinks });
      await loadDetail();
      notify("Link removed", "info");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setSavingSocial(false);
    }
  }

  async function handleUploadRelatedFile(e: FormEvent) {
    e.preventDefault();
    if (!id || !attachFile) return;
    setUploadingFile(true);
    try {
      const created = await uploadPersonFile(userId, id, attachFile, attachDesc);
      setFiles((prev) => [created, ...prev]);
      setAttachFile(null);
      setAttachDesc("");
      notify(`Attached "${created.original_filename}"`, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setUploadingFile(false);
    }
  }

  async function handleUploadFacePhotos(e: FormEvent) {
    e.preventDefault();
    if (!id || newFaceFiles.length === 0) return;
    setUploadingFaces(true);
    try {
      const res = await uploadPersonFacePhotos(userId, id, newFaceFiles);
      setNewFaceFiles([]);
      await loadDetail();
      notify(`Scanned & saved ${res.faces_added} face(s) to Appearances`, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setUploadingFaces(false);
    }
  }

  async function handleImportWikipedia(targetUrl: string) {
    if (!id || !targetUrl.trim()) return;
    setWikiLoading(true);
    try {
      const res = await importWikipediaProfile(userId, id, targetUrl.trim(), true);
      await loadDetail();
      notify(
        `Synced "${res.report.title}" (${res.report.infobox_fields_count} facts, ${res.report.faces_added} face(s))`,
        "ok"
      );
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setWikiLoading(false);
    }
  }

  function copyId() {
    if (!person) return;
    void navigator.clipboard.writeText(person.id);
    notify("Copied Person ID to clipboard", "info");
  }

  function exportDossierJson() {
    if (!person) return;
    const payload = {
      person: { ...person, social_links: socialLinks },
      structured_facts: structuredSections.facts,
      related_files: files,
      linked_persons: links,
      faces_count: faces.length,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `dossier-${(person.name || person.id).replace(/\s+/g, "_")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleDownloadPdf() {
    if (!person) return;
    setExportingPdf(true);
    try {
      await downloadPersonDossierPdf({
        person,
        socialLinks,
        facts: structuredSections.facts,
        prose: structuredSections.prose,
        files,
        links,
        faces,
      });
      notify("PDF dossier downloaded", "ok");
    } catch (err) {
      notify(`PDF export error: ${(err as Error).message}`, "err");
    } finally {
      setExportingPdf(false);
    }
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
      return;
    }

    if (confirmAction.kind === "file" && id) {
      const target = confirmAction.file;
      setConfirmAction(null);
      try {
        await deletePersonFile(userId, id, target.id);
        setFiles((prev) => prev.filter((f) => f.id !== target.id));
        notify(`Deleted "${target.original_filename}"`, "info");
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
      notify("Person linked successfully", "ok");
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
      <div className="archive-scope">
        <div className="card">
          <div className="skeleton" style={{ height: 220 }} />
        </div>
      </div>
    );
  }

  if (!person) {
    return (
      <div className="archive-scope">
        <div className="card">
          <div className="error-banner">{error || "Person not found"}</div>
          <Link to="/persons" style={{ color: "var(--link)" }}>
            ← Back to Person Profiles
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="archive-scope">
      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.kind === "person"
            ? "Delete Person Dossier?"
            : confirmAction?.kind === "file"
            ? "Delete Related File?"
            : "Delete Face Appearance?"
        }
        message={
          confirmAction?.kind === "person"
            ? `Delete "${person.name ?? "Unnamed Person"}" and all detected faces, files, and embeddings permanently?`
            : confirmAction?.kind === "file"
            ? `Remove "${confirmAction.file.original_filename}" from this profile permanently?`
            : "Delete this face appearance and its Qdrant vector embedding?"
        }
        confirmLabel="Delete"
        onConfirm={() => void executeConfirmAction()}
        onCancel={() => setConfirmAction(null)}
      />

      {/* EDIT SUB-UI MODAL */}
      {editOpen && (
        <div
          className="cmd-backdrop"
          style={{ paddingTop: "4vh", zIndex: 350 }}
          onClick={() => setEditOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Edit Person Profile"
        >
          <div
            className="card panel-accent"
            style={{
              width: "min(760px, 94vw)",
              maxHeight: "90vh",
              overflowY: "auto",
              margin: 0,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                paddingBottom: 12,
                marginBottom: 14,
                borderBottom: "1px solid var(--border)",
              }}
            >
              <div>
                <div className="field-label" style={{ margin: 0, color: "var(--accent)" }}>
                  Edit Dossier Sub-UI
                </div>
                <h3 style={{ margin: "2px 0 0" }}>{person.name ?? "Unnamed Subject"}</h3>
              </div>
              <button type="button" className="btn btn-secondary" onClick={() => setEditOpen(false)}>
                Close
              </button>
            </div>

            <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap" }}>
              <button
                type="button"
                className={`btn ${editTab === "details" ? "" : "btn-secondary"}`}
                onClick={() => setEditTab("details")}
              >
                1. Identity, About &amp; Bio
              </button>
              <button
                type="button"
                className={`btn ${editTab === "socials" ? "" : "btn-secondary"}`}
                onClick={() => setEditTab("socials")}
              >
                2. Social &amp; Web Links ({socialLinks.length})
              </button>
              <button
                type="button"
                className={`btn ${editTab === "files" ? "" : "btn-secondary"}`}
                onClick={() => setEditTab("files")}
              >
                3. Related Files ({files.length})
              </button>
              <button
                type="button"
                className={`btn ${editTab === "photos" ? "" : "btn-secondary"}`}
                onClick={() => setEditTab("photos")}
              >
                4. Add Face Photos
              </button>
            </div>

            {editTab === "details" && (
              <form onSubmit={(e) => void handleSave(e)} style={{ display: "grid", gap: 12 }}>
                <div>
                  <label className="field-label">Full Name</label>
                  <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div>
                    <label className="field-label">Location</label>
                    <input className="input" value={location} onChange={(e) => setLocation(e.target.value)} />
                  </div>
                  <div>
                    <label className="field-label">Occupation / Role</label>
                    <input className="input" value={occupation} onChange={(e) => setOccupation(e.target.value)} />
                  </div>
                </div>
                <div>
                  <label className="field-label">Tags (comma-separated)</label>
                  <input className="input" value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">About User (URLs auto-added to Links)</label>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 84 }}
                    value={about}
                    onChange={(e) => setAbout(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label">Biography / Structured Facts / Notes</label>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 120 }}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                  />
                </div>
                {(() => {
                  const allKeys = Array.from(
                    new Set([...customFieldSchema, ...Object.keys(customFields)])
                  );
                  if (allKeys.length === 0) return null;
                  return (
                    <div
                      style={{
                        border: "1px solid var(--border)",
                        borderRadius: 6,
                        padding: 12,
                        background: "var(--bg-elevated)",
                        display: "grid",
                        gap: 8,
                      }}
                    >
                      <div className="mono" style={{ fontSize: "0.72rem", color: "var(--accent)" }}>
                        EDIT CUSTOM FIELDS (ADMIN SCHEMA)
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
                        {allKeys.map((key) => (
                          <div key={key}>
                            <label className="field-label">{key}</label>
                            <input
                              className="input"
                              value={customFields[key] ?? ""}
                              onChange={(e) =>
                                setCustomFields((prev) => ({ ...prev, [key]: e.target.value }))
                              }
                              placeholder={`Enter ${key}...`}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
                <div style={{ display: "flex", gap: 10 }}>
                  <button type="submit" className="btn" disabled={saving}>
                    {saving ? "Saving..." : "Save Profile Details"}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setEditOpen(false)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {editTab === "socials" && (
              <div>
                <form onSubmit={(e) => void handleAddSocialLink(e)} style={{ display: "grid", gap: 8, marginBottom: 14 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(100px, 150px) 1fr", gap: 8 }}>
                    <select className="select" value={socialPlatform} onChange={(e) => setSocialPlatform(e.target.value)}>
                      {SOCIAL_PLATFORMS.map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                    <input
                      className="input"
                      value={socialHandle}
                      onChange={(e) => setSocialHandle(e.target.value)}
                      placeholder="@handle or label (optional)"
                    />
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      value={socialUrl}
                      onChange={(e) => setSocialUrl(e.target.value)}
                      placeholder="https://en.wikipedia.org/wiki/... or social URL"
                    />
                    <button type="submit" className="btn" disabled={savingSocial || !socialUrl.trim()}>
                      {savingSocial ? "Adding..." : "Add Link"}
                    </button>
                  </div>
                </form>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {socialLinks.map((s, idx) => (
                    <div
                      key={`${s.url}-${idx}`}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        padding: "8px 10px",
                        borderRadius: 4,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <span className="badge" style={{ marginRight: 6 }}>{s.platform}</span>
                        <span className="mono" style={{ fontSize: "0.74rem", color: "var(--muted)" }}>{s.url}</span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-danger"
                        style={{ padding: "4px 9px", fontSize: "0.74rem" }}
                        onClick={() => void handleRemoveSocialLink(idx)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {editTab === "files" && (
              <div>
                <form onSubmit={(e) => void handleUploadRelatedFile(e)} style={{ display: "grid", gap: 8, marginBottom: 14 }}>
                  <input className="input" type="file" onChange={(e) => setAttachFile(e.target.files?.[0] ?? null)} />
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      value={attachDesc}
                      onChange={(e) => setAttachDesc(e.target.value)}
                      placeholder="File description (optional)"
                    />
                    <button type="submit" className="btn" disabled={uploadingFile || !attachFile}>
                      {uploadingFile ? "Uploading..." : "Attach File"}
                    </button>
                  </div>
                </form>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {files.map((f) => (
                    <div
                      key={f.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        padding: "8px 10px",
                        borderRadius: 4,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      <span style={{ fontSize: "0.84rem" }}>{f.original_filename}</span>
                      <button
                        type="button"
                        className="btn btn-danger"
                        style={{ padding: "4px 9px", fontSize: "0.74rem" }}
                        onClick={() => setConfirmAction({ kind: "file", file: f })}
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {editTab === "photos" && (
              <form onSubmit={(e) => void handleUploadFacePhotos(e)} style={{ display: "grid", gap: 12 }}>
                <div style={{ fontSize: "0.84rem", color: "var(--muted)" }}>
                  Select one or more photos of <strong>{person.name ?? "this person"}</strong>. The system
                  will scan each photo with SCRFD + AdaFace and save detected faces directly into{" "}
                  <strong>Photos &amp; Face Appearances</strong>.
                </div>
                <input
                  className="input"
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => setNewFaceFiles(Array.from(e.target.files ?? []))}
                />
                {newFaceFiles.length > 0 && (
                  <div className="mono" style={{ fontSize: "0.75rem", color: "var(--accent)" }}>
                    Selected {newFaceFiles.length} photo(s):{" "}
                    {newFaceFiles.map((f) => f.name).join(", ")}
                  </div>
                )}
                <div style={{ display: "flex", gap: 10 }}>
                  <button
                    type="submit"
                    className="btn"
                    disabled={uploadingFaces || newFaceFiles.length === 0}
                  >
                    {uploadingFaces
                      ? "Scanning & Saving Faces..."
                      : `Scan & Save ${newFaceFiles.length || ""} Photo(s) to Appearances`}
                  </button>
                  {newFaceFiles.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setNewFaceFiles([])}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* TOP BAR */}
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
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: "5px 11px", fontSize: "0.84rem" }}
            onClick={() => {
              if (window.history.length > 1) navigate(-1);
              else navigate("/persons");
            }}
          >
            ← Back
          </button>
          <Link to="/persons" style={{ color: "var(--muted)", fontSize: "0.82rem", textDecoration: "none" }}>
            All Person Profiles
          </Link>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setWebQuery(person.name ?? "");
              setWebSearchOpen(true);
            }}
          >
            Web Search (Wiki / Google)
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={
              pinnedIds.includes(person.id)
                ? { borderColor: "#00C8FF", color: "#00C8FF", background: "rgba(0, 200, 255, 0.12)" }
                : undefined
            }
            onClick={() => {
              void (async () => {
                const currentlyPinned = pinnedIds.includes(person.id);
                try {
                  const res = await setPersonPinned(userId, person.id, !currentlyPinned);
                  setPinnedIds(res.pinned_ids);
                  notify(
                    res.pinned
                      ? `Pinned to Dashboard (${res.count}/${res.max})`
                      : `Unpinned from Dashboard (${res.count}/${res.max})`,
                    res.pinned ? "ok" : "info"
                  );
                } catch (err) {
                  notify((err as Error).message, "err");
                }
              })();
            }}
          >
            {pinnedIds.includes(person.id)
              ? `Pinned (${pinnedIds.length}/${MAX_PINNED_PROFILES})`
              : `Pin to Dashboard (${pinnedIds.length}/${MAX_PINNED_PROFILES})`}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={
              person.is_watchlist
                ? { borderColor: "#FF5263", color: "#FF5263", background: "rgba(255, 82, 99, 0.12)" }
                : undefined
            }
            onClick={() => {
              void (async () => {
                try {
                  const next = !person.is_watchlist;
                  const reason = next
                    ? window.prompt("Watchlist reason / priority note (optional):", person.watchlist_reason ?? "") ?? undefined
                    : undefined;
                  const updated = await setPersonWatchlist(userId, person.id, next, reason);
                  setPerson(updated);
                  notify(next ? "Added to Priority Watchlist" : "Removed from Watchlist", "ok");
                } catch (err) {
                  notify((err as Error).message, "err");
                }
              })();
            }}
          >
            {person.is_watchlist ? "Watchlist Active" : "Flag Watchlist"}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setEditTab("details");
              setEditOpen(true);
            }}
          >
            Edit Profile &amp; Links
          </button>
          <button type="button" className="btn btn-secondary" onClick={copyId}>
            Copy ID
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={exportingPdf}
            onClick={() => void handleDownloadPdf()}
          >
            {exportingPdf ? "Building PDF..." : "Download PDF"}
          </button>
          <button type="button" className="btn btn-secondary" onClick={exportDossierJson}>
            Export JSON
          </button>
          <button type="button" className="btn btn-danger" onClick={() => setConfirmAction({ kind: "person" })}>
            Delete
          </button>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {/* CLEAN READ-FIRST STRUCTURED DOSSIER HEADER */}
      <div className="card panel-accent" style={{ display: "flex", flexWrap: "wrap", gap: 22, alignItems: "flex-start" }}>
        <div style={{ width: 164, flexShrink: 0 }}>
          {person.primary_face_path ? (
            <img
              src={storageUrl(person.primary_face_path)}
              alt={person.name ?? "Person"}
              style={{
                width: 164,
                height: 164,
                objectFit: "cover",
                borderRadius: 4,
                border: "1px solid var(--border-strong)",
                display: "block",
              }}
            />
          ) : (
            <div className="person-placeholder" style={{ width: 164, height: 164, borderRadius: 4 }}>
              No photo
            </div>
          )}

          <div style={{ marginTop: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.68rem", marginBottom: 4 }}>
              <span className="mono" style={{ color: "var(--muted)" }}>COMPLETENESS</span>
              <span className="mono" style={{ color: "var(--accent)", fontWeight: 700 }}>{completenessPct}%</span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${completenessPct}%` }} />
            </div>
          </div>
        </div>

        <div style={{ flex: 1, minWidth: 280 }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "1.45rem" }}>{person.name ?? "Unnamed Subject"}</h2>
              <div style={{ fontSize: "0.9rem", color: "var(--accent)", marginTop: 4 }}>
                {person.occupation || "Occupation not specified"}
              </div>
              <div style={{ fontSize: "0.84rem", color: "var(--muted)", marginTop: 2 }}>
                {person.location || "Location not specified"}
              </div>
            </div>
            <div className="mono" style={{ fontSize: "0.7rem", color: "var(--muted)", textAlign: "right" }}>
              <div>ID: {person.id}</div>
              <div>UPDATED: {new Date(person.updated_at).toLocaleString()}</div>
            </div>
          </div>

          <div className="mono" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8, fontSize: "0.7rem" }}>
            {[
              { label: "Face", ok: faces.length > 0 },
              { label: "Name", ok: Boolean(person.name?.trim()) },
              { label: "Location", ok: Boolean(person.location?.trim()) },
              { label: "Occupation", ok: Boolean(person.occupation?.trim()) },
              { label: "Bio", ok: Boolean(person.bio?.trim()) },
            ].map((item) => (
              <span
                key={item.label}
                style={{
                  padding: "2px 7px",
                  borderRadius: 4,
                  border: `1px solid ${item.ok ? "rgba(52, 211, 153, 0.35)" : "var(--border)"}`,
                  color: item.ok ? "#34D399" : "var(--muted)",
                  background: item.ok ? "rgba(52, 211, 153, 0.08)" : "transparent",
                }}
              >
                {item.label} {item.ok ? "✓" : "✗"}
              </span>
            ))}
          </div>

          {person.is_watchlist && (
            <div
              style={{
                marginTop: 10,
                padding: "8px 12px",
                borderRadius: 4,
                border: "1px solid rgba(255, 82, 99, 0.55)",
                background: "rgba(255, 82, 99, 0.12)",
                color: "#FF5263",
                fontSize: "0.82rem",
                fontFamily: "'JetBrains Mono', monospace",
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <strong>PRIORITY WATCHLIST</strong>
              {person.watchlist_reason && <span style={{ color: "var(--text)" }}>— {person.watchlist_reason}</span>}
            </div>
          )}

          {person.tags.length > 0 && (
            <div className="tag-row" style={{ marginTop: 10 }}>
              {person.tags.map((t) => (
                <span key={t} className="tag">{t}</span>
              ))}
            </div>
          )}

          <div
            className="mono"
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 14,
              marginTop: 14,
              paddingTop: 12,
              borderTop: "1px solid var(--border)",
              fontSize: "0.75rem",
              color: "var(--muted)",
            }}
          >
            <span>APPEARANCES: <strong style={{ color: "var(--text)" }}>{person.face_count}</strong></span>
            <span>LINKS: <strong style={{ color: "var(--text)" }}>{socialLinks.length}</strong></span>
            <span>FILES: <strong style={{ color: "var(--text)" }}>{files.length}</strong></span>
            <span>RELATIONS: <strong style={{ color: "var(--text)" }}>{links.length}</strong></span>
          </div>
        </div>
      </div>

      {wikiLoading && (
        <div className="ok-banner" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="badge processing">SYNCING</span>
          <span>Syncing structured Wikipedia details &amp; photos...</span>
        </div>
      )}

      {/* LINKED INVESTIGATIONS MARK / NOTE */}
      {investigations.length > 0 && (
        <div className="card" style={{ borderColor: "rgba(244, 185, 66, 0.45)", background: "rgba(244, 185, 66, 0.05)" }}>
          <div className="field-label" style={{ color: "var(--warn)" }}>
            Active Investigation Case Marks ({investigations.length})
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {investigations.map((inv) => (
              <div
                key={inv.investigation_id}
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 12px",
                  borderRadius: 4,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border)",
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="badge processing">{inv.case_number}</span>
                    <strong>{inv.title}</strong>
                    <span className="badge">{inv.status.toUpperCase()}</span>
                    {inv.similarity !== null && (
                      <span className="mono" style={{ fontSize: "0.73rem", color: "var(--ok)" }}>
                        Match {(inv.similarity * 100).toFixed(1)}%
                      </span>
                    )}
                  </div>
                  {inv.note && (
                    <div style={{ fontSize: "0.8rem", color: "var(--muted)", marginTop: 3 }}>
                      Note: {inv.note}
                    </div>
                  )}
                </div>
                <Link to={`/investigations/${inv.investigation_id}`} className="btn">
                  Open Investigation →
                </Link>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ABOUT & STRUCTURED DETAILS */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
          gap: 16,
          marginBottom: 16,
        }}
      >
        <div className="card" style={{ marginBottom: 0 }}>
          <div className="field-label">Summary</div>
          <h3 style={{ margin: "0 0 10px" }}>About</h3>
          {person.about ? (
            <div style={{ fontSize: "0.88rem", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
              {person.about}
            </div>
          ) : (
            <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>
              No summary added yet. Click <strong>Edit Profile &amp; Links</strong> or import from Wikipedia.
            </div>
          )}
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <div className="field-label">Extracted Attributes</div>
          <h3 style={{ margin: "0 0 10px" }}>Structured Profile Facts ({structuredSections.facts.length})</h3>
          {structuredSections.facts.length === 0 ? (
            <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>
              No structured key-value facts yet.
            </div>
          ) : (
            <div style={{ display: "grid", gap: 6, maxHeight: 260, overflowY: "auto" }}>
              {structuredSections.facts.map((f, i) => (
                <div
                  key={i}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(95px, 130px) 1fr",
                    gap: 10,
                    padding: "6px 8px",
                    borderRadius: 3,
                    background: "var(--bg-elevated)",
                    fontSize: "0.8rem",
                  }}
                >
                  <span className="mono" style={{ color: "var(--muted)", fontWeight: 600 }}>{f.key}</span>
                  <span>{f.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {bioBlocks.length > 0 && (
        <div className="card">
          <div className="field-label">Detailed Record</div>
          <h3 style={{ margin: "0 0 14px" }}>Biography &amp; Past History</h3>
          <div style={{ display: "grid", gap: 12, maxHeight: 460, overflowY: "auto", paddingRight: 4 }}>
            {bioBlocks.map((block, bIdx) => (
              <div
                key={bIdx}
                style={{
                  padding: "12px 14px",
                  borderRadius: 4,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border)",
                }}
              >
                <div
                  className="mono"
                  style={{
                    fontSize: "0.76rem",
                    fontWeight: 700,
                    color: "var(--accent)",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                    marginBottom: 8,
                  }}
                >
                  {block.heading}
                </div>
                {block.paragraphs.map((p, pIdx) => (
                  <p key={pIdx} style={{ margin: "0 0 8px", fontSize: "0.86rem", lineHeight: 1.6 }}>
                    {p}
                  </p>
                ))}
                {block.bullets.length > 0 && (
                  <ul style={{ margin: "4px 0 0", paddingLeft: 18, display: "grid", gap: 4 }}>
                    {block.bullets.map((b, i) => (
                      <li key={i} style={{ fontSize: "0.84rem", lineHeight: 1.5, color: "var(--text)" }}>
                        {b}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SOCIAL LINKS & RELATED FILES */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
          gap: 16,
          marginBottom: 16,
        }}
      >
        <div className="card" style={{ marginBottom: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>Social Media &amp; Web Links ({socialLinks.length})</h3>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: "4px 9px", fontSize: "0.74rem" }}
              onClick={() => {
                setEditTab("socials");
                setEditOpen(true);
              }}
            >
              + Manage
            </button>
          </div>
          {socialLinks.length === 0 ? (
            <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>No social or web links added.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {socialLinks.map((s, idx) => (
                <div
                  key={`${s.url}-${idx}`}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: 4,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span className="badge">{s.platform}</span>
                      {s.handle && <span className="mono" style={{ fontSize: "0.76rem" }}>{s.handle}</span>}
                    </div>
                    <div className="mono" style={{ fontSize: "0.71rem", color: "var(--muted)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {s.url}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    {isWikipediaUrl(s.url) && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: "4px 9px", fontSize: "0.73rem" }}
                        disabled={wikiLoading}
                        onClick={() => void handleImportWikipedia(s.url)}
                      >
                        Sync Wiki
                      </button>
                    )}
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secondary"
                      style={{ padding: "4px 9px", fontSize: "0.73rem" }}
                    >
                      Open ↗
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>Related Files ({files.length})</h3>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: "4px 9px", fontSize: "0.74rem" }}
              onClick={() => {
                setEditTab("files");
                setEditOpen(true);
              }}
            >
              + Attach
            </button>
          </div>
          {files.length === 0 ? (
            <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>No related files attached.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {files.map((f) => (
                <div
                  key={f.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: 4,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: "0.83rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {f.original_filename}
                    </div>
                    <div className="mono" style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
                      {formatBytes(f.file_size)} · {new Date(f.created_at).toLocaleDateString()}
                    </div>
                  </div>
                  <a
                    href={storageUrl(f.storage_path)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary"
                    style={{ padding: "4px 9px", fontSize: "0.73rem" }}
                  >
                    Open ↗
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* SQUARE BOX PHOTO GALLERY & CLEAN FULL VIEW */}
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
          <div>
            <div className="field-label" style={{ margin: 0 }}>Biometric Gallery</div>
            <h3 style={{ margin: "2px 0 0" }}>
              Photos &amp; Face Appearances ({faces.length})
            </h3>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              className="btn"
              style={{ padding: "6px 11px", fontSize: "0.78rem" }}
              onClick={() => {
                setEditTab("photos");
                setEditOpen(true);
              }}
            >
              + Add Photo
            </button>
            <select
              className="select"
              style={{ width: "auto", padding: "6px 10px", fontSize: "0.82rem" }}
              value={faceSort}
              onChange={(e) => setFaceSort(e.target.value as "sharpest" | "newest" | "timestamp")}
            >
              <option value="sharpest">Sort: Sharpest First</option>
              <option value="newest">Sort: Newest First</option>
              <option value="timestamp">Sort: Video Timecode</option>
            </select>
          </div>
        </div>

        {sortedFaces.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: "0.86rem" }}>
            No photos or face appearances recorded yet.
          </div>
        ) : (
          <>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
              gap: 12,
            }}
          >
            {sortedFaces.slice(0, visibleFaceCount).map((f, idx) => {
              const q = f.quality_score ?? 0;
              const isSharp = q >= 0.45;
              const isPrimary = person.primary_face_path === f.crop_path;

              return (
                <div
                  key={f.id}
                  style={{
                    background: "var(--bg-elevated)",
                    border: `1px solid ${isPrimary ? "var(--ok)" : "var(--border)"}`,
                    borderRadius: 4,
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  {/* 1:1 Square Photo Box */}
                  <div style={{ position: "relative", width: "100%", aspectRatio: "1 / 1", background: "#06090d" }}>
                    <img
                      src={storageUrl(f.crop_path)}
                      alt="Face appearance"
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        display: "block",
                        cursor: "pointer",
                      }}
                      onClick={() => setViewingIdx(idx)}
                      title="Click for full clean photo view"
                    />
                    <span
                      className={`badge ${isSharp ? "completed" : "pending"}`}
                      style={{
                        position: "absolute",
                        top: 6,
                        left: 6,
                        padding: "2px 6px",
                        fontSize: "0.62rem",
                        background: "rgba(8, 11, 15, 0.88)",
                      }}
                    >
                      {isSharp ? "SHARP" : "BLUR"} {(q * 100).toFixed(0)}%
                    </span>
                    {(f as { model_version?: string }).model_version && (
                      <span
                        className={`badge ${(f as { model_version?: string }).model_version === "adaface" ? "completed" : "failed"}`}
                        style={{
                          position: "absolute",
                          top: 6,
                          right: 6,
                          padding: "2px 6px",
                          fontSize: "0.58rem",
                          background: "rgba(8, 11, 15, 0.88)",
                          cursor: (f as { model_version?: string }).model_version !== "adaface" ? "pointer" : "default",
                        }}
                        title={
                          (f as { model_version?: string }).model_version !== "adaface"
                            ? `Embedded with ${(f as { model_version?: string }).model_version} — click to re-embed`
                            : `Embedded with ${(f as { model_version?: string }).model_version}`
                        }
                        onClick={async (e) => {
                          e.stopPropagation();
                          if ((f as { model_version?: string }).model_version === "adaface") return;
                          try {
                            const res = await fetch(`/api/v1/faces/${f.id}/reembed`, {
                              method: "POST",
                              headers: { "X-User-Id": userId || "user_1" },
                              credentials: "include",
                            });
                            if (!res.ok) throw new Error("Re-embed failed");
                            notify("Face re-embedded with active model.", "ok");
                            await loadDetail();
                          } catch (err) {
                            notify((err as Error).message, "err");
                          }
                        }}
                      >
                        {(f as { model_version?: string }).model_version}
                        {(f as { model_version?: string }).model_version !== "adaface" ? " ↻" : ""}
                      </span>
                    )}
                    {f.frame_timestamp_ms !== null && (
                      <span
                        className="badge processing"
                        style={{
                          position: "absolute",
                          bottom: 6,
                          right: 6,
                          padding: "2px 6px",
                          fontSize: "0.62rem",
                          background: "rgba(8, 11, 15, 0.88)",
                        }}
                      >
                        ▶ {formatVideoTimestamp(f.frame_timestamp_ms)}
                      </span>
                    )}
                  </div>

                  <div style={{ padding: 8, display: "grid", gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.72rem" }}>
                      <button
                        type="button"
                        onClick={() => setViewingIdx(idx)}
                        style={{
                          background: "transparent",
                          border: "none",
                          padding: 0,
                          color: "var(--accent)",
                          cursor: "pointer",
                          fontFamily: "var(--font-mono)",
                          fontSize: "0.7rem",
                        }}
                      >
                        View Full ↗
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void (async () => {
                            try {
                              const res = await verifyMediaHash(userId, f.media_id);
                              if (res.match) {
                                notify(
                                  `Integrity Verified (SHA-256: ${res.current_hash.slice(0, 12)}…)`,
                                  "ok"
                                );
                              } else {
                                notify(
                                  `TAMPER ALERT! Hash mismatch: expected ${res.original_hash.slice(0, 12)}…, got ${res.current_hash.slice(0, 12)}…`,
                                  "err"
                                );
                              }
                            } catch (err) {
                              notify((err as Error).message, "err");
                            }
                          })();
                        }}
                        style={{
                          background: "transparent",
                          border: "none",
                          padding: 0,
                          color: "#3FB950",
                          cursor: "pointer",
                          fontFamily: "var(--font-mono)",
                          fontSize: "0.68rem",
                        }}
                        title="Verify SHA-256 Integrity of source media"
                      >
                        Verify Integrity
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction({ kind: "face", faceId: f.id })}
                        style={{
                          background: "transparent",
                          border: "none",
                          color: "var(--err)",
                          cursor: "pointer",
                          fontSize: "0.74rem",
                          fontWeight: 700,
                        }}
                        title="Delete this face"
                      >
                        ✕
                      </button>
                    </div>
                    {isPrimary ? (
                      <span className="badge completed" style={{ justifyContent: "center", fontSize: "0.66rem" }}>
                        Primary Avatar
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: "3px 6px", fontSize: "0.68rem", justifyContent: "center" }}
                        onClick={() => void handleSetAvatar(f.id)}
                      >
                        Set Primary
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {sortedFaces.length > visibleFaceCount && (
            <div style={{ textAlign: "center", marginTop: 14 }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setVisibleFaceCount((c) => c + 24)}
              >
                Load More Appearances (+24 · {sortedFaces.length - visibleFaceCount} remaining)
              </button>
            </div>
          )}
          </>
        )}
      </div>

      {/* LINKED PERSONS & RELATIONSHIP GRAPH */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Linked Persons &amp; Relations ({links.length})</h3>
        <form onSubmit={(e) => void handleLinkPerson(e)} style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
          <input
            className="input"
            style={{ flex: 2, minWidth: 220 }}
            value={linkTargetId}
            onChange={(e) => setLinkTargetId(e.target.value)}
            placeholder="Target Person UUID (use Copy ID on another profile)"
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
          <button
            type="button"
            className="btn btn-secondary"
            disabled={scanningCo}
            onClick={() => {
              setScanningCo(true);
              void getPersonCoAppearances(userId, person.id)
                .then((pairs) => {
                  setCoPairs(pairs);
                  notify(
                    pairs.length === 0
                      ? "No co-appearances found in shared media."
                      : `Found ${pairs.length} co-appearing associate(s).`,
                    "info"
                  );
                })
                .catch((err) => notify((err as Error).message, "err"))
                .finally(() => setScanningCo(false));
            }}
          >
            {scanningCo ? "Scanning..." : "Discover Co-Appearances"}
          </button>
        </form>

        {coPairs && coPairs.length > 0 && (
          <div
            style={{
              marginBottom: 14,
              padding: 12,
              background: "#080B0F",
              border: "1px solid #263443",
              borderRadius: 4,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div className="mono" style={{ fontSize: "0.72rem", color: "#20D6A0" }}>
              DISCOVERED CO-APPEARANCES ({coPairs.length})
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {coPairs.map((cp) => {
                const other = cp.person_a.id === person.id ? cp.person_b : cp.person_a;
                return (
                  <div
                    key={other.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "6px 10px",
                      background: "#10161E",
                      border: "1px solid #263443",
                      borderRadius: 4,
                    }}
                  >
                    <img
                      src={storageUrl(other.primary_face_path)}
                      alt={other.name ?? "Associate"}
                      style={{ width: 32, height: 32, objectFit: "cover", borderRadius: 4 }}
                    />
                    <div style={{ fontSize: "0.78rem" }}>
                      <Link to={`/persons/${other.id}`} style={{ color: "#E6EDF3", fontWeight: 600, textDecoration: "none" }}>
                        {other.name ?? "Unnamed"}
                      </Link>
                      <div style={{ color: "var(--muted)", fontSize: "0.7rem" }}>
                        {cp.shared_media_count} shared file(s)
                      </div>
                    </div>
                    {!cp.already_linked && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: "3px 8px", fontSize: "0.7rem" }}
                        onClick={() => {
                          void (async () => {
                            try {
                              await linkPersonById(userId, person.id, other.id, "Co-Appears With");
                              notify(`Linked ${other.name ?? "Associate"} as Co-Appears With.`, "ok");
                              await loadDetail();
                              const refreshed = await getPersonCoAppearances(userId, person.id);
                              setCoPairs(refreshed);
                            } catch (err) {
                              notify((err as Error).message, "err");
                            }
                          })();
                        }}
                      >
                        + Link
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Cross-Case & Cross-Camera Subject Timeline */}
        <div
          style={{
            marginBottom: 16,
            padding: 14,
            background: "#080B0F",
            border: "1px solid #263443",
            borderRadius: 6,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
            <div className="mono" style={{ fontSize: "0.78rem", fontWeight: 700, color: "#00C8FF" }}>
              CROSS-CASE &amp; CROSS-CAMERA TIMELINE ({timelineEvents.length})
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {(["all", "investigation", "media", "cctv"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`btn ${timelineFilter === k ? "" : "btn-secondary"}`}
                  style={{ padding: "3px 9px", fontSize: "0.72rem" }}
                  onClick={() => setTimelineFilter(k)}
                >
                  {k === "all" ? "All" : k === "investigation" ? "Cases" : k === "media" ? "Media / Video" : "CCTV"}
                </button>
              ))}
            </div>
          </div>
          {timelineEvents.filter((e) => timelineFilter === "all" || e.kind === timelineFilter).length === 0 ? (
            <div style={{ color: "var(--muted)", fontSize: "0.82rem" }}>
              No timeline sightings recorded for this filter yet.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 280, overflowY: "auto" }}>
              {timelineEvents
                .filter((e) => timelineFilter === "all" || e.kind === timelineFilter)
                .map((ev, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 10px",
                      background: "#10161E",
                      border: "1px solid #263443",
                      borderRadius: 4,
                    }}
                  >
                    {ev.crop_path && (
                      <img
                        src={storageUrl(ev.crop_path)}
                        alt={ev.title}
                        loading="lazy"
                        style={{ width: 38, height: 38, objectFit: "cover", borderRadius: 4, flexShrink: 0 }}
                      />
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "0.82rem", fontWeight: 600, color: "#E6EDF3" }}>
                        {ev.investigation_id ? (
                          <Link to={`/investigations/${ev.investigation_id}`} style={{ color: "#00C8FF", textDecoration: "none" }}>
                            {ev.title}
                          </Link>
                        ) : (
                          ev.title
                        )}
                      </div>
                      <div className="mono" style={{ fontSize: "0.7rem", color: "#8A9BB0", marginTop: 2 }}>
                        {ev.subtitle}
                        {typeof ev.similarity === "number" ? ` · ${(ev.similarity * 100).toFixed(1)}%` : ""}
                      </div>
                    </div>
                    <div className="mono" style={{ fontSize: "0.68rem", color: "#8A9BB0", flexShrink: 0 }}>
                      {new Date(ev.timestamp).toLocaleString()}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>

        <RelationshipGraph
          centerName={person.name ?? "Subject"}
          personId={person.id}
          userId={userId}
          links={links}
        />

        {links.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: "0.86rem" }}>No linked profiles yet.</div>
        ) : (
          <>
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
                        className="btn btn-danger"
                        style={{ padding: "3px 9px", fontSize: "0.74rem" }}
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

      {/* WEB SEARCH (WIKIPEDIA / COMMONS / GOOGLE) SELECTIVE IMPORT MODAL */}
      {webSearchOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(8, 11, 15, 0.84)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 220,
            padding: 16,
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: 860,
              maxHeight: "90vh",
              overflowY: "auto",
              background: "#10161E",
              border: "1px solid #263443",
              borderRadius: 4,
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div className="mono" style={{ fontSize: "0.75rem", color: "#00C8FF" }}>
                  WEB INTELLIGENCE // WIKIPEDIA &amp; GOOGLE SEARCH
                </div>
                <h3 style={{ margin: "4px 0 0" }}>Search &amp; Select Info / Photos for {person.name ?? "Subject"}</h3>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setWebSearchOpen(false)}
              >
                Close
              </button>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                className="input"
                style={{ flex: "1 1 260px" }}
                value={webQuery}
                onChange={(e) => setWebQuery(e.target.value)}
                placeholder="Enter person name or search query..."
              />
              <button
                type="button"
                className="btn"
                disabled={webSearching}
                onClick={() => {
                  void (async () => {
                    setWebSearching(true);
                    try {
                      const res = await webSearchForPerson(userId, person.id, webQuery);
                      setWebResults(res);
                      const initialImgSel: Record<string, boolean> = {};
                      res.candidate_images.slice(0, 4).forEach((im) => {
                        initialImgSel[im.url] = true;
                      });
                      setSelImages(initialImgSel);
                      setExtraImages([]);
                    } catch (err) {
                      notify((err as Error).message, "err");
                    } finally {
                      setWebSearching(false);
                    }
                  })();
                }}
              >
                {webSearching ? "Searching..." : "Search Web"}
              </button>
              {webResults && (
                <>
                  <a
                    href={webResults.google_search_url}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary"
                    style={{ textDecoration: "none" }}
                  >
                    Open Google Search ↗
                  </a>
                  <a
                    href={webResults.google_images_url}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary"
                    style={{ textDecoration: "none" }}
                  >
                    Open Google Images ↗
                  </a>
                </>
              )}
            </div>

            {webResults && (
              <>
                {/* Choose Which Information Fields to Add */}
                <div
                  style={{
                    background: "#080B0F",
                    border: "1px solid #263443",
                    borderRadius: 4,
                    padding: 14,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div className="mono" style={{ fontSize: "0.75rem", color: "#20D6A0" }}>
                    1. SELECT INFORMATION TO SAVE INTO PROFILE
                  </div>

                  {webResults.wikipedia ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: "0.85rem" }}>
                      <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                        <input type="checkbox" checked={selName} onChange={(e) => setSelName(e.target.checked)} />
                        <span>
                          <strong>Name:</strong> {webResults.wikipedia.title}
                        </span>
                      </label>
                      {webResults.wikipedia.occupation && (
                        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                          <input type="checkbox" checked={selOccupation} onChange={(e) => setSelOccupation(e.target.checked)} />
                          <span>
                            <strong>Occupation:</strong> {webResults.wikipedia.occupation}
                          </span>
                        </label>
                      )}
                      {webResults.wikipedia.location && (
                        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                          <input type="checkbox" checked={selLocation} onChange={(e) => setSelLocation(e.target.checked)} />
                          <span>
                            <strong>Location / Born:</strong> {webResults.wikipedia.location}
                          </span>
                        </label>
                      )}
                      {webResults.wikipedia.extract && (
                        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                          <input type="checkbox" checked={selAbout} onChange={(e) => setSelAbout(e.target.checked)} />
                          <span>
                            <strong>Wikipedia Summary:</strong> {webResults.wikipedia.extract.slice(0, 260)}
                            {webResults.wikipedia.extract.length > 260 ? "..." : ""}
                          </span>
                        </label>
                      )}
                      {webResults.wikipedia.infobox_bio && (
                        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                          <input type="checkbox" checked={selBio} onChange={(e) => setSelBio(e.target.checked)} />
                          <span>
                            <strong>Structured Infobox Facts:</strong> {webResults.wikipedia.facts.length} field(s)
                          </span>
                        </label>
                      )}
                      <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                        <input type="checkbox" checked={selLinks} onChange={(e) => setSelLinks(e.target.checked)} />
                        <span>
                          <strong>Add Source Links:</strong> {webResults.wikipedia.url}
                          {webResults.web_info.abstract_url ? ` + ${webResults.web_info.abstract_url}` : ""}
                        </span>
                      </label>
                    </div>
                  ) : (
                    <div style={{ fontSize: "0.84rem", color: "var(--muted)" }}>
                      No matching Wikipedia article found for "{webResults.query}". You can still open Google Search / Google Images above and paste any photo URL below.
                    </div>
                  )}

                  {webResults.web_info.abstract && (
                    <div style={{ fontSize: "0.8rem", color: "var(--muted)", borderTop: "1px solid #263443", paddingTop: 8 }}>
                      <strong>Web Summary:</strong> {webResults.web_info.abstract}
                    </div>
                  )}
                </div>

                {/* Choose Which Photos to Scan Faces & Save to Appearances */}
                <div
                  style={{
                    background: "#080B0F",
                    border: "1px solid #263443",
                    borderRadius: 4,
                    padding: 14,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div className="mono" style={{ fontSize: "0.75rem", color: "#00C8FF" }}>
                    2. SELECT PHOTOS TO SCAN FACES &amp; SAVE TO APPEARANCES ({webResults.candidate_images.length + extraImages.length})
                  </div>

                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      className="input"
                      value={customImgInput}
                      onChange={(e) => setCustomImgInput(e.target.value)}
                      placeholder="Paste direct image URL from Google Images (https://...jpg)"
                    />
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        const u = customImgInput.trim();
                        if (!u) return;
                        setExtraImages((prev) => [{ url: u, source: "google/custom", title: "Custom Image URL" }, ...prev]);
                        setSelImages((prev) => ({ ...prev, [u]: true }));
                        setCustomImgInput("");
                      }}
                    >
                      + Add URL
                    </button>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 10 }}>
                    {[...extraImages, ...webResults.candidate_images].map((im) => {
                      const checked = Boolean(selImages[im.url]);
                      return (
                        <label
                          key={im.url}
                          style={{
                            border: `1px solid ${checked ? "#20D6A0" : "#263443"}`,
                            background: "#10161E",
                            borderRadius: 4,
                            padding: 6,
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                            cursor: "pointer",
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.7rem" }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => setSelImages((prev) => ({ ...prev, [im.url]: e.target.checked }))}
                            />
                            <span className="mono" style={{ color: "#8A9BB0" }}>{im.source}</span>
                          </div>
                          <img
                            src={im.url}
                            alt={im.title}
                            style={{ width: "100%", height: 110, objectFit: "cover", borderRadius: 3 }}
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setWebSearchOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={applyingWeb}
                    onClick={() => {
                      void (async () => {
                        setApplyingWeb(true);
                        try {
                          const chosenUrls = Object.entries(selImages)
                            .filter(([, v]) => v)
                            .map(([u]) => u);

                          const linksToAdd: Array<{ platform: string; url: string }> = [];
                          if (selLinks && webResults.wikipedia?.url) {
                            linksToAdd.push({ platform: "Wikipedia", url: webResults.wikipedia.url });
                          }
                          if (selLinks && webResults.web_info.abstract_url) {
                            linksToAdd.push({ platform: "Website", url: webResults.web_info.abstract_url });
                          }

                          const res = await applyWebSearchToPerson(userId, person.id, {
                            apply_name: selName && webResults.wikipedia ? webResults.wikipedia.title : undefined,
                            apply_occupation:
                              selOccupation && webResults.wikipedia?.occupation
                                ? webResults.wikipedia.occupation
                                : undefined,
                            apply_location:
                              selLocation && webResults.wikipedia?.location
                                ? webResults.wikipedia.location
                                : undefined,
                            apply_about:
                              selAbout
                                ? webResults.wikipedia?.extract || webResults.web_info.abstract || undefined
                                : undefined,
                            apply_bio:
                              selBio && webResults.wikipedia?.infobox_bio
                                ? webResults.wikipedia.infobox_bio
                                : undefined,
                            apply_links: linksToAdd,
                            image_urls: chosenUrls,
                          });
                          notify(
                            `Saved selected profile info and added ${res.faces_added} scanned face(s) to Appearances.`,
                            "ok"
                          );
                          setWebSearchOpen(false);
                          await loadDetail();
                        } catch (err) {
                          notify((err as Error).message, "err");
                        } finally {
                          setApplyingWeb(false);
                        }
                      })();
                    }}
                  >
                    {applyingWeb ? "Scanning Faces & Saving..." : "Save Selected Info & Scan Faces"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
