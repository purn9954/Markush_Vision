import { FormEvent, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  RuntimeSettings,
  getSettings,
  resetAllData,
  updateSettings,
} from "../api";
import { useUi } from "../components/ToastContext";

export function SettingsPage({ userId }: { userId: string }) {
  const navigate = useNavigate();
  const { notify, setGlobalLoading } = useUi();

  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [wiping, setWiping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setGlobalLoading(true);
    getSettings(userId)
      .then(setSettings)
      .catch((e) => setError((e as Error).message))
      .finally(() => setGlobalLoading(false));
  }, [userId, setGlobalLoading]);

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
    <div>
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
            className="btn"
            style={{ background: "linear-gradient(135deg, #ef4444, #b91c1c)" }}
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

