import { FormEvent, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  DbBackupManifest,
  DbOverviewResponse,
  ExportDataResponse,
  IntegrityCheckResponse,
  PathsResponse,
  PersistedPathConfig,
  RuntimeSettings,
  StorageUsageResponse,
  checkIntegrity,
  cleanupUnnamedEmpty,
  createDbBackup,
  deleteDbBackup,
  exportAllData,
  getCustomFieldSchema,
  getDbOverview,
  getPathsConfig,
  getSettings,
  getStorageUsage,
  listDbBackups,
  recomputeCentroids,
  repairIntegrity,
  resetAllData,
  resetPathsConfig,
  restoreDbBackup,
  runDbMaintenance,
  savePathsConfig,
  setCustomFieldSchema,
  updateSettings,
} from "../api";
import { useUi } from "../components/ToastContext";

export function SettingsPage({ userId }: { userId: string }) {
  const navigate = useNavigate();
  const { notify, setGlobalLoading } = useUi();

  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [customFieldsSchema, setCustomFieldsSchema] = useState<string[]>([]);
  const [newFieldName, setNewFieldName] = useState("");
  const [savingSchema, setSavingSchema] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [wiping, setWiping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Storage, Migrations, Models & Server Paths State
  const [pathsResp, setPathsResp] = useState<PathsResponse | null>(null);
  const [pathForm, setPathForm] = useState<PersistedPathConfig | null>(null);
  const [editingPaths, setEditingPaths] = useState(false);
  const [savingPaths, setSavingPaths] = useState(false);

  // Export State
  const [exportTarget, setExportTarget] = useState("");
  const [includeStorage, setIncludeStorage] = useState(true);
  const [includeMigrations, setIncludeMigrations] = useState(true);
  const [includeModels, setIncludeModels] = useState(true);
  const [exportingData, setExportingData] = useState(false);

  // Database Management & Automation State
  const [dbOverview, setDbOverview] = useState<DbOverviewResponse | null>(null);
  const [dbBackups, setDbBackups] = useState<DbBackupManifest[]>([]);
  const [dbPreview, setDbPreview] = useState<Record<string, number> | null>(null);
  const [runningMaint, setRunningMaint] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [cleaningEmpty, setCleaningEmpty] = useState(false);

  async function refreshDbManagement() {
    try {
      const [ov, bk] = await Promise.all([getDbOverview(userId), listDbBackups(userId)]);
      setDbOverview(ov);
      setDbBackups(bk.backups);
    } catch {
      // Ignore transient errors on initial load
    }
  }
  const [lastExport, setLastExport] = useState<ExportDataResponse | null>(null);
  const [recomputingCentroids, setRecomputingCentroids] = useState(false);

  // Storage Disk Usage & Integrity Checker State
  const [storageUsage, setStorageUsage] = useState<StorageUsageResponse | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [integrity, setIntegrity] = useState<IntegrityCheckResponse | null>(null);
  const [checkingIntegrity, setCheckingIntegrity] = useState(false);
  const [repairingIntegrity, setRepairingIntegrity] = useState(false);
  const [rescanProgress, setRescanProgress] = useState<{
    status: string;
    total: number;
    processed: number;
    updated: number;
    failed: number;
    model_version?: string;
    stale_count?: number;
    error?: string | null;
  } | null>(null);

  async function refreshStorageUsage() {
    setLoadingStorage(true);
    try {
      const u = await getStorageUsage(userId);
      setStorageUsage(u);
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setLoadingStorage(false);
    }
  }

  async function fetchRescanStatus() {
    const res = await fetch("/api/v1/admin/rescan-qdrant/status", {
      headers: { "X-User-Id": userId || "user_1" },
    });
    if (res.ok) {
      const data = await res.json();
      setRescanProgress(data);
      return data;
    }
    return null;
  }

  async function handleStartRescan() {
    try {
      const res = await fetch("/api/v1/admin/rescan-qdrant?only_stale=true", {
        method: "POST",
        headers: { "X-User-Id": userId || "user_1" },
      });
      if (!res.ok) throw new Error("Failed to start Qdrant rescan");
      const data = await res.json();
      setRescanProgress(data);
      notify(
        data.total === 0 ? "No existing faces found to rescan." : `Started re-embedding ${data.total} faces in Qdrant...`,
        "info"
      );
    } catch (err) {
      notify((err as Error).message, "err");
    }
  }

  useEffect(() => {
    void fetchRescanStatus();
  }, [userId]);

  useEffect(() => {
    if (rescanProgress?.status !== "running") return;
    const timer = window.setInterval(() => {
      void fetchRescanStatus().then((d) => {
        if (d && d.status === "completed") {
          notify(`Qdrant rescan complete: ${d.updated} updated, ${d.failed} failed.`, "ok");
        }
      });
    }, 600);
    return () => window.clearInterval(timer);
  }, [rescanProgress?.status, userId]);

  async function handleCheckIntegrity() {
    setCheckingIntegrity(true);
    try {
      const res = await checkIntegrity(userId);
      setIntegrity(res);
      notify(res.healthy ? "Database & index integrity is healthy." : "Integrity issues detected!", res.healthy ? "ok" : "info");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setCheckingIntegrity(false);
    }
  }

  async function handleRepairIntegrity() {
    setRepairingIntegrity(true);
    setGlobalLoading(true);
    try {
      const res = await repairIntegrity(userId);
      notify(
        `Repaired: ${res.deleted_orphan_vectors} orphan vectors, ${res.deleted_missing_faces} missing faces, ${res.deleted_missing_media ?? 0} missing media, ${res.repaired_primary_faces ?? 0} primary avatars, ${res.fixed_face_counts} face counts.`,
        "ok"
      );
      const refreshed = await checkIntegrity(userId);
      setIntegrity(refreshed);
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setRepairingIntegrity(false);
      setGlobalLoading(false);
    }
  }

  useEffect(() => {
    setGlobalLoading(true);
    Promise.all([getSettings(userId), getPathsConfig(userId)])
      .then(([s, p]) => {
        setSettings(s);
        setPathsResp(p);
        setPathForm(p.active);
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setGlobalLoading(false));
    void getCustomFieldSchema(userId)
      .then((fields) => setCustomFieldsSchema(fields))
      .catch(() => {});
    void refreshDbManagement();
  }, [userId, setGlobalLoading]);

  async function handleSavePaths(e: FormEvent) {
    e.preventDefault();
    if (!pathForm) return;
    setSavingPaths(true);
    try {
      const res = await savePathsConfig(userId, pathForm);
      const refreshed = await getPathsConfig(userId);
      setPathsResp(refreshed);
      setPathForm(refreshed.active);
      setEditingPaths(false);
      notify(res.message, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setSavingPaths(false);
    }
  }

  async function handleResetPaths() {
    setSavingPaths(true);
    try {
      const res = await resetPathsConfig(userId);
      const refreshed = await getPathsConfig(userId);
      setPathsResp(refreshed);
      setPathForm(refreshed.active);
      setEditingPaths(false);
      notify(res.message, "ok");
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setSavingPaths(false);
    }
  }

  async function handleExportData(e: FormEvent) {
    e.preventDefault();
    if (!exportTarget.trim()) {
      notify("Enter a local folder path or remote server IP target.", "err");
      return;
    }
    setExportingData(true);
    setGlobalLoading(true);
    try {
      const res = await exportAllData(userId, {
        target: exportTarget.trim(),
        include_storage: includeStorage,
        include_migrations: includeMigrations,
        include_models: includeModels,
      });
      setLastExport(res);
      notify(
        `Export complete: ${res.storage_files + res.migrations_files + res.models_files} file(s) sent to ${res.target}`,
        "ok"
      );
    } catch (err) {
      notify((err as Error).message, "err");
    } finally {
      setExportingData(false);
      setGlobalLoading(false);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await updateSettings(userId, settings);
      setSettings(updated);
      notify("Configuration updated live", "ok");
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setSaving(false);
    }
  }

  async function handleWipeAll() {
    if (confirmText.trim() !== "DELETE ALL DATA") {
      notify("Type DELETE ALL DATA to confirm", "err");
      return;
    }
    setWiping(true);
    setGlobalLoading(true);
    setError(null);
    try {
      await resetAllData(userId, confirmText.trim());
      setConfirmText("");
      notify("All databases, vectors, and media wiped clean!", "ok");
      navigate("/");
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify(msg, "err");
    } finally {
      setWiping(false);
      setGlobalLoading(false);
    }
  }

  return (
    <div className="archive-scope">
      <h2 style={{ marginTop: 0 }}>Settings &amp; Database Control</h2>
      <p style={{ color: "var(--muted)", marginTop: -6 }}>
        Tune AI detection, matching, and video sampling thresholds live, or reset the entire
        database to start fresh.
      </p>

      {error && <div className="error-banner">{error}</div>}

      {settings ? (
        <form className="card" onSubmit={(e) => void handleSaveSettings(e)}>
          <h3 style={{ marginTop: 0 }}>AI &amp; Pipeline Configuration</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
            <div>
              <label className="field-label">Face Match Similarity Threshold (0.10 – 0.99)</label>
              <input
                className="input"
                type="number"
                step="0.01"
                min="0.1"
                max="0.99"
                value={settings.face_match_threshold}
                onChange={(e) =>
                  setSettings({ ...settings, face_match_threshold: parseFloat(e.target.value) || 0.45 })
                }
              />
            </div>

            <div>
              <label className="field-label">CCTV Alert Match Threshold (0.20 – 0.95)</label>
              <input
                className="input"
                type="number"
                step="0.01"
                min="0.2"
                max="0.95"
                value={settings.cctv_match_threshold ?? 0.60}
                onChange={(e) =>
                  setSettings({ ...settings, cctv_match_threshold: parseFloat(e.target.value) || 0.60 })
                }
              />
            </div>

            <div>
              <label className="field-label">Face Detection Confidence (0.10 – 0.99)</label>
              <input
                className="input"
                type="number"
                step="0.01"
                min="0.1"
                max="0.99"
                value={settings.face_det_threshold}
                onChange={(e) =>
                  setSettings({ ...settings, face_det_threshold: parseFloat(e.target.value) || 0.45 })
                }
              />
            </div>

            <div>
              <label className="field-label">NMS IoU Threshold (0.10 – 0.99)</label>
              <input
                className="input"
                type="number"
                step="0.01"
                min="0.1"
                max="0.99"
                value={settings.face_nms_threshold}
                onChange={(e) =>
                  setSettings({ ...settings, face_nms_threshold: parseFloat(e.target.value) || 0.40 })
                }
              />
            </div>

            <div>
              <label className="field-label">Minimum Face Size (px)</label>
              <input
                className="input"
                type="number"
                min="8"
                max="512"
                value={settings.min_face_size_px}
                onChange={(e) =>
                  setSettings({ ...settings, min_face_size_px: parseInt(e.target.value, 10) || 12 })
                }
              />
            </div>

            <div>
              <label className="field-label">Video Sample FPS</label>
              <input
                className="input"
                type="number"
                step="0.1"
                min="0.1"
                max="30"
                value={settings.video_sample_fps}
                onChange={(e) =>
                  setSettings({ ...settings, video_sample_fps: parseFloat(e.target.value) || 1.0 })
                }
              />
            </div>

            <div>
              <label className="field-label">Video Intra-Dedup Threshold</label>
              <input
                className="input"
                type="number"
                step="0.01"
                min="0.1"
                max="0.99"
                value={settings.video_intra_dedup_threshold}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    video_intra_dedup_threshold: parseFloat(e.target.value) || 0.70,
                  })
                }
              />
            </div>

            <div>
              <label className="field-label">Min Indexing Quality Gate (0.00 – 0.90)</label>
              <input
                className="input"
                type="number"
                step="0.05"
                min="0"
                max="0.9"
                value={settings.min_index_quality ?? 0.25}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    min_index_quality: parseFloat(e.target.value) || 0,
                  })
                }
              />
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: "0.86rem" }}>
              <input
                type="checkbox"
                checked={Boolean(settings.crowd_recall_mode)}
                onChange={(e) =>
                  setSettings({ ...settings, crowd_recall_mode: e.target.checked })
                }
              />
              <span>
                <strong>High-Recall Crowd Mode</strong> (always run 2×2 tiled small-face pass on large group photos &gt; 900px)
              </span>
            </label>
          </div>

          <div style={{ marginTop: 14, fontSize: "0.82rem", color: "var(--muted)" }}>
            Worker Concurrency: <strong>{settings.worker_concurrency}</strong> · Max Upload:{" "}
            <strong>{settings.max_upload_size_mb} MB</strong>
          </div>

          <div style={{ marginTop: 16 }}>
            <button type="submit" className="btn" disabled={saving}>
              {saving ? "Saving..." : "Save Configuration"}
            </button>
          </div>
        </form>
      ) : (
        <div className="card">
          <div className="skeleton" style={{ height: 180 }} />
        </div>
      )}

      <div className="card" style={{ borderColor: "rgba(0, 200, 255, 0.35)", marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Storage, SQL Migrations, ONNX Models &amp; Server Paths</h3>
            <p style={{ color: "var(--muted)", fontSize: "0.84rem", margin: "4px 0 0" }}>
              Saved persistently in <code>data/system_paths.json</code>. Defaults match the current environment paths.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setEditingPaths((v) => !v)}
            >
              {editingPaths ? "Cancel Edit" : "Edit Paths"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingPaths}
              onClick={() => void handleResetPaths()}
            >
              Reset Defaults
            </button>
          </div>
        </div>

        {pathForm && pathsResp && (
          <form onSubmit={(e) => void handleSavePaths(e)} style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: 12 }}>
              <div>
                <label className="field-label">
                  1. Local Disk Storage Root ({pathsResp.status.storage_exists ? "FOUND" : "NOT FOUND"})
                </label>
                <input
                  className="input"
                  disabled={!editingPaths}
                  value={pathForm.storage_root}
                  onChange={(e) => setPathForm({ ...pathForm, storage_root: e.target.value })}
                  placeholder="./data/storage"
                />
                <div style={{ fontSize: "0.75rem", color: "var(--muted)", marginTop: 3 }}>
                  Default: <code>{pathsResp.defaults.storage_root}</code>
                </div>
              </div>

              <div>
                <label className="field-label">
                  2. SQL Migration Files Path ({pathsResp.status.migrations_exists ? "FOUND" : "NOT FOUND"})
                </label>
                <input
                  className="input"
                  disabled={!editingPaths}
                  value={pathForm.migrations_path}
                  onChange={(e) => setPathForm({ ...pathForm, migrations_path: e.target.value })}
                  placeholder="./migrations"
                />
                <div style={{ fontSize: "0.75rem", color: "var(--muted)", marginTop: 3 }}>
                  Default: <code>{pathsResp.defaults.migrations_path}</code>
                </div>
              </div>

              <div>
                <label className="field-label">
                  3. ONNX Neural Network Models Path ({pathsResp.status.models_exists ? "FOUND" : "NOT FOUND"})
                </label>
                <input
                  className="input"
                  disabled={!editingPaths}
                  value={pathForm.models_path}
                  onChange={(e) => setPathForm({ ...pathForm, models_path: e.target.value })}
                  placeholder="./models"
                />
                <div style={{ fontSize: "0.75rem", color: "var(--muted)", marginTop: 3 }}>
                  Default: <code>{pathsResp.defaults.models_path}</code>
                </div>
              </div>

              <div>
                <label className="field-label">PostgreSQL Server URL / IP</label>
                <input
                  className="input"
                  disabled={!editingPaths}
                  value={pathForm.database_url}
                  onChange={(e) => setPathForm({ ...pathForm, database_url: e.target.value })}
                  placeholder="postgres://face_user:face_pass@localhost:5433/face_db"
                />
              </div>

              <div>
                <label className="field-label">Qdrant Vector Server URL / IP</label>
                <input
                  className="input"
                  disabled={!editingPaths}
                  value={pathForm.qdrant_url}
                  onChange={(e) => setPathForm({ ...pathForm, qdrant_url: e.target.value })}
                  placeholder="http://localhost:6334"
                />
              </div>
            </div>

            {editingPaths && (
              <div style={{ display: "flex", gap: 10 }}>
                <button type="submit" className="btn" disabled={savingPaths}>
                  {savingPaths ? "Saving Paths..." : "Save Paths Permanently"}
                </button>
              </div>
            )}
          </form>
        )}
      </div>

      <div className="card" style={{ borderColor: "rgba(32, 214, 160, 0.35)", marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>Export All 3 Data Sources (Path or Remote Server IP)</h3>
        <p style={{ color: "var(--muted)", fontSize: "0.84rem", marginTop: -4 }}>
          Export your Storage Root (<code>faces/</code>, <code>raw/</code>, <code>investigations/</code>, etc.),
          SQL Migrations + PostgreSQL snapshot, and ONNX Models to a local folder path (e.g.{" "}
          <code>/home/purn/face_backup</code>) or remote SSH/rsync server IP (e.g.{" "}
          <code>user@192.168.1.50:/backup/face</code>).
        </p>

        <form onSubmit={(e) => void handleExportData(e)} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <input
            className="input"
            value={exportTarget}
            onChange={(e) => setExportTarget(e.target.value)}
            placeholder="Enter local folder path (e.g. /home/purn/face_backup) or server IP (user@192.168.1.50:/backup/face)"
          />

          <div style={{ display: "flex", flexWrap: "wrap", gap: 16, fontSize: "0.85rem" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input type="checkbox" checked={includeStorage} onChange={(e) => setIncludeStorage(e.target.checked)} />
              <span>1. Storage Root (Photos, Videos, Crops, Cases)</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input type="checkbox" checked={includeMigrations} onChange={(e) => setIncludeMigrations(e.target.checked)} />
              <span>2. SQL Migrations &amp; PostgreSQL Snapshot</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input type="checkbox" checked={includeModels} onChange={(e) => setIncludeModels(e.target.checked)} />
              <span>3. ONNX Neural Network Models</span>
            </label>
          </div>

          <div>
            <button type="submit" className="btn" disabled={exportingData}>
              {exportingData ? "Exporting Data..." : "Export Selected Data"}
            </button>
          </div>
        </form>

        {lastExport && (
          <div
            style={{
              marginTop: 12,
              padding: "10px 12px",
              borderRadius: 4,
              background: "rgba(32, 214, 160, 0.08)",
              border: "1px solid rgba(32, 214, 160, 0.35)",
              fontSize: "0.82rem",
              fontFamily: "'JetBrains Mono', monospace",
            }}
          >
            <div>
              EXPORTED TO: <strong>{lastExport.target}</strong> ({lastExport.is_remote ? "REMOTE" : "LOCAL"})
            </div>
            <div style={{ marginTop: 4 }}>
              Storage: {lastExport.storage_files} files ({(lastExport.storage_bytes / (1024 * 1024)).toFixed(2)} MB) ·
              Migrations: {lastExport.migrations_files} files · Models: {lastExport.models_files} files (
              {(lastExport.models_bytes / (1024 * 1024)).toFixed(2)} MB)
            </div>
          </div>
        )}
      </div>

      <div className="card" style={{ borderColor: "rgba(139, 124, 255, 0.35)", marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Storage Disk Usage Breakdown</h3>
            <p style={{ color: "var(--muted)", fontSize: "0.84rem", margin: "4px 0 0" }}>
              Inspect exact file counts and disk space used across <code>faces/</code>, <code>raw/</code>,{" "}
              <code>frames/</code>, <code>investigations/</code>, <code>person_files/</code>, and <code>models/</code>.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={loadingStorage}
            onClick={() => void refreshStorageUsage()}
          >
            {loadingStorage ? "Scanning Disk..." : "Scan Storage Usage"}
          </button>
        </div>

        {storageUsage && (
          <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="mono" style={{ fontSize: "0.8rem", color: "#00C8FF" }}>
              TOTAL: {storageUsage.total_files.toLocaleString()} FILES ·{" "}
              {(storageUsage.total_bytes / (1024 * 1024)).toFixed(2)} MB
            </div>
            {storageUsage.categories.map((cat) => {
              const pct = storageUsage.total_bytes > 0 ? (cat.bytes / storageUsage.total_bytes) * 100 : 0;
              return (
                <div key={cat.key} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, fontSize: "0.82rem" }}>
                  <div style={{ minWidth: 180, flex: "0 1 240px" }}>{cat.label}</div>
                  <div style={{ flex: "1 1 140px", height: 10, background: "#080B0F", border: "1px solid #263443", borderRadius: 3, overflow: "hidden" }}>
                    <div style={{ width: `${pct}%`, height: "100%", background: "#00C8FF" }} />
                  </div>
                  <div className="mono" style={{ minWidth: 130, textAlign: "right", color: "var(--muted)" }}>
                    {cat.files} files · {(cat.bytes / (1024 * 1024)).toFixed(2)} MB
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="card" style={{ borderColor: "rgba(244, 185, 66, 0.4)", marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Database &amp; Index Integrity Checker</h3>
            <p style={{ color: "var(--muted)", fontSize: "0.84rem", margin: "4px 0 0" }}>
              Scan for orphaned Qdrant vectors, missing image files on disk, and out-of-sync <code>face_count</code> values.
            </p>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={recomputingCentroids}
              onClick={async () => {
                setRecomputingCentroids(true);
                try {
                  const res = await recomputeCentroids(userId);
                  notify(
                    `Updated ${res.updated_centroids} / ${res.total_persons} person centroid vectors in Qdrant.`,
                    "ok"
                  );
                } catch (err) {
                  notify((err as Error).message, "err");
                } finally {
                  setRecomputingCentroids(false);
                }
              }}
            >
              {recomputingCentroids ? "Computing Centroids..." : "Recompute Person Centroids"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={checkingIntegrity}
              onClick={() => void handleCheckIntegrity()}
            >
              {checkingIntegrity ? "Scanning..." : "Run Integrity Check"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={rescanProgress?.status === "running"}
              onClick={() => void handleStartRescan()}
            >
              {rescanProgress?.status === "running"
                ? `Re-embedding (${rescanProgress.processed}/${rescanProgress.total})...`
                : "Rescan & Re-embed Qdrant"}
            </button>
            {integrity && !integrity.healthy && (
              <button
                type="button"
                className="btn"
                disabled={repairingIntegrity}
                onClick={() => void handleRepairIntegrity()}
              >
                {repairingIntegrity ? "Repairing..." : "Repair All Issues"}
              </button>
            )}
          </div>
        </div>

        {integrity && (
          <div
            className="mono"
            style={{
              marginTop: 14,
              padding: "12px",
              borderRadius: 4,
              background: integrity.healthy ? "rgba(32, 214, 160, 0.08)" : "rgba(244, 185, 66, 0.08)",
              border: `1px solid ${integrity.healthy ? "rgba(32, 214, 160, 0.35)" : "rgba(244, 185, 66, 0.4)"}`,
              fontSize: "0.8rem",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: 8,
            }}
          >
            <div>STATUS: <strong style={{ color: integrity.healthy ? "#20D6A0" : "#F4B942" }}>{integrity.healthy ? "HEALTHY" : "ISSUES FOUND"}</strong></div>
            <div>DB FACES CHECKED: {integrity.db_faces_checked}</div>
            <div>QDRANT VECTORS CHECKED: {integrity.qdrant_vectors_checked}</div>
            <div>ORPHANED QDRANT VECTORS: <strong style={{ color: integrity.orphaned_qdrant_vectors > 0 ? "#FF5263" : "#20D6A0" }}>{integrity.orphaned_qdrant_vectors}</strong></div>
            <div>MISSING QDRANT VECTORS: <strong style={{ color: integrity.missing_qdrant_vectors > 0 ? "#FF5263" : "#20D6A0" }}>{integrity.missing_qdrant_vectors}</strong></div>
            <div>MISSING DISK FILES: <strong style={{ color: integrity.missing_disk_files > 0 ? "#FF5263" : "#20D6A0" }}>{integrity.missing_disk_files}</strong></div>
            <div>MISSING MEDIA FILES: <strong style={{ color: (integrity.missing_media_files ?? 0) > 0 ? "#FF5263" : "#20D6A0" }}>{integrity.missing_media_files ?? 0}</strong></div>
            <div>FACE COUNT MISMATCHES: <strong style={{ color: integrity.face_count_mismatches > 0 ? "#FF5263" : "#20D6A0" }}>{integrity.face_count_mismatches}</strong></div>
          </div>
        )}

        {rescanProgress && (rescanProgress.status !== "idle" || (rescanProgress.stale_count ?? 0) > 0) && (
          <div
            className="mono"
            style={{
              marginTop: 14,
              padding: "12px",
              borderRadius: 6,
              background: "rgba(37, 99, 235, 0.08)",
              border: "1px solid rgba(59, 130, 246, 0.35)",
              fontSize: "0.82rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
              <span>
                ACTIVE MODEL: <strong style={{ color: "#93C5FD" }}>{rescanProgress.model_version || "arcface"}</strong> •{" "}
                STALE VECTORS:{" "}
                <strong style={{ color: (rescanProgress.stale_count ?? 0) > 0 ? "#F4B942" : "#20D6A0" }}>
                  {rescanProgress.stale_count ?? 0}
                </strong>{" "}
                • STATUS:{" "}
                <strong style={{ color: rescanProgress.status === "completed" ? "#20D6A0" : "#60A5FA" }}>
                  {rescanProgress.status.toUpperCase()}
                </strong>
              </span>
              {rescanProgress.status !== "idle" && (
                <span>
                  {rescanProgress.processed} / {rescanProgress.total} faces (
                  {rescanProgress.total > 0 ? Math.round((rescanProgress.processed / rescanProgress.total) * 100) : 100}%) •{" "}
                  <span style={{ color: "#20D6A0" }}>{rescanProgress.updated} updated</span>
                  {rescanProgress.failed > 0 && (
                    <span style={{ color: "#FF5263" }}> • {rescanProgress.failed} failed</span>
                  )}
                </span>
              )}
            </div>
            {rescanProgress.status !== "idle" && (
              <div style={{ width: "100%", height: 8, borderRadius: 999, background: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
                <div
                  style={{
                    width: `${rescanProgress.total > 0 ? Math.round((rescanProgress.processed / rescanProgress.total) * 100) : 100}%`,
                    height: "100%",
                    background: rescanProgress.status === "completed" ? "#20D6A0" : "linear-gradient(90deg, #2563eb, #60a5fa)",
                    transition: "width 0.25s ease",
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* End-to-End Database Management & Automation */}
      <div className="card" style={{ borderColor: "rgba(37, 99, 235, 0.35)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0 }}>Database Management &amp; Automation</h3>
            <p style={{ margin: "4px 0 0", fontSize: "0.84rem", color: "var(--muted)" }}>
              PostgreSQL &amp; Qdrant table telemetry, transactional retention maintenance, and verified backups.
            </p>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button type="button" className="btn btn-secondary" onClick={() => void refreshDbManagement()}>
              Refresh DB Stats
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={runningMaint}
              onClick={async () => {
                setRunningMaint(true);
                try {
                  const res = await runDbMaintenance(userId, true);
                  setDbPreview(res.preview ?? null);
                  notify("Dry-run preview completed (no rows modified).", "info");
                } catch (err) {
                  notify((err as Error).message, "err");
                } finally {
                  setRunningMaint(false);
                }
              }}
            >
              Preview Maintenance (Dry Run)
            </button>
            <button
              type="button"
              className="btn"
              disabled={runningMaint}
              onClick={async () => {
                setRunningMaint(true);
                try {
                  const res = await runDbMaintenance(userId, false);
                  setDbPreview(null);
                  notify(`Maintenance completed in ${res.duration_ms}ms.`, "ok");
                  await refreshDbManagement();
                } catch (err) {
                  notify((err as Error).message, "err");
                } finally {
                  setRunningMaint(false);
                }
              }}
            >
              {runningMaint ? "Running..." : "Run Maintenance Now"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={cleaningEmpty}
              onClick={async () => {
                setCleaningEmpty(true);
                try {
                  const res = await cleanupUnnamedEmpty(userId);
                  notify(`Removed ${res.deleted} empty unnamed profile(s).`, "ok");
                  await refreshDbManagement();
                } catch (err) {
                  notify((err as Error).message, "err");
                } finally {
                  setCleaningEmpty(false);
                }
              }}
            >
              {cleaningEmpty ? "Cleaning..." : "Clean Empty Unnamed"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={creatingBackup}
              onClick={async () => {
                setCreatingBackup(true);
                try {
                  const res = await createDbBackup(userId);
                  notify(`Backup created & verified: ${res.backup.db_file}`, "ok");
                  await refreshDbManagement();
                } catch (err) {
                  notify((err as Error).message, "err");
                } finally {
                  setCreatingBackup(false);
                }
              }}
            >
              {creatingBackup ? "Backing up..." : "Create Backup Now"}
            </button>
          </div>
        </div>

        {(dbOverview?.automation.last_maintenance_error || dbOverview?.automation.last_backup_error) && (
          <div className="error-banner" style={{ marginBottom: 12, fontSize: "0.82rem" }}>
            {dbOverview.automation.last_maintenance_error && (
              <div>Last Maintenance Error: {dbOverview.automation.last_maintenance_error}</div>
            )}
            {dbOverview.automation.last_backup_error && (
              <div>Last Backup Error: {dbOverview.automation.last_backup_error}</div>
            )}
          </div>
        )}

        {dbPreview && (
          <div
            className="mono"
            style={{
              marginBottom: 12,
              padding: 10,
              borderRadius: 6,
              background: "var(--surface-alt)",
              border: "1px solid var(--border-strong)",
              fontSize: "0.78rem",
              display: "flex",
              flexWrap: "wrap",
              gap: 14,
            }}
          >
            <span>DRY-RUN PREVIEW:</span>
            <span>Jobs to prune: <strong>{dbPreview.jobs_to_prune ?? 0}</strong></span>
            <span>Sightings to prune: <strong>{dbPreview.sightings_to_prune ?? 0}</strong></span>
            <span>Expired sessions: <strong>{dbPreview.expired_sessions_to_prune ?? 0}</strong></span>
            <span>Audit logs to prune: <strong>{dbPreview.audit_to_prune ?? 0}</strong></span>
            <span>Missing faces: <strong>{dbPreview.missing_face_rows ?? 0}</strong></span>
            <span>Missing media: <strong>{dbPreview.missing_media_rows ?? 0}</strong></span>
          </div>
        )}

        {dbOverview && (
          <>
            <div
              className="mono"
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 16,
                padding: 10,
                borderRadius: 6,
                background: "var(--surface-alt)",
                border: "1px solid var(--border)",
                fontSize: "0.78rem",
                marginBottom: 12,
              }}
            >
              <span>PG: <strong>{dbOverview.postgres_version}</strong></span>
              <span>DB SIZE: <strong>{(dbOverview.database_size_bytes / (1024 * 1024)).toFixed(1)} MB</strong></span>
              <span>QDRANT ({dbOverview.qdrant.collection}): <strong>{dbOverview.qdrant.points_count ?? "?"}</strong></span>
              {dbOverview.disk_free_bytes != null && (
                <span>DISK FREE: <strong>{(dbOverview.disk_free_bytes / (1024 * 1024 * 1024)).toFixed(2)} GB</strong></span>
              )}
              <span>LAST MAINT: <strong>{dbOverview.automation.last_maintenance_at ? new Date(dbOverview.automation.last_maintenance_at).toLocaleString() : "Never"}</strong></span>
              <span>LAST BACKUP: <strong>{dbOverview.automation.last_backup_at ? new Date(dbOverview.automation.last_backup_at).toLocaleString() : "Never"}</strong></span>
            </div>

            <div style={{ overflowX: "auto", marginBottom: 14 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.8rem" }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)", color: "var(--muted)" }}>
                    <th style={{ padding: "6px 8px" }}>Table</th>
                    <th style={{ padding: "6px 8px" }}>Est. Rows</th>
                    <th style={{ padding: "6px 8px" }}>Total Size</th>
                    <th style={{ padding: "6px 8px" }}>Last Vacuum</th>
                  </tr>
                </thead>
                <tbody>
                  {dbOverview.tables.map((t) => (
                    <tr key={t.table_name} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td className="mono" style={{ padding: "6px 8px" }}>{t.table_name}</td>
                      <td className="mono" style={{ padding: "6px 8px" }}>{t.row_estimate.toLocaleString()}</td>
                      <td className="mono" style={{ padding: "6px 8px" }}>{t.size_pretty}</td>
                      <td className="mono" style={{ padding: "6px 8px", color: "var(--muted)" }}>
                        {t.last_vacuum ? t.last_vacuum.slice(0, 19) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {settings && (
          <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)", marginBottom: 14 }}>
            <h4 style={{ margin: "0 0 10px" }}>Automation &amp; Retention Policy</h4>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10, marginBottom: 10 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.82rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={Boolean(settings.auto_maintenance_enabled)}
                  onChange={(e) => setSettings({ ...settings, auto_maintenance_enabled: e.target.checked })}
                />
                Auto-Maintenance Enabled
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.82rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={settings.auto_backup_enabled ?? true}
                  onChange={(e) => setSettings({ ...settings, auto_backup_enabled: e.target.checked })}
                />
                Auto-Backup Enabled
              </label>
              <div>
                <label className="field-label">Maint. Interval (hrs)</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={168}
                  value={settings.maintenance_interval_hours ?? 12}
                  onChange={(e) => setSettings({ ...settings, maintenance_interval_hours: parseInt(e.target.value, 10) || 12 })}
                />
              </div>
              <div>
                <label className="field-label">Backup Interval (hrs)</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={168}
                  value={settings.backup_interval_hours ?? 24}
                  onChange={(e) => setSettings({ ...settings, backup_interval_hours: parseInt(e.target.value, 10) || 24 })}
                />
              </div>
              <div>
                <label className="field-label">Keep Backups</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={100}
                  value={settings.backup_keep_count ?? 14}
                  onChange={(e) => setSettings({ ...settings, backup_keep_count: parseInt(e.target.value, 10) || 14 })}
                />
              </div>
              <div>
                <label className="field-label">Jobs Retention (days)</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={3650}
                  value={settings.retention_jobs_days ?? 30}
                  onChange={(e) => setSettings({ ...settings, retention_jobs_days: parseInt(e.target.value, 10) || 30 })}
                />
              </div>
              <div>
                <label className="field-label">Sightings Retention (days)</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={3650}
                  value={settings.retention_sightings_days ?? 14}
                  onChange={(e) => setSettings({ ...settings, retention_sightings_days: parseInt(e.target.value, 10) || 14 })}
                />
              </div>
              <div>
                <label className="field-label">Audit Retention (0=forever)</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={3650}
                  value={settings.retention_audit_days ?? 365}
                  onChange={(e) => setSettings({ ...settings, retention_audit_days: parseInt(e.target.value, 10) || 0 })}
                />
              </div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}>
              <div style={{ flex: "1 1 280px" }}>
                <label className="field-label">Backup Directory (blank = storage_root/backups)</label>
                <input
                  className="input"
                  value={settings.backup_dir ?? ""}
                  onChange={(e) => setSettings({ ...settings, backup_dir: e.target.value })}
                  placeholder="/path/to/backups (optional)"
                />
              </div>
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  try {
                    const updated = await updateSettings(userId, settings);
                    setSettings(updated);
                    notify("Automation settings saved.", "ok");
                    await refreshDbManagement();
                  } catch (err) {
                    notify((err as Error).message, "err");
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {saving ? "Saving..." : "Save Automation Settings"}
              </button>
            </div>
          </div>
        )}

        <div>
          <h4 style={{ margin: "0 0 8px" }}>Backup History ({dbBackups.length})</h4>
          {dbBackups.length === 0 ? (
            <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>No database backups created yet.</div>
          ) : (
            <div style={{ display: "grid", gap: 6 }}>
              {dbBackups.map((b) => (
                <div
                  key={b.db_file}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: 6,
                    background: "var(--surface-alt)",
                    border: "1px solid var(--border)",
                    fontSize: "0.8rem",
                  }}
                >
                  <div className="mono">
                    <strong>{b.db_file}</strong>{" "}
                    <span style={{ color: "var(--muted)" }}>
                      · {(b.db_size_bytes / (1024 * 1024)).toFixed(2)} MB
                      {b.qdrant_file ? ` + Qdrant ${(b.qdrant_size_bytes / (1024 * 1024)).toFixed(2)} MB` : ""}
                      {" · "}PG {b.postgres_version}
                      {b.verified ? " · verified ✓" : ""}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: "4px 8px", fontSize: "0.75rem" }}
                      onClick={async () => {
                        const expected = `RESTORE FROM ${b.db_file}`;
                        const typed = window.prompt(`DANGER: This overwrites PostgreSQL data.\nType "${expected}" to confirm:`);
                        if (!typed) return;
                        try {
                          await restoreDbBackup(userId, b.db_file, typed);
                          notify(`Restored PostgreSQL from ${b.db_file}`, "ok");
                          await refreshDbManagement();
                        } catch (err) {
                          notify((err as Error).message, "err");
                        }
                      }}
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ padding: "4px 8px", fontSize: "0.75rem" }}
                      onClick={async () => {
                        try {
                          await deleteDbBackup(userId, b.db_file);
                          notify(`Deleted backup ${b.db_file}`, "info");
                          await refreshDbManagement();
                        } catch (err) {
                          notify((err as Error).message, "err");
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Admin Custom Profile Fields</h3>
        <p style={{ color: "var(--muted)", fontSize: "0.86rem", marginTop: 0 }}>
          Define custom metadata fields (e.g., <strong>Alias</strong>, <strong>Gang Affiliation</strong>, <strong>Case Priority</strong>) that appear as editable inputs on every Person Profile.
        </p>
        <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
          <input
            className="input"
            style={{ maxWidth: 280 }}
            value={newFieldName}
            onChange={(e) => setNewFieldName(e.target.value)}
            placeholder="New field name (e.g. Alias)"
          />
          <button
            type="button"
            className="btn"
            disabled={savingSchema || !newFieldName.trim()}
            onClick={() => {
              const name = newFieldName.trim();
              if (!name) return;
              if (customFieldsSchema.includes(name)) {
                notify("Field already exists", "err");
                return;
              }
              const next = [...customFieldsSchema, name];
              setSavingSchema(true);
              void setCustomFieldSchema(userId, next)
                .then((saved) => {
                  setCustomFieldsSchema(saved);
                  setNewFieldName("");
                  notify(`Added custom field "${name}"`, "ok");
                })
                .catch((err) => notify((err as Error).message, "err"))
                .finally(() => setSavingSchema(false));
            }}
          >
            + Add Field
          </button>
        </div>
        {customFieldsSchema.length === 0 ? (
          <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>No custom fields defined yet.</div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {customFieldsSchema.map((f) => (
              <span
                key={f}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 10px",
                  borderRadius: 4,
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  fontSize: "0.82rem",
                }}
              >
                {f}
                <button
                  type="button"
                  style={{
                    background: "transparent",
                    border: "none",
                    color: "#fca5a5",
                    cursor: "pointer",
                    fontWeight: 700,
                    padding: 0,
                  }}
                  onClick={() => {
                    const next = customFieldsSchema.filter((x) => x !== f);
                    setSavingSchema(true);
                    void setCustomFieldSchema(userId, next)
                      .then((saved) => {
                        setCustomFieldsSchema(saved);
                        notify(`Removed "${f}"`, "ok");
                      })
                      .catch((err) => notify((err as Error).message, "err"))
                      .finally(() => setSavingSchema(false));
                  }}
                  title="Remove field"
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="card" style={{ borderColor: "rgba(239, 68, 68, 0.45)" }}>
        <h3 style={{ marginTop: 0, color: "#fca5a5" }}>
          Danger Zone — Full Database &amp; Media Wipe
        </h3>
        <p style={{ color: "var(--muted)", fontSize: "0.88rem" }}>
          Permanently deletes <strong>all users, person profiles, detected face crops, uploaded images/videos, and Qdrant 512-D embeddings</strong> so the app starts completely fresh.
        </p>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
          <input
            className="input"
            style={{ maxWidth: 280 }}
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder="Type DELETE ALL DATA"
          />
          <button
            type="button"
            className="btn btn-danger"
            disabled={wiping || confirmText.trim() !== "DELETE ALL DATA"}
            onClick={() => void handleWipeAll()}
          >
            {wiping ? "Wiping Everything..." : "Wipe Full Database"}
          </button>
        </div>
      </div>
    </div>
  );
}

