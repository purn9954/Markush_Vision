import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { API_BASE } from "../api";
import { CommandPalette } from "./CommandPalette";

interface LayoutProps {
  userId: string;
  onUserIdChange: (next: string) => void;
}

function NavIcon({ path }: { path: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <path d={path} />
    </svg>
  );
}

export function Layout({ userId, onUserIdChange }: LayoutProps) {
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);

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

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const navGroups = [
    {
      label: "Overview",
      items: [
        { to: "/", end: true, title: "Dashboard", icon: "M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z" },
      ],
    },
    {
      label: "Intelligence Operations",
      items: [
        { to: "/add-face", title: "Ingest & Add Face", icon: "M12 5v14M5 12h14" },
        { to: "/match", title: "Face Match", icon: "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z" },
        { to: "/search", title: "Subject Search", icon: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35" },
      ],
    },
    {
      label: "Investigation",
      items: [
        { to: "/persons", title: "Person Profiles", icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" },
        { to: "/media", title: "Media Archive", icon: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5L5 21" },
        { to: "/history", title: "History", icon: "M12 8v4l3 3M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" },
      ],
    },
    {
      label: "System",
      items: [
        { to: "/settings", title: "Settings", icon: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.4 1.1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" },
        { to: "/about", title: "System Information", icon: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01" },
      ],
    },
  ];

  return (
    <div className="shell">
      <CommandPalette open={cmdOpen} userId={userId} onClose={() => setCmdOpen(false)} />

      {mobileOpen && (
        <div
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 35 }}
          onClick={() => setMobileOpen(false)}
        />
      )}

      <aside className={`sidebar ${collapsed ? "collapsed" : ""} ${mobileOpen ? "mobile-open" : ""}`}>
        <div className="brand">
          <div className="brand-left">
            <div className="brand-logo" aria-label="Markush Vision Logo">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </div>
            {!collapsed && (
              <div>
                <h1>Markush Vision</h1>
                <p>Forensic Biometrics</p>
              </div>
            )}
          </div>
          <button
            type="button"
            className="collapse-btn"
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? "»" : "«"}
          </button>
        </div>

        <nav className="nav-list" aria-label="Main navigation">
          {navGroups.map((group) => (
            <div key={group.label}>
              {!collapsed && <div className="nav-section-label">{group.label}</div>}
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={"end" in item ? item.end : false}
                  title={collapsed ? item.title : undefined}
                  onClick={() => setMobileOpen(false)}
                  className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
                >
                  <NavIcon path={item.icon} />
                  {!collapsed && <span>{item.title}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div
            style={{
              fontWeight: 600,
              color: "var(--text)",
              display: "flex",
              alignItems: "center",
              justifyContent: collapsed ? "center" : "flex-start",
            }}
            title={
              backendOnline === true
                ? "Rust Backend Online"
                : backendOnline === false
                ? "Rust Backend Offline"
                : "Checking API"
            }
          >
            <span
              className={`status-dot ${
                backendOnline === true ? "online" : backendOnline === false ? "offline" : ""
              }`}
              style={collapsed ? { marginRight: 0 } : undefined}
            />
            {!collapsed && (
              <span>
                {backendOnline === true
                  ? "Engine Online"
                  : backendOnline === false
                  ? "Engine Offline"
                  : "Checking..."}
              </span>
            )}
          </div>
          {!collapsed && (
            <div className="mono" style={{ fontSize: "0.66rem", marginTop: 4 }}>
              SCRFD · ArcFace · Qdrant
            </div>
          )}
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label="Toggle navigation menu"
            >
              ☰
            </button>
            <button
              type="button"
              className="cmd-trigger"
              onClick={() => setCmdOpen(true)}
              aria-label="Open command palette"
            >
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="11" cy="11" r="8" />
                  <path d="M21 21l-4.35-4.35" />
                </svg>
                <span>Search subjects, media, or jump...</span>
              </span>
              <span className="kbd">Ctrl+K</span>
            </button>
          </div>

          <div className="topbar-right">
            <span
              className={`status-pill ${
                backendOnline === true ? "online" : backendOnline === false ? "offline" : ""
              }`}
            >
              {backendOnline === true
                ? "● API READY"
                : backendOnline === false
                ? "● API OFFLINE"
                : "● CONNECTING"}
            </span>
            <div className="user-box">
              <label htmlFor="uid">Tenant</label>
              <input
                id="uid"
                value={userId}
                onChange={(e) => onUserIdChange(e.target.value)}
                placeholder="user_1"
              />
            </div>
          </div>
        </header>

        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
