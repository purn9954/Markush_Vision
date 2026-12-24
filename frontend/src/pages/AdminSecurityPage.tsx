import { FormEvent, useEffect, useRef, useState } from "react";
import {
  AuthConfigResponse,
  AuthMode,
  PersonRecord,
  clearAdminFace,
  enrollAdminFace,
  enrollAdminFromPerson,
  getAuthConfig,
  listPersons,
  storageUrl,
  updateAuthConfig,
} from "../api";
import { useUi } from "../components/ToastContext";

interface Props {
  userId: string;
  onConfigUpdated?: () => void;
}

const AUTH_MODES: Array<{ value: AuthMode; title: string; desc: string }> = [
  {
    value: "password_only",
    title: "Password Only",
    desc: "Unlock system with the Admin password only.",
  },
  {
    value: "face_only",
    title: "Face Scan Only",
    desc: "Unlock system only via live Admin Face Scan (requires enrolled Admin face).",
  },
  {
    value: "face_or_password",
    title: "Face Scan OR Password",
    desc: "Either live Admin Face Scan OR Admin password unlocks the system.",
  },
  {
    value: "face_and_password",
    title: "Face Scan AND Password (2FA)",
    desc: "Highest security — requires BOTH Admin Face Scan and Admin password.",
  },
];

export function AdminSecurityPage({ userId, onConfigUpdated }: Props) {
  const { notify, setGlobalLoading } = useUi();
  const [config, setConfig] = useState<AuthConfigResponse | null>(null);
  const [adminName, setAdminName] = useState("");
  const [authMode, setAuthMode] = useState<AuthMode>("face_or_password");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [enrollingFace, setEnrollingFace] = useState(false);
  const [embedderModel, setEmbedderModel] = useState<string>("adaface");
  const [staleCount, setStaleCount] = useState<number>(0);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [sysRes, rescanRes] = await Promise.all([
          fetch("/api/v1/system/info", { credentials: "include" }),
          fetch("/api/v1/admin/rescan-qdrant/status", { credentials: "include" }),
        ]);
        if (!active) return;
        if (sysRes.ok) {
          const d = await sysRes.json();
          if (active && d?.embedder_model) setEmbedderModel(d.embedder_model);
        }
        if (rescanRes.ok) {
          const d = await rescanRes.json();
          if (active && typeof d?.stale_count === "number") setStaleCount(d.stale_count);
        }
      } catch {
        // Ignore transient network errors
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Camera Enrollment State
  const [cameraOpen, setCameraOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Person Profile Picker State
  const [pickerOpen, setPickerOpen] = useState(false);
  const [personQuery, setPersonQuery] = useState("");
  const [personResults, setPersonResults] = useState<PersonRecord[]>([]);
  const [loadingPersons, setLoadingPersons] = useState(false);

  const loadConfig = async () => {
    try {
      const cfg = await getAuthConfig(userId);
      setConfig(cfg);
      setAdminName(cfg.admin_name);
      setAuthMode(cfg.auth_mode);
    } catch (err) {
      notify((err as Error).message, "err");
    }
  };

  useEffect(() => {
    void loadConfig();
  }, [userId]);

  useEffect(() => {
    if (!pickerOpen) return;
    let active = true;
    setLoadingPersons(true);
    listPersons(userId, personQuery.trim() || undefined, 16, 0)
      .then((rows) => {
        if (active) setPersonResults(rows.filter((r) => r.face_count > 0));
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingPersons(false);
      });
    return () => {
      active = false;
    };
  }, [pickerOpen, personQuery, userId]);

  const handleEnrollFromPerson = async (p: PersonRecord) => {
    setEnrollingFace(true);
    setGlobalLoading(true);
    try {
      const updated = await enrollAdminFromPerson(userId, p.id);
      setConfig(updated);
      setAdminName(updated.admin_name);
      setPickerOpen(false);
      notify(
        `Enrolled "${p.name || "Selected Profile"}" (${p.face_count} face(s)) as Admin face.`,
        "ok"
      );
      onConfigUpdated?.();
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setEnrollingFace(false);
      setGlobalLoading(false);
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOpen(false);
  };

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const openCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      notify("Camera API is unavailable in this browser/HTTPS context.", "err");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play().catch(() => {});
        }
      }, 40);
    } catch (err) {
      notify(`Camera error: ${(err as Error).message}`, "err");
    }
  };

  const captureAndEnroll = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob: Blob | null = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92)
    );
    stopCamera();
    if (!blob) return;
    const file = new File([blob], `admin_face_${Date.now()}.jpg`, { type: "image/jpeg" });
    await handleEnrollFile(file);
  };

  const handleEnrollFile = async (file: File) => {
    setEnrollingFace(true);
    setGlobalLoading(true);
    try {
      const updated = await enrollAdminFace(userId, file);
      setConfig(updated);
      notify("Admin face enrolled and saved securely.", "ok");
      onConfigUpdated?.();
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setEnrollingFace(false);
      setGlobalLoading(false);
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword && newPassword !== confirmPassword) {
      notify("New password and confirmation do not match.", "err");
      return;
    }
    setSaving(true);
    setGlobalLoading(true);
    try {
      const updated = await updateAuthConfig(userId, {
        admin_name: adminName.trim() || "Admin",
        auth_mode: authMode,
        current_password: newPassword ? currentPassword : undefined,
        new_password: newPassword || undefined,
      });
      setConfig(updated);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      notify("Admin security settings saved.", "ok");
      onConfigUpdated?.();
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setSaving(false);
      setGlobalLoading(false);
    }
  };

  return (
    <div className="archive-scope" style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      <div>
        <div className="mono" style={{ fontSize: "11px", color: "var(--accent)", letterSpacing: "0.08em" }}>
          ACCESS CONTROL &amp; BIOMETRIC AUTHENTICATION
        </div>
        <h2 style={{ margin: "4px 0 0" }}>Admin Security &amp; Authentication</h2>
        <p style={{ color: "var(--muted)", margin: "4px 0 0", fontSize: "0.86rem" }}>
          Configure Admin name, enroll your Admin face, choose authentication mode, and manage your password.
          All API and media storage routes are enforced by the backend session middleware.
        </p>
      </div>

      {/* Enroll Admin Face Card */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>1. Admin Face Enrollment</h3>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", alignItems: "center" }}>
          {config?.admin_face_preview ? (
            <img
              src={storageUrl(config.admin_face_preview)}
              alt="Admin Face"
              style={{
                width: 96,
                height: 96,
                objectFit: "cover",
                borderRadius: "4px",
                border: "2px solid #20D6A0",
              }}
            />
          ) : (
            <div
              className="person-placeholder"
              style={{ width: 96, height: 96, borderRadius: "4px", fontSize: "0.75rem" }}
            >
              No Face
            </div>
          )}

          <div style={{ flex: 1, minWidth: 220, display: "flex", flexDirection: "column", gap: "10px" }}>
            <div className="mono" style={{ fontSize: "0.78rem", color: config?.has_face_enrolled ? "#20D6A0" : "#F4B942" }}>
              STATUS: {config?.has_face_enrolled ? `ADMIN FACE ENROLLED (512-D ${embedderModel.toUpperCase()})` : "NOT ENROLLED YET"}
            </div>
            {config?.has_face_enrolled && staleCount > 0 && (
              <div
                className="mono"
                style={{
                  fontSize: "0.74rem",
                  color: "#FBBF24",
                  background: "rgba(251, 191, 36, 0.1)",
                  border: "1px solid rgba(251, 191, 36, 0.35)",
                  padding: "6px 10px",
                  borderRadius: "4px",
                }}
              >
                WARNING: {staleCount.toLocaleString()} vector(s) still need rescanning for {embedderModel}. Re-enroll or complete Qdrant rescan before enabling Face Only lock.
              </div>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              <label className="btn" style={{ cursor: "pointer" }}>
                {enrollingFace ? "Enrolling..." : "Upload Admin Photo"}
                <input
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  disabled={enrollingFace}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleEnrollFile(f);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={enrollingFace}
                onClick={() => void openCamera()}
              >
                Capture via Camera
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={enrollingFace}
                onClick={() => setPickerOpen((v) => !v)}
              >
                {pickerOpen ? "Close Profile Picker" : "Use Person Profile"}
              </button>
              {config?.has_face_enrolled && (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={async () => {
                    try {
                      const updated = await clearAdminFace(userId);
                      setConfig(updated);
                      notify("Admin face removed.", "info");
                    } catch (err) {
                      notify((err as Error).message, "err");
                    }
                  }}
                >
                  Remove Face
                </button>
              )}
            </div>
          </div>
        </div>

        {cameraOpen && (
          <div style={{ marginTop: 14, border: "1px solid #00C8FF", borderRadius: 4, padding: 12, background: "#080B0F" }}>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              style={{ width: "100%", maxHeight: 280, background: "#000", borderRadius: 4 }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
              <button type="button" className="btn btn-secondary" onClick={stopCamera}>
                Cancel
              </button>
              <button type="button" className="btn" onClick={() => void captureAndEnroll()}>
                Save Captured Face
              </button>
            </div>
          </div>
        )}

        {pickerOpen && (
          <div style={{ marginTop: 14, border: "1px solid #263443", borderRadius: 4, padding: 12, background: "#080B0F", display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="mono" style={{ fontSize: "0.75rem", color: "#00C8FF", fontWeight: 700 }}>
              SELECT EXISTING PERSON PROFILE (SAVES ALL PROFILE FACES &amp; PORTRAIT AS ADMIN)
            </div>
            <input
              className="input"
              value={personQuery}
              onChange={(e) => setPersonQuery(e.target.value)}
              placeholder="Search person name..."
            />
            {loadingPersons ? (
              <div style={{ color: "var(--muted)", fontSize: "0.82rem" }}>Searching profiles...</div>
            ) : personResults.length === 0 ? (
              <div style={{ color: "var(--muted)", fontSize: "0.82rem" }}>No matching profiles with faces found.</div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 220px), 1fr))", gap: 8, maxHeight: 260, overflowY: "auto" }}>
                {personResults.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={enrollingFace}
                    onClick={() => void handleEnrollFromPerson(p)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: 8,
                      borderRadius: 4,
                      border: `1px solid ${config?.admin_person_id === p.id ? "#20D6A0" : "#263443"}`,
                      background: config?.admin_person_id === p.id ? "rgba(32, 214, 160, 0.1)" : "#10161E",
                      color: "#E6EDF3",
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    {p.primary_face_path ? (
                      <img
                        src={storageUrl(p.primary_face_path)}
                        alt={p.name ?? ""}
                        style={{ width: 42, height: 42, objectFit: "cover", borderRadius: 4, flexShrink: 0 }}
                      />
                    ) : (
                      <div style={{ width: 42, height: 42, borderRadius: 4, background: "#151D27", flexShrink: 0 }} />
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: "0.84rem", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {p.name || "Unnamed"}
                      </div>
                      <div className="mono" style={{ fontSize: "0.7rem", color: "#8A9BB0" }}>
                        {p.face_count} face pic(s)
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Admin Name, Auth Mode & Password */}
      <form className="card" onSubmit={(e) => void handleSaveSettings(e)} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <div>
          <h3 style={{ margin: "0 0 10px" }}>2. Admin Name &amp; Authentication Mode</h3>
          <label className="field-label">Admin Name</label>
          <input
            className="input"
            value={adminName}
            onChange={(e) => setAdminName(e.target.value)}
            placeholder="Admin"
            style={{ maxWidth: 360 }}
          />
        </div>

        <div>
          <label className="field-label">Choose Authentication Mode</label>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "10px" }}>
            {AUTH_MODES.map((m) => {
              const selected = authMode === m.value;
              const disabled = m.value !== "password_only" && !config?.has_face_enrolled;
              return (
                <button
                  key={m.value}
                  type="button"
                  disabled={disabled}
                  onClick={() => setAuthMode(m.value)}
                  style={{
                    textAlign: "left",
                    padding: "12px",
                    borderRadius: "4px",
                    border: `1px solid ${selected ? "#00C8FF" : "#263443"}`,
                    background: selected ? "rgba(0, 200, 255, 0.12)" : "#080B0F",
                    color: "#E6EDF3",
                    cursor: disabled ? "not-allowed" : "pointer",
                    opacity: disabled ? 0.55 : 1,
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: "0.86rem", color: selected ? "#00C8FF" : "#E6EDF3" }}>
                    {selected ? "● " : "○ "}
                    {m.title}
                  </div>
                  <div style={{ fontSize: "0.76rem", color: "#8A9BB0", marginTop: 4, lineHeight: 1.4 }}>
                    {m.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ borderTop: "1px solid #263443", paddingTop: 14 }}>
          <h3 style={{ margin: "0 0 10px" }}>3. Change Admin Password (Optional)</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: "10px" }}>
            <div>
              <label className="field-label">Current Password</label>
              <input
                className="input"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Required to change password"
              />
            </div>
            <div>
              <label className="field-label">New Password</label>
              <input
                className="input"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min 6 characters"
              />
            </div>
            <div>
              <label className="field-label">Confirm New Password</label>
              <input
                className="input"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repeat new password"
              />
            </div>
          </div>
        </div>

        <div>
          <button type="submit" className="btn" disabled={saving}>
            {saving ? "Saving..." : "Save Security Configuration"}
          </button>
        </div>
      </form>
    </div>
  );
}

