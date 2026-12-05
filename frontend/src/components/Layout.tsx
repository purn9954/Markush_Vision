import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { API_BASE } from "../api";

interface LayoutProps {
  userId: string;
  onUserIdChange: (next: string) => void;
}

export function Layout({ userId, onUserIdChange }: LayoutProps) {
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      try {
        const res = await fetch(`${API_BASE}/ready`);
        if (mounted) setBackendOnline(res.ok);
      } catch {
        if (mounted) setBackendOnline(false);
      }
    };
    void check();
    const timer = setInterval(check, 10000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo" aria-label="Markush_Vision Logo">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </div>
          <div>
            <h1>Markush_Vision</h1>
            <p>SCRFD + ArcFace · Qdrant Search</p>
          </div>
        </div>

        <nav className="nav-list">
          <NavLink to="/" end className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
            <span>◈</span> Dashboard
          </NavLink>
          <NavLink
            to="/add-face"
            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
          >
            <span>＋</span> Add Face (Upload)
          </NavLink>
          <NavLink
            to="/match"
            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
          >
            <span>◎</span> Face Match
          </NavLink>
          <NavLink
            to="/search"
            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
          >
            <span>⌕</span> User Search
          </NavLink>
          <NavLink
            to="/persons"
            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
          >
            <span>▤</span> Person Data &amp; Past
          </NavLink>
          <NavLink
            to="/media"
            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
          >
            <span>◫</span> Media Gallery
          </NavLink>
          <NavLink
            to="/settings"
            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
          >
            <span>⚙</span> Settings &amp; Reset
          </NavLink>
          <NavLink
            to="/about"
            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
          >
            <span>ⓘ</span> About
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <div style={{ fontWeight: 600, color: "var(--text)", marginBottom: 4 }}>
            <span
              className={`status-dot ${
                backendOnline === true ? "online" : backendOnline === false ? "offline" : ""
              }`}
            />
            {backendOnline === true
              ? "Rust Backend Online"
              : backendOnline === false
              ? "Backend Offline"
              : "Checking API..."}
          </div>
          <div>PostgreSQL + Qdrant HNSW</div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div style={{ color: "var(--muted)", fontSize: "0.84rem" }}>
            Auto-profiled from images &amp; videos · Add human past details anytime
          </div>
          <div className="user-box">
            <label htmlFor="uid">X-User-Id:</label>
            <input
              id="uid"
              value={userId}
              onChange={(e) => onUserIdChange(e.target.value)}
              placeholder="user_1"
            />
          </div>
        </header>

        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
