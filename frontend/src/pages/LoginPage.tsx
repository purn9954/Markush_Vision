import { FormEvent, useEffect, useRef, useState } from "react";
import {
  AuthStatusResponse,
  issueFaceChallenge,
  loginWithFace,
  loginWithPassword,
} from "../api";

interface Props {
  status: AuthStatusResponse;
  onAuthenticated: () => void;
}

function triggerHaptic(pattern: number | number[]) {
  try {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore unsupported browsers
  }
}

export function LoginPage({ status, onAuthenticated }: Props) {
  const allowPassword = status.auth_mode !== "face_only" && status.has_password;
  const allowFace = status.auth_mode !== "password_only" && status.has_face_enrolled;

  const [tab, setTab] = useState<"password" | "face">(
    allowFace && status.auth_mode === "face_only" ? "face" : "password"
  );
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [verifiedSuccess, setVerifiedSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preauthToken, setPreauthToken] = useState<string | null>(null);
  const [stepBanner, setStepBanner] = useState<string | null>(null);

  // Face Liveness Scan State
  const [cameraActive, setCameraActive] = useState(false);
  const [challengeInstruction, setChallengeInstruction] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<number>(0);
  const [scanningFace, setScanningFace] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  const completeWithSuccessState = () => {
    triggerHaptic([16, 28, 28]);
    setVerifiedSuccess(true);
    window.setTimeout(() => {
      onAuthenticated();
    }, 420);
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError("Enter your Admin password.");
      triggerHaptic(35);
      return;
    }
    setSubmitting(true);
    setError(null);
    triggerHaptic(12);
    try {
      const res = await loginWithPassword(password, preauthToken);
      if (res.authenticated) {
        completeWithSuccessState();
        return;
      }
      if (res.requires_second_factor === "face" && res.preauth_token) {
        triggerHaptic(18);
        setPreauthToken(res.preauth_token);
        setPassword("");
        setStepBanner("Factor 1 verified (Password). Complete Admin Face Scan (2/2).");
        setTab("face");
      }
    } catch (err) {
      triggerHaptic(45);
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const startFaceVerification = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera API requires HTTPS or localhost.");
      triggerHaptic(45);
      return;
    }
    setError(null);
    setScanProgress(6);
    setScanningFace(true);
    triggerHaptic(12);
    try {
      const challenge = await issueFaceChallenge();
      setChallengeInstruction(challenge.instruction);
      setScanProgress(15);

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);

      await new Promise((r) => setTimeout(r, 250));
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }

      await new Promise((r) => setTimeout(r, 700));
      const frames: Blob[] = [];
      for (let i = 0; i < 3; i += 1) {
        const video = videoRef.current;
        if (!video || video.videoWidth === 0) {
          throw new Error("Camera feed not ready.");
        }
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const blob: Blob | null = await new Promise((resolve) =>
            canvas.toBlob((b) => resolve(b), "image/jpeg", 0.9)
          );
          if (blob) frames.push(blob);
        }
        setScanProgress(25 + Math.round(((i + 1) / 3) * 55));
        if (i < 2) {
          await new Promise((r) => setTimeout(r, 550));
        }
      }

      stopCamera();
      setScanProgress(92);
      const res = await loginWithFace(challenge.challenge_id, frames, preauthToken);
      setScanProgress(100);

      if (res.authenticated) {
        completeWithSuccessState();
        return;
      }
      if (res.requires_second_factor === "password" && res.preauth_token) {
        triggerHaptic(18);
        setPreauthToken(res.preauth_token);
        setStepBanner("Factor 1 verified (Admin Face). Enter Admin password (2/2).");
        setTab("password");
      }
    } catch (err) {
      stopCamera();
      triggerHaptic(45);
      setError((err as Error).message);
    } finally {
      setScanningFace(false);
    }
  };

  const modeLabel =
    status.auth_mode === "password_only"
      ? "PASSWORD ONLY"
      : status.auth_mode === "face_only"
      ? "FACE SCAN ONLY"
      : status.auth_mode === "face_and_password"
      ? "2FA: FACE + PASSWORD"
      : "FACE OR PASSWORD";

  return (
    <div className="auth-shell archive-scope">
      {/* Desktop Left Intelligence Panel */}
      <section className="auth-visual" aria-hidden="true">
        <div className="auth-brand-row">
          <div className="auth-brand-mark">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: "1rem", letterSpacing: "0.06em", textTransform: "uppercase" }}>
              Markush Vision
            </div>
            <div className="mono" style={{ fontSize: "0.7rem", color: "var(--muted)" }}>
              FORENSIC BIOMETRICS &amp; CASE INTELLIGENCE
            </div>
          </div>
        </div>

        <div className="auth-reticle-stage">
          <div className={`auth-biometric-frame${scanningFace ? " anim-auth-ring" : ""}`}>
            <div className="scanner-grid-overlay" />
            <div className="scanner-laser" />
            <span className="auth-corner tl" />
            <span className="auth-corner tr" />
            <span className="auth-corner bl" />
            <span className="auth-corner br" />
            <svg width="82" height="92" viewBox="0 0 86 96" fill="none" stroke="rgba(0, 200, 255, 0.72)" strokeWidth="1.4">
              <path d="M20 34 C20 14, 66 14, 66 34 L66 54 C66 74, 52 84, 43 84 C34 84, 20 74, 20 54 Z" />
              <circle cx="33" cy="42" r="2.2" fill="#00C8FF" />
              <circle cx="53" cy="42" r="2.2" fill="#00C8FF" />
              <circle cx="43" cy="54" r="2" fill="#20D6A0" />
              <line x1="34" y1="67" x2="52" y2="67" stroke="#20D6A0" strokeDasharray="3 2" />
            </svg>
          </div>
          <div style={{ textAlign: "center" }}>
            <div className="mono" style={{ fontSize: "0.74rem", color: "#00C8FF", fontWeight: 700 }}>
              PROTECTED WORKSTATION GATE
            </div>
            <div style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: 4, lineHeight: 1.45 }}>
              Backend-enforced session gate across all APIs, vectors, and stored media.
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          <span className="badge completed">SESSION GUARD ACTIVE</span>
          <span className="badge">SCRFD · ARCFACE 512-D</span>
          <span className="badge">RATE LIMIT: 5 / 60s</span>
        </div>
      </section>

      {/* Right / Mobile-Native Compact Secure Terminal */}
      <section className="auth-panel-wrap">
        {/* Minimal Mobile-Native Header + Centered Biometric Identity Animation */}
        <div className="auth-mobile-header">
          <div className="auth-brand-row">
            <div className="auth-brand-mark" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: "0.94rem", letterSpacing: "0.06em", textTransform: "uppercase" }}>
                Markush Vision
              </div>
              <div className="mono" style={{ fontSize: "0.66rem", color: "var(--muted)" }}>
                SECURE ACCESS TERMINAL
              </div>
            </div>
          </div>

          <div className="auth-mobile-reticle" aria-hidden="true">
            <div className="scanner-grid-overlay" />
            <div className="scanner-laser" />
            <svg width="42" height="48" viewBox="0 0 86 96" fill="none" stroke="rgba(0, 200, 255, 0.8)" strokeWidth="1.8">
              <path d="M20 34 C20 14, 66 14, 66 34 L66 54 C66 74, 52 84, 43 84 C34 84, 20 74, 20 54 Z" />
              <circle cx="33" cy="42" r="2.5" fill="#00C8FF" />
              <circle cx="53" cy="42" r="2.5" fill="#00C8FF" />
              <circle cx="43" cy="54" r="2.2" fill="#20D6A0" />
            </svg>
          </div>
        </div>

        <div className={`auth-card ${verifiedSuccess ? "verified" : ""}`}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
            <div>
              <div className="mono" style={{ fontSize: "0.68rem", color: "#00C8FF", letterSpacing: "0.08em" }}>
                IDENTITY VERIFICATION
              </div>
              <h1 style={{ margin: "3px 0 0", fontSize: "1.25rem", color: "var(--text)" }}>
                {verifiedSuccess ? "Access Granted" : "Unlock System"}
              </h1>
            </div>
            <span className={`badge ${verifiedSuccess ? "completed" : "processing"}`}>
              {verifiedSuccess ? "VERIFIED" : modeLabel}
            </span>
          </div>

          <div
            style={{
              background: "var(--bg-elevated)",
              border: "1px solid var(--border)",
              borderRadius: "4px",
              padding: "8px 11px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              fontSize: "0.8rem",
            }}
          >
            <span style={{ color: "var(--muted)" }}>
              Admin: <strong style={{ color: "var(--text)" }}>{status.admin_name}</strong>
            </span>
            <span className="mono" style={{ fontSize: "0.68rem", color: status.has_face_enrolled ? "#20D6A0" : "#F4B942" }}>
              {status.has_face_enrolled ? "FACE READY" : "PASSWORD"}
            </span>
          </div>

          {verifiedSuccess ? (
            <div className="ok-banner" style={{ marginBottom: 0, textAlign: "center", fontWeight: 600 }}>
              ✓ Session confirmed by server. Loading workstation...
            </div>
          ) : (
            <>
              {stepBanner && (
                <div className="ok-banner" style={{ marginBottom: 0, fontSize: "0.8rem" }}>
                  {stepBanner}
                </div>
              )}

              {error && (
                <div className="error-banner" role="alert" style={{ marginBottom: 0 }}>
                  {error}
                </div>
              )}

              {allowPassword && allowFace && (
                <div className="auth-mode-tabs" role="tablist" aria-label="Authentication method">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "password"}
                    className={`auth-mode-tab ${tab === "password" ? "active" : ""}`}
                    onClick={() => {
                      stopCamera();
                      triggerHaptic(8);
                      setTab("password");
                    }}
                  >
                    PASSWORD
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "face"}
                    className={`auth-mode-tab ${tab === "face" ? "active" : ""}`}
                    onClick={() => {
                      triggerHaptic(8);
                      setTab("face");
                    }}
                  >
                    FACE SCAN
                  </button>
                </div>
              )}

              {tab === "password" && allowPassword && (
                <form
                  key="tab-password"
                  className="auth-tab-panel"
                  onSubmit={(e) => void handlePasswordSubmit(e)}
                  style={{ display: "flex", flexDirection: "column", gap: "12px" }}
                >
                  <div>
                    <label className="field-label" htmlFor="admin-password-input">
                      Admin Password
                    </label>
                    <div style={{ display: "flex", gap: "8px" }}>
                      <input
                        id="admin-password-input"
                        className="input"
                        type={showPw ? "text" : "password"}
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter Admin password"
                        autoFocus
                      />
                      <button
                        type="button"
                        className="btn btn-secondary"
                        aria-label={showPw ? "Hide password" : "Show password"}
                        style={{ flexShrink: 0, padding: "6px 11px", fontSize: "0.75rem" }}
                        onClick={() => setShowPw((v) => !v)}
                      >
                        {showPw ? "Hide" : "Show"}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="btn"
                    disabled={submitting}
                    style={{ width: "100%", justifyContent: "center", minHeight: "42px" }}
                  >
                    {submitting ? "Verifying with Server..." : "Unlock Workstation"}
                  </button>
                  {submitting && <div className="anim-progress-strip" style={{ marginTop: "8px" }} />}
                </form>
              )}

              {tab === "face" && allowFace && (
                <div
                  key="tab-face"
                  className="auth-tab-panel"
                  style={{ display: "flex", flexDirection: "column", gap: "12px" }}
                >
                  {challengeInstruction && (
                    <div
                      style={{
                        padding: "9px 11px",
                        borderRadius: "4px",
                        border: "1px solid var(--accent-border)",
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                        fontSize: "0.79rem",
                        fontWeight: 600,
                      }}
                    >
                      Liveness Prompt: {challengeInstruction}
                    </div>
                  )}

                  {cameraActive && (
                    <div className="auth-camera-box">
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        style={{ width: "100%", maxHeight: "230px", display: "block" }}
                      />
                      <div className="scanner-grid-overlay" />
                      <div className="scanner-laser" />
                      <span className="auth-corner tl" />
                      <span className="auth-corner tr" />
                      <span className="auth-corner bl" />
                      <span className="auth-corner br" />
                    </div>
                  )}

                  {scanningFace && (
                    <div>
                      <div className="mono" style={{ display: "flex", justifyContent: "space-between", fontSize: "0.72rem", color: "var(--accent)", marginBottom: 5 }}>
                        <span>LIVENESS &amp; ARCFACE MATCH</span>
                        <span>{scanProgress}%</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${scanProgress}%` }} />
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn"
                    disabled={scanningFace}
                    onClick={() => void startFaceVerification()}
                    style={{ width: "100%", justifyContent: "center", minHeight: "42px" }}
                  >
                    {scanningFace ? "Scanning Face & Liveness..." : "Start Admin Face Scan"}
                  </button>
                  <div
                    className="mono"
                    style={{ fontSize: "0.68rem", color: "var(--muted)", textAlign: "center" }}
                    title="Admin face login requires cosine similarity >= 0.60 using AdaFace 512-D embeddings."
                  >
                    Live multi-frame verification + &ge; 60% AdaFace threshold.
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="auth-footer-status">
          HttpOnly Session Cookie · Backend-Enforced Access Control
        </div>
      </section>
    </div>
  );
}
