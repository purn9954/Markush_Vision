import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  clusterUnknowns,
  createInvestigation,
  deleteInvestigation,
  InvestigationRecord,
  listInvestigations,
  listUnknownClusters,
  mergeUnknownCluster,
  storageUrl,
  UnknownClusterRecord,
} from "../api";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EmptyState } from "../components/EmptyState";
import { useUi } from "../components/ToastContext";

interface Props {
  userId: string;
}

const STATUS_BADGE: Record<string, { label: string; color: string; bg: string; border: string }> = {
  active: {
    label: "ACTIVE",
    color: "#20D6A0",
    bg: "rgba(32, 214, 160, 0.10)",
    border: "rgba(32, 214, 160, 0.35)",
  },
  review: {
    label: "REVIEW",
    color: "#F4B942",
    bg: "rgba(244, 185, 66, 0.10)",
    border: "rgba(244, 185, 66, 0.35)",
  },
  closed: {
    label: "CLOSED",
    color: "#8A9BB0",
    bg: "rgba(138, 155, 176, 0.10)",
    border: "rgba(138, 155, 176, 0.30)",
  },
};

export function InvestigationsPage({ userId }: Props) {
  const navigate = useNavigate();
  const { notify, setGlobalLoading } = useUi();
  const [investigations, setInvestigations] = useState<InvestigationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [unknownClusters, setUnknownClusters] = useState<UnknownClusterRecord[]>([]);
  const [clusteringUnknowns, setClusteringUnknowns] = useState(false);
  const [mergingClusterId, setMergingClusterId] = useState<string | null>(null);

  useEffect(() => {
    listUnknownClusters(userId)
      .then(setUnknownClusters)
      .catch(() => {});
  }, [userId]);

  async function handleRunUnknownClustering() {
    setClusteringUnknowns(true);
    try {
      const res = await clusterUnknowns(userId);
      setUnknownClusters(res.clusters);
      notify(
        res.clusters.length === 0
          ? `Scanned ${res.scanned_unknowns} unknown profiles — no cross-case clusters found.`
          : `Found ${res.clusters.length} cross-case unknown cluster(s) from ${res.scanned_unknowns} unnamed profiles.`,
        "ok"
      );
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setClusteringUnknowns(false);
    }
  }

  async function handleMergeCluster(c: UnknownClusterRecord) {
    setMergingClusterId(c.id);
    try {
      const targetId = c.suggested_person?.id;
      const newName = targetId ? undefined : window.prompt("Enter a name for this merged subject (or leave blank to keep unnamed):") ?? undefined;
      await mergeUnknownCluster(userId, c.id, targetId ? { target_person_id: targetId } : { new_name: newName });
      setUnknownClusters((prev) => prev.filter((x) => x.id !== c.id));
      notify(`Merged ${c.member_count} unknown appearances into 1 unified profile.`, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setMergingClusterId(null);
    }
  }

  const [caseNumber, setCaseNumber] = useState("");
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [leadOfficer, setLeadOfficer] = useState("");
  const [status, setStatus] = useState<"active" | "review" | "closed">("active");
  const [description, setDescription] = useState("");

  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<InvestigationRecord | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const items = await listInvestigations(userId);
      setInvestigations(items);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to load investigations", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [userId]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      notify("Investigation title is required.", "err");
      return;
    }
    setCreating(true);
    setGlobalLoading(true);
    try {
      const created = await createInvestigation(userId, {
        case_number: caseNumber.trim() || undefined,
        title: title.trim(),
        description: description.trim() || undefined,
        location: location.trim() || undefined,
        lead_officer: leadOfficer.trim() || undefined,
        status,
      });
      notify(`Investigation ${created.case_number} created.`, "ok");
      setCaseNumber("");
      setTitle("");
      setLocation("");
      setLeadOfficer("");
      setStatus("active");
      setDescription("");
      setShowCreateForm(false);
      navigate(`/investigations/${created.id}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to create investigation", "err");
    } finally {
      setCreating(false);
      setGlobalLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setGlobalLoading(true);
    try {
      await deleteInvestigation(userId, deleteTarget.id);
      notify(`Deleted investigation ${deleteTarget.case_number}.`, "ok");
      setInvestigations((prev) => prev.filter((item) => item.id !== deleteTarget.id));
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to delete investigation", "err");
    } finally {
      setDeleteTarget(null);
      setGlobalLoading(false);
    }
  };

  const filtered = investigations.filter((inv) => {
    if (filterStatus !== "all" && inv.status !== filterStatus) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      inv.title.toLowerCase().includes(q) ||
      inv.case_number.toLowerCase().includes(q) ||
      (inv.location ?? "").toLowerCase().includes(q) ||
      (inv.lead_officer ?? "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="archive-scope" style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {/* Header Bar */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          padding: "16px 20px",
          background: "#10161E",
          border: "1px solid #263443",
          borderRadius: "4px",
        }}
      >
        <div>
          <div
            style={{
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: "11px",
              color: "#00C8FF",
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              marginBottom: "4px",
            }}
          >
            CASE OPERATIONS // INTELLIGENCE WORKSPACE
          </div>
          <h1 style={{ margin: 0, fontSize: "20px", fontWeight: 600, color: "#E6EDF3" }}>
            Investigations
          </h1>
          <p style={{ margin: "4px 0 0", fontSize: "13px", color: "#8A9BB0" }}>
            Create case files, run multi-photo/video facial intelligence sweeps, link documents & notes, and map relationships.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          style={{
            padding: "9px 16px",
            borderRadius: "4px",
            border: "1px solid #00C8FF",
            background: showCreateForm ? "#151D27" : "rgba(0, 200, 255, 0.14)",
            color: "#00C8FF",
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: "12px",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {showCreateForm ? "CANCEL NEW CASE" : "+ CREATE INVESTIGATION"}
        </button>
      </div>

      {/* Create Investigation Form */}
      {showCreateForm && (
        <form
          onSubmit={handleCreate}
          style={{
            background: "#10161E",
            border: "1px solid #263443",
            borderRadius: "4px",
            padding: "20px",
            display: "flex",
            flexDirection: "column",
            gap: "16px",
          }}
        >
          <div
            style={{
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: "12px",
              color: "#00C8FF",
              letterSpacing: "0.06em",
              borderBottom: "1px solid #263443",
              paddingBottom: "8px",
            }}
          >
            NEW INVESTIGATION DOSSIER
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: "14px",
            }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span style={{ fontSize: "12px", color: "#8A9BB0" }}>Investigation Name / Title *</span>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Harbor CCTV Sweep"
                style={{
                  padding: "8px 10px",
                  background: "#080B0F",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "13px",
                }}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span style={{ fontSize: "12px", color: "#8A9BB0" }}>Case Number (auto-generated if blank)</span>
              <input
                type="text"
                value={caseNumber}
                onChange={(e) => setCaseNumber(e.target.value)}
                placeholder="e.g. INV-2026-0042"
                style={{
                  padding: "8px 10px",
                  background: "#080B0F",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: "13px",
                }}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span style={{ fontSize: "12px", color: "#8A9BB0" }}>Location</span>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="e.g. Mumbai Terminal 2"
                style={{
                  padding: "8px 10px",
                  background: "#080B0F",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "13px",
                }}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span style={{ fontSize: "12px", color: "#8A9BB0" }}>Lead Officer / Analyst</span>
              <input
                type="text"
                value={leadOfficer}
                onChange={(e) => setLeadOfficer(e.target.value)}
                placeholder="e.g. Insp. A. Rao"
                style={{
                  padding: "8px 10px",
                  background: "#080B0F",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "13px",
                }}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span style={{ fontSize: "12px", color: "#8A9BB0" }}>Initial Status</span>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as "active" | "review" | "closed")}
                style={{
                  padding: "8px 10px",
                  background: "#080B0F",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  color: "#E6EDF3",
                  fontSize: "13px",
                }}
              >
                <option value="active">Active</option>
                <option value="review">Under Review</option>
                <option value="closed">Closed</option>
              </select>
            </label>
          </div>

          <label style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <span style={{ fontSize: "12px", color: "#8A9BB0" }}>Case Description & Scope</span>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Summary of objectives, incident timeline, or media sources..."
              style={{
                padding: "8px 10px",
                background: "#080B0F",
                border: "1px solid #263443",
                borderRadius: "4px",
                color: "#E6EDF3",
                fontSize: "13px",
                resize: "vertical",
              }}
            />
          </label>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              style={{
                padding: "8px 14px",
                borderRadius: "4px",
                border: "1px solid #263443",
                background: "#151D27",
                color: "#8A9BB0",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              style={{
                padding: "8px 16px",
                borderRadius: "4px",
                border: "1px solid #20D6A0",
                background: "rgba(32, 214, 160, 0.14)",
                color: "#20D6A0",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "12px",
                fontWeight: 600,
                cursor: creating ? "not-allowed" : "pointer",
              }}
            >
              {creating ? "INITIALIZING..." : "OPEN CASE WORKSPACE"}
            </button>
          </div>
        </form>
      )}

      {/* Filter & Search Bar */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          padding: "12px 16px",
          background: "#10161E",
          border: "1px solid #263443",
          borderRadius: "4px",
        }}
      >
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter by case number, title, location, or officer..."
          style={{
            flex: "1 1 260px",
            padding: "8px 12px",
            background: "#080B0F",
            border: "1px solid #263443",
            borderRadius: "4px",
            color: "#E6EDF3",
            fontSize: "13px",
          }}
        />
        <div style={{ display: "flex", gap: "6px" }}>
          {(["all", "active", "review", "closed"] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setFilterStatus(st)}
              style={{
                padding: "6px 12px",
                borderRadius: "4px",
                border: `1px solid ${filterStatus === st ? "#00C8FF" : "#263443"}`,
                background: filterStatus === st ? "rgba(0, 200, 255, 0.12)" : "#151D27",
                color: filterStatus === st ? "#00C8FF" : "#8A9BB0",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "11px",
                textTransform: "uppercase",
                cursor: "pointer",
              }}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Cases List */}
      {loading ? (
        <div
          style={{
            padding: "40px",
            textAlign: "center",
            color: "#8A9BB0",
            background: "#10161E",
            border: "1px solid #263443",
            borderRadius: "4px",
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: "12px",
          }}
        >
          LOADING CASE FILES...
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No investigations found"
          description={
            investigations.length === 0
              ? "Create your first investigation case to analyze media batches, approve new subjects, and link documents."
              : "No investigation cases match your current search or status filter."
          }
          action={
            investigations.length === 0 ? (
              <button
                type="button"
                onClick={() => setShowCreateForm(true)}
                style={{
                  padding: "8px 16px",
                  borderRadius: "4px",
                  border: "1px solid #00C8FF",
                  background: "rgba(0, 200, 255, 0.14)",
                  color: "#00C8FF",
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: "12px",
                  cursor: "pointer",
                }}
              >
                + CREATE INVESTIGATION
              </button>
            ) : undefined
          }
        />
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 280px), 1fr))",
            gap: "14px",
          }}
        >
          {filtered.map((inv) => {
            const badge = STATUS_BADGE[inv.status] ?? STATUS_BADGE.active;
            return (
              <div
                key={inv.id}
                style={{
                  background: "#10161E",
                  border: "1px solid #263443",
                  borderRadius: "4px",
                  padding: "16px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: "12px",
                }}
              >
                <div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      marginBottom: "8px",
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: "11px",
                        color: "#00C8FF",
                        fontWeight: 600,
                      }}
                    >
                      {inv.case_number}
                    </span>
                    <span
                      style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: "10px",
                        padding: "2px 8px",
                        borderRadius: "4px",
                        color: badge.color,
                        background: badge.bg,
                        border: `1px solid ${badge.border}`,
                      }}
                    >
                      {badge.label}
                    </span>
                  </div>

                  <Link
                    to={`/investigations/${inv.id}`}
                    style={{
                      color: "#E6EDF3",
                      fontSize: "16px",
                      fontWeight: 600,
                      textDecoration: "none",
                      display: "block",
                      marginBottom: "6px",
                    }}
                  >
                    {inv.title}
                  </Link>

                  {inv.description && (
                    <p
                      style={{
                        margin: "0 0 10px",
                        fontSize: "12px",
                        color: "#8A9BB0",
                        lineHeight: 1.5,
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      {inv.description}
                    </p>
                  )}

                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "10px",
                      fontSize: "11px",
                      color: "#8A9BB0",
                      fontFamily: "'JetBrains Mono', monospace",
                    }}
                  >
                    {inv.location && <span>LOC: {inv.location}</span>}
                    {inv.lead_officer && <span>LEAD: {inv.lead_officer}</span>}
                  </div>
                </div>

                <div
                  style={{
                    borderTop: "1px solid #263443",
                    paddingTop: "10px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                  }}
                >
                    <div
                      style={{
                        display: "flex",
                        gap: "12px",
                        fontSize: "11px",
                        fontFamily: "'JetBrains Mono', monospace",
                        color: "#8A9BB0",
                      }}
                    >
                      <span>UPDATED: {new Date(inv.updated_at).toLocaleDateString()}</span>
                    </div>

                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(inv)}
                      style={{
                        padding: "5px 10px",
                        borderRadius: "4px",
                        border: "1px solid rgba(255, 82, 99, 0.35)",
                        background: "rgba(255, 82, 99, 0.08)",
                        color: "#FF5263",
                        fontSize: "11px",
                        cursor: "pointer",
                      }}
                    >
                      Delete
                    </button>
                    <Link
                      to={`/investigations/${inv.id}`}
                      style={{
                        padding: "5px 12px",
                        borderRadius: "4px",
                        border: "1px solid #00C8FF",
                        background: "rgba(0, 200, 255, 0.12)",
                        color: "#00C8FF",
                        fontSize: "11px",
                        fontWeight: 600,
                        textDecoration: "none",
                      }}
                    >
                      Open Case →
                    </Link>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Cross-Case Unknown Subject Auto-Clustering */}
      <div className="card" style={{ marginTop: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0 }}>Cross-Case Unknown Subject Clusters</h3>
            <div style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: 2 }}>
              Automatically group recurring unnamed faces across separate investigations &amp; media, and flag matches to known profiles.
            </div>
          </div>
          <button
            type="button"
            className="btn"
            disabled={clusteringUnknowns}
            onClick={() => void handleRunUnknownClustering()}
          >
            {clusteringUnknowns ? "Clustering Unknowns..." : "Scan & Cluster Unknowns"}
          </button>
        </div>

        {unknownClusters.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>
            No open cross-case unknown clusters yet. Click <strong>Scan &amp; Cluster Unknowns</strong> to analyze unnamed subjects.
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))", gap: 12 }}>
            {unknownClusters.map((c) => (
              <div
                key={c.id}
                style={{
                  background: "#080B0F",
                  border: `1px solid ${c.suggested_person ? "#20D6A0" : "#263443"}`,
                  borderRadius: 6,
                  padding: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <strong style={{ fontSize: "0.9rem" }}>{c.label}</strong>
                  <span className="mono" style={{ fontSize: "0.72rem", color: "#00C8FF" }}>
                    {c.member_count} faces · {c.case_count} case(s)
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {c.members.slice(0, 6).map((m) => (
                    <Link key={m.person_id} to={`/persons/${m.person_id}`} title={`Similarity ${(m.similarity * 100).toFixed(0)}%`}>
                      <img
                        src={storageUrl(m.primary_face_path)}
                        alt="Unknown member"
                        loading="lazy"
                        style={{ width: 46, height: 46, objectFit: "cover", borderRadius: 4, border: "1px solid #263443" }}
                      />
                    </Link>
                  ))}
                </div>
                {c.suggested_person && (
                  <div className="mono" style={{ fontSize: "0.74rem", color: "#20D6A0" }}>
                    MATCHES KNOWN: <strong>{c.suggested_person.name}</strong> (
                    {((c.suggested_similarity ?? 0) * 100).toFixed(1)}%)
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={mergingClusterId === c.id}
                  onClick={() => void handleMergeCluster(c)}
                  style={{ fontSize: "0.76rem", padding: "6px 10px" }}
                >
                  {mergingClusterId === c.id
                    ? "Merging..."
                    : c.suggested_person
                    ? `Merge into ${c.suggested_person.name}`
                    : "Merge & Name Cluster"}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Investigation Case"
        message={
          deleteTarget
            ? `Permanently delete investigation "${deleteTarget.case_number} — ${deleteTarget.title}"? Linked person profiles will remain in the database, but case links, documents, notes, and diagrams will be removed.`
            : ""
        }
        confirmLabel="Delete Investigation"
        danger
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
