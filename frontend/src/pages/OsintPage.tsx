import React, { useEffect, useMemo, useState } from "react";

interface OsintPageProps {
  userId: string;
}

interface OsintInvestigation {
  id: string;
  title: string;
  description?: string;
  mode: "authorized_verification" | "public_osint";
  status: string;
  created_at: string;
}

interface OsintConnector {
  platform: string;
  category: string;
  display_name: string;
  enabled: boolean;
  requires_auth: boolean;
  rate_limit_rpm: number;
  capabilities: string[];
}

interface OsintRecord {
  record_id: string;
  platform: string;
  source_type: string;
  source_url: string;
  username?: string;
  display_name?: string;
  title?: string;
  description?: string;
  collected_at: string;
  collection_method: string;
  authorization_status: string;
  metadata?: {
    confidence_score?: number;
    engines_confirmed?: string[];
    [key: string]: any;
  };
}

const TOOLKIT_CATALOG = [
  { name: "Permutator", category: "Identity", desc: "Name-to-handle permutation generator" },
  { name: "Maigret", category: "Identity", desc: "3,000+ site profile & metadata scanner" },
  { name: "Sherlock", category: "Identity", desc: "400+ social network username check" },
  { name: "Blackbird", category: "Identity", desc: "600+ site username & email checker" },
  { name: "Holehe", category: "Email", desc: "120+ service email registration check" },
  { name: "SocialScan", category: "Identity / Email", desc: "Fast username & email availability" },
  { name: "PhoneInfoga", category: "Phone", desc: "E.164 carrier & footprint scanner" },
  { name: "SocidExtractor", category: "Profile URL", desc: "Extract user IDs & metadata from URLs" },
  { name: "theHarvester", category: "Domain", desc: "Emails, subdomains & host gatherer" },
  { name: "Subfinder", category: "Domain", desc: "Passive subdomain discovery" },
  { name: "Amass", category: "Domain", desc: "OWASP attack surface mapping" },
  { name: "Sublist3r", category: "Domain", desc: "Search-engine subdomain scraper" },
  { name: "CertStream", category: "Domain", desc: "Real-time SSL/TLS CT log monitor" },
  { name: "TruffleHog", category: "Secrets", desc: "Git & filesystem secret scanner" },
  { name: "Gitleaks", category: "Secrets", desc: "Fast Git repo credential detector" },
  { name: "Waybackurls", category: "Archives", desc: "Historical URLs from Wayback Machine" },
  { name: "Waybackpy", category: "Archives", desc: "Wayback snapshot query & archiver" },
  { name: "ExifTool", category: "Media", desc: "EXIF, IPTC, XMP & GPS metadata extractor" },
  { name: "Recon-ng", category: "Framework", desc: "Modular web reconnaissance framework" },
];

function detectTargetType(raw: string): { type: string; engines: string[] } {
  const q = raw.trim();
  if (!q) return { type: "Person / Username", engines: ["Permutator", "Maigret", "Sherlock", "Blackbird", "SocialScan"] };
  if (q.startsWith("http://") || q.startsWith("https://")) {
    return { type: "URL", engines: ["SocidExtractor", "Waybackpy", "TruffleHog"] };
  }
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(q)) {
    return { type: "Email", engines: ["Holehe", "SocialScan", "Maigret", "Sherlock", "Blackbird"] };
  }
  if (/^\+?[0-9][0-9\s\-().]{6,18}[0-9]$/.test(q)) {
    return { type: "Phone", engines: ["PhoneInfoga (E.164)"] };
  }
  if (/^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(q) && !q.includes(" ")) {
    return { type: "Domain", engines: ["theHarvester", "Subfinder", "Sublist3r", "Amass", "Waybackurls"] };
  }
  return { type: "Person / Username", engines: ["Permutator", "Maigret", "Sherlock", "Blackbird", "SocialScan"] };
}

function formatApiError(data: any, fallback: string): string {
  if (!data) return fallback;
  if (typeof data.error === "string") return data.error;
  if (data.error && typeof data.error.message === "string") return data.error.message;
  if (typeof data.message === "string") return data.message;
  return fallback;
}

const cardStyle: React.CSSProperties = {
  background: "#0f172a",
  border: "1px solid #1e293b",
  borderRadius: "12px",
  padding: "20px",
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "10px 12px",
  borderRadius: "8px",
  border: "1px solid #334155",
  background: "#020617",
  color: "#f8fafc",
  fontSize: "14px",
  boxSizing: "border-box",
};

const primaryBtn: React.CSSProperties = {
  padding: "10px 18px",
  borderRadius: "8px",
  background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
  color: "#fff",
  border: "none",
  fontWeight: 600,
  cursor: "pointer",
  fontSize: "14px",
};

export default function OsintPage({ userId }: OsintPageProps) {
  const [activeTab, setActiveTab] = useState<"search" | "investigations" | "toolkit">("search");
  const [investigations, setInvestigations] = useState<OsintInvestigation[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [connectors, setConnectors] = useState<OsintConnector[]>([]);
  const [connectorFilter, setConnectorFilter] = useState("");
  const [results, setResults] = useState<OsintRecord[]>([]);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<OsintRecord[]>([]);
  const [resultFilter, setResultFilter] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<"public_osint" | "authorized_verification">("public_osint");
  const [subjectName, setSubjectName] = useState("");
  const [consentGranted, setConsentGranted] = useState(false);

  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceUsername, setSourceUsername] = useState("");
  const [jobStatus, setJobStatus] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [loading, setLoading] = useState(false);

  const detected = useMemo(() => detectTargetType(searchQuery), [searchQuery]);

  const headers: HeadersInit = useMemo(
    () => ({
      "Content-Type": "application/json",
      "X-User-Id": userId || "user_1",
    }),
    [userId]
  );

  const loadInvestigations = async () => {
    try {
      const res = await fetch("/api/v1/osint/investigations", { headers });
      if (res.ok) {
        const data = await res.json();
        const list = data.investigations || [];
        setInvestigations(list);
        if (!selectedId && list.length > 0) setSelectedId(list[0].id);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const loadConnectors = async () => {
    try {
      const res = await fetch("/api/v1/osint/connectors", { headers });
      if (res.ok) {
        const data = await res.json();
        setConnectors(data.connectors || []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const loadInvestigationResults = async (invId: string) => {
    if (!invId) return;
    try {
      const res = await fetch(`/api/v1/osint/investigations/${invId}/results`, { headers });
      if (res.ok) {
        const data = await res.json();
        setResults(data.results || []);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    loadInvestigations();
    loadConnectors();
  }, []);

  useEffect(() => {
    if (selectedId) loadInvestigationResults(selectedId);
  }, [selectedId]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setStatusMsg("");
    try {
      const res = await fetch("/api/v1/osint/search", {
        method: "POST",
        headers,
        body: JSON.stringify({ query: searchQuery.trim() }),
      });
      const data = await res.json();
      if (res.ok) {
        setSearchResults(data.results || []);
      } else {
        setStatusMsg(formatApiError(data, "Search failed"));
      }
    } catch {
      setStatusMsg("Network error while running OSINT search");
    } finally {
      setSearching(false);
    }
  };

  const handleCreateInvestigation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setLoading(true);
    setStatusMsg("");
    try {
      const res = await fetch("/api/v1/osint/investigations", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: title.trim(),
          mode,
          consent:
            mode === "authorized_verification"
              ? { subject_name: subjectName.trim() || title.trim(), consent_granted: consentGranted }
              : undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data.investigation) {
        setTitle("");
        setSubjectName("");
        setConsentGranted(false);
        await loadInvestigations();
        setSelectedId(data.investigation.id);
        setStatusMsg("Investigation created.");
      } else {
        setStatusMsg(formatApiError(data, "Failed to create investigation"));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !sourceUrl.trim()) return;
    setLoading(true);
    setStatusMsg("");
    try {
      const res = await fetch("/api/v1/osint/sources", {
        method: "POST",
        headers,
        body: JSON.stringify({
          investigation_id: selectedId,
          source_url: sourceUrl.trim(),
          username: sourceUsername.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setSourceUrl("");
        setSourceUsername("");
        setStatusMsg("Source added to investigation.");
      } else {
        setStatusMsg(formatApiError(data, "Failed to add source"));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRunJob = async () => {
    if (!selectedId) return;
    setLoading(true);
    setJobStatus("Running...");
    try {
      const res = await fetch("/api/v1/osint/jobs/start", {
        method: "POST",
        headers,
        body: JSON.stringify({ investigation_id: selectedId }),
      });
      const data = await res.json();
      if (res.ok) {
        setJobStatus(data.status || "Completed");
        await loadInvestigationResults(selectedId);
      } else {
        setJobStatus("Failed");
        setStatusMsg(formatApiError(data, "Job failed"));
      }
    } finally {
      setLoading(false);
    }
  };

  const filteredSearchResults = useMemo(() => {
    const q = resultFilter.trim().toLowerCase();
    if (!q) return searchResults;
    return searchResults.filter(
      (r) =>
        (r.platform || "").toLowerCase().includes(q) ||
        (r.title || "").toLowerCase().includes(q) ||
        (r.source_url || "").toLowerCase().includes(q) ||
        (r.description || "").toLowerCase().includes(q)
    );
  }, [searchResults, resultFilter]);

  const handleCopyUrl = (id: string, url: string) => {
    navigator.clipboard?.writeText(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  const filteredConnectors = useMemo(() => {
    const q = connectorFilter.trim().toLowerCase();
    if (!q) return connectors;
    return connectors.filter(
      (c) =>
        c.platform.toLowerCase().includes(q) ||
        c.display_name.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
    );
  }, [connectors, connectorFilter]);

  return (
    <div className="archive-scope" style={{ padding: "28px", maxWidth: "1280px", margin: "0 auto", color: "#e2e8f0" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "16px", marginBottom: "24px" }}>
        <div>
          <h1 style={{ fontSize: "26px", fontWeight: 700, margin: 0, color: "#f8fafc" }}>
            OSINT Intelligence Hub
          </h1>
          <p style={{ color: "#94a3b8", margin: "6px 0 0", fontSize: "14px" }}>
            Smart target-routed reconnaissance • 19 OSINT tools • Multi-engine consensus scoring
          </p>
        </div>

        <div style={{ display: "flex", gap: "8px", background: "#0f172a", padding: "6px", borderRadius: "10px", border: "1px solid #1e293b" }}>
          {(
            [
              { id: "search", label: "Smart OSINT Scan" },
              { id: "investigations", label: `Investigations (${investigations.length})` },
              { id: "toolkit", label: `Toolkit (${TOOLKIT_CATALOG.length}) & Connectors (${connectors.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              style={{
                padding: "8px 16px",
                borderRadius: "8px",
                border: "none",
                cursor: "pointer",
                fontWeight: 600,
                fontSize: "13px",
                background: activeTab === tab.id ? "#2563eb" : "transparent",
                color: activeTab === tab.id ? "#ffffff" : "#94a3b8",
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {statusMsg && (
        <div style={{ marginBottom: "16px", padding: "12px 16px", borderRadius: "8px", background: "#1e293b", border: "1px solid #334155", color: "#93c5fd", fontSize: "14px" }}>
          {statusMsg}
        </div>
      )}

      {/* TAB 1: SMART OSINT SCAN */}
      {activeTab === "search" && (
        <div style={cardStyle}>
          <form onSubmit={handleSearch} style={{ display: "flex", gap: "12px", marginBottom: "12px", flexWrap: "wrap" }}>
            <input
              type="text"
              placeholder="Search name, username, email, phone (+91...), domain (example.com), or URL..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ ...inputStyle, flex: 1, minWidth: "260px" }}
            />
            <button type="submit" disabled={searching} style={{ ...primaryBtn, opacity: searching ? 0.7 : 1 }}>
              {searching ? "Scanning..." : "Run Smart Scan"}
            </button>
          </form>
          {searching && <div className="anim-progress-strip" style={{ marginBottom: "12px" }} />}

          {/* Live Target Routing Preview */}
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", marginBottom: "18px", padding: "10px 12px", borderRadius: "8px", background: "#020617", border: "1px solid #1e293b", fontSize: "12px" }}>
            <span style={{ color: "#94a3b8" }}>Target Type:</span>
            <span style={{ padding: "2px 8px", borderRadius: "9999px", background: "#1e3a8a", color: "#93c5fd", fontWeight: 600 }}>
              {detected.type}
            </span>
            <span style={{ color: "#64748b" }}>→ Engines:</span>
            {detected.engines.map((eng) => (
              <span
                key={eng}
                className={searching ? "anim-pulse" : undefined}
                style={{ padding: "2px 8px", borderRadius: "9999px", background: "#064e3b", color: "#6ee7b7" }}
              >
                {eng}
              </span>
            ))}
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap", marginBottom: "14px" }}>
            <span style={{ fontSize: "13px", color: "#94a3b8" }}>
              {searchResults.length > 0
                ? `Showing ${filteredSearchResults.length} of ${searchResults.length} verified results`
                : "Enter a target above to run multi-engine OSINT discovery"}
            </span>
            {searchResults.length > 0 && (
              <input
                type="text"
                placeholder="Filter results by platform, URL, or text..."
                value={resultFilter}
                onChange={(e) => setResultFilter(e.target.value)}
                style={{ ...inputStyle, maxWidth: "280px", padding: "7px 12px", fontSize: "13px" }}
              />
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {filteredSearchResults.map((rec, idx) => {
              const score = rec.metadata?.confidence_score;
              const scoreBg = typeof score === "number" && score >= 6 ? "#065f46" : typeof score === "number" && score >= 4 ? "#1e3a8a" : "#334155";
              const scoreColor = typeof score === "number" && score >= 6 ? "#6ee7b7" : typeof score === "number" && score >= 4 ? "#93c5fd" : "#cbd5e1";
              return (
                <div
                  key={rec.record_id}
                  style={{
                    padding: "14px 16px",
                    borderRadius: "10px",
                    background: "#020617",
                    border: "1px solid #1e293b",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: "16px",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ flex: 1, minWidth: "260px", display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "12px", color: "#64748b", fontWeight: 600 }}>#{idx + 1}</span>
                      <span style={{ fontSize: "11px", padding: "2px 8px", borderRadius: "6px", background: "#1e293b", color: "#e2e8f0", fontWeight: 700, textTransform: "uppercase" }}>
                        {rec.platform}
                      </span>
                      {typeof score === "number" && (
                        <>
                          <span style={{ fontSize: "11px", padding: "2px 8px", borderRadius: "9999px", background: scoreBg, color: scoreColor, fontWeight: 600 }}>
                            Confidence {score}
                          </span>
                          <span
                            style={{
                              fontSize: "10px",
                              padding: "2px 7px",
                              borderRadius: "9999px",
                              border: `1px solid ${score >= 6 ? "#34D399" : "#FBBF24"}`,
                              color: score >= 6 ? "#34D399" : "#FBBF24",
                              fontWeight: 700,
                            }}
                          >
                            {score >= 6 ? "HIGH CONFIDENCE" : "POSSIBLE MATCH"}
                          </span>
                        </>
                      )}
                      {Array.isArray(rec.metadata?.engines_confirmed) &&
                        rec.metadata.engines_confirmed.map((eng) => (
                          <span key={eng} style={{ fontSize: "11px", padding: "2px 8px", borderRadius: "9999px", background: "#064e3b", color: "#6ee7b7" }}>
                            {eng}
                          </span>
                        ))}
                    </div>

                    <div style={{ fontWeight: 600, fontSize: "15px", color: "#f8fafc" }}>
                      {rec.title || rec.display_name || rec.platform}
                    </div>

                    <a
                      href={rec.source_url}
                      target="_blank"
                      rel="noreferrer"
                      style={{ fontSize: "13px", color: "#60a5fa", textDecoration: "none", wordBreak: "break-all" }}
                    >
                      {rec.source_url}
                    </a>

                    {rec.description && (
                      <p style={{ fontSize: "13px", color: "#94a3b8", margin: "2px 0 0", lineHeight: 1.45 }}>
                        {rec.description}
                      </p>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: "8px", alignItems: "center", flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => handleCopyUrl(rec.record_id, rec.source_url)}
                      style={{
                        padding: "7px 12px",
                        borderRadius: "8px",
                        border: "1px solid #334155",
                        background: "#0f172a",
                        color: "#cbd5e1",
                        fontSize: "12px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {copiedId === rec.record_id ? "Copied!" : "Copy URL"}
                    </button>
                    <a
                      href={rec.source_url}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        padding: "7px 12px",
                        borderRadius: "8px",
                        background: "#2563eb",
                        color: "#ffffff",
                        fontSize: "12px",
                        fontWeight: 600,
                        textDecoration: "none",
                      }}
                    >
                      Open ↗
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: INVESTIGATIONS */}
      {activeTab === "investigations" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(280px, 340px) 1fr", gap: "20px", alignItems: "start" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <form onSubmit={handleCreateInvestigation} style={cardStyle}>
              <h3 style={{ margin: "0 0 12px", fontSize: "16px" }}>New Investigation</h3>
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <input
                  type="text"
                  placeholder="Investigation title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  style={inputStyle}
                />
                <select value={mode} onChange={(e) => setMode(e.target.value as any)} style={inputStyle}>
                  <option value="public_osint">Public OSINT</option>
                  <option value="authorized_verification">Authorized Verification</option>
                </select>
                {mode === "authorized_verification" && (
                  <>
                    <input
                      type="text"
                      placeholder="Subject full name"
                      value={subjectName}
                      onChange={(e) => setSubjectName(e.target.value)}
                      style={inputStyle}
                    />
                    <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: "#cbd5e1" }}>
                      <input type="checkbox" checked={consentGranted} onChange={(e) => setConsentGranted(e.target.checked)} />
                      Explicit consent granted
                    </label>
                  </>
                )}
                <button type="submit" disabled={loading} style={primaryBtn}>
                  Create Investigation
                </button>
              </div>
            </form>

            <div style={cardStyle}>
              <h3 style={{ margin: "0 0 12px", fontSize: "16px" }}>Saved Investigations</h3>
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {investigations.map((inv) => (
                  <button
                    key={inv.id}
                    onClick={() => setSelectedId(inv.id)}
                    style={{
                      textAlign: "left",
                      padding: "10px 12px",
                      borderRadius: "8px",
                      border: selectedId === inv.id ? "1px solid #3b82f6" : "1px solid #1e293b",
                      background: selectedId === inv.id ? "#1e293b" : "#020617",
                      color: "#f8fafc",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: "14px" }}>{inv.title}</div>
                    <div style={{ fontSize: "12px", color: "#94a3b8", marginTop: "2px" }}>
                      {inv.mode} • {inv.status}
                    </div>
                  </button>
                ))}
                {investigations.length === 0 && <div style={{ fontSize: "13px", color: "#64748b" }}>No investigations yet.</div>}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <div style={cardStyle}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px", flexWrap: "wrap", gap: "10px" }}>
                <h3 style={{ margin: 0, fontSize: "16px" }}>Add Source & Collect</h3>
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  {jobStatus && <span style={{ fontSize: "12px", color: "#93c5fd" }}>Job: {jobStatus}</span>}
                  <button onClick={handleRunJob} disabled={!selectedId || loading} style={primaryBtn}>
                    Run Collection Job
                  </button>
                </div>
              </div>
              <form onSubmit={handleAddSource} style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                <input
                  type="url"
                  placeholder="https://github.com/username"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  style={{ ...inputStyle, flex: 2, minWidth: "220px" }}
                />
                <input
                  type="text"
                  placeholder="Username (optional)"
                  value={sourceUsername}
                  onChange={(e) => setSourceUsername(e.target.value)}
                  style={{ ...inputStyle, flex: 1, minWidth: "140px" }}
                />
                <button type="submit" disabled={!selectedId || loading} style={primaryBtn}>
                  Add Source
                </button>
              </form>
            </div>

            <div style={cardStyle}>
              <h3 style={{ margin: "0 0 12px", fontSize: "16px" }}>Collected Records ({results.length})</h3>
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {results.map((rec) => (
                  <div key={rec.record_id} style={{ padding: "12px", borderRadius: "8px", background: "#020617", border: "1px solid #1e293b" }}>
                    <a href={rec.source_url} target="_blank" rel="noreferrer" style={{ fontWeight: 600, color: "#60a5fa", textDecoration: "none" }}>
                      {rec.title || rec.source_url}
                    </a>
                    <div style={{ fontSize: "12px", color: "#94a3b8", marginTop: "4px" }}>
                      {rec.platform} • {rec.collection_method} • {rec.authorization_status}
                    </div>
                    {rec.description && <p style={{ fontSize: "13px", color: "#cbd5e1", margin: "6px 0 0" }}>{rec.description}</p>}
                  </div>
                ))}
                {results.length === 0 && <div style={{ fontSize: "13px", color: "#64748b" }}>No records collected yet for this investigation.</div>}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: TOOLKIT & CONNECTORS */}
      {activeTab === "toolkit" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          <div style={cardStyle}>
            <h3 style={{ margin: "0 0 14px", fontSize: "16px" }}>Integrated OSINT Toolkit ({TOOLKIT_CATALOG.length} Tools)</h3>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: "12px" }}>
              {TOOLKIT_CATALOG.map((tool) => (
                <div key={tool.name} style={{ padding: "12px", borderRadius: "10px", background: "#020617", border: "1px solid #1e293b" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ color: "#f8fafc", fontSize: "14px" }}>{tool.name}</strong>
                    <span style={{ fontSize: "11px", padding: "2px 8px", borderRadius: "9999px", background: "#1e3a8a", color: "#93c5fd" }}>
                      {tool.category}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", color: "#94a3b8", marginTop: "6px" }}>{tool.desc}</div>
                </div>
              ))}
            </div>
          </div>

          <div style={cardStyle}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px", gap: "12px", flexWrap: "wrap" }}>
              <h3 style={{ margin: 0, fontSize: "16px" }}>Registered Platform Connectors ({filteredConnectors.length})</h3>
              <input
                type="text"
                placeholder="Filter connectors..."
                value={connectorFilter}
                onChange={(e) => setConnectorFilter(e.target.value)}
                style={{ ...inputStyle, maxWidth: "280px" }}
              />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: "12px" }}>
              {filteredConnectors.map((c) => (
                <div key={c.platform} style={{ padding: "14px", borderRadius: "10px", background: "#020617", border: "1px solid #1e293b" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ color: "#f8fafc" }}>{c.display_name || c.platform}</strong>
                    <span style={{ fontSize: "11px", padding: "2px 8px", borderRadius: "9999px", background: c.enabled ? "#064e3b" : "#3f3f46", color: c.enabled ? "#6ee7b7" : "#d4d4d8" }}>
                      {c.enabled ? "Active" : "Disabled"}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", color: "#94a3b8", marginTop: "6px" }}>
                    {c.category} • {c.requires_auth ? "Auth required" : "Public"} • {c.rate_limit_rpm} rpm
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
