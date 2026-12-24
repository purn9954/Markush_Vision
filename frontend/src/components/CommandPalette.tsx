import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MediaRecord, PersonRecord, listMedia, listPersons } from "../api";

interface CommandPaletteProps {
  open: boolean;
  userId: string;
  onClose: () => void;
}

interface PaletteEntry {
  id: string;
  group: "Navigation" | "Subjects" | "Media";
  label: string;
  meta: string;
  to: string;
}

const NAV_ENTRIES: PaletteEntry[] = [
  { id: "nav-dash", group: "Navigation", label: "Dashboard", meta: "/", to: "/" },
  { id: "nav-add", group: "Navigation", label: "Ingest & Add Face", meta: "/add-face", to: "/add-face" },
  { id: "nav-match", group: "Navigation", label: "Face Match (Images & Videos)", meta: "/match", to: "/match" },
  { id: "nav-search", group: "Navigation", label: "Subject Search", meta: "/search", to: "/search" },
  { id: "nav-persons", group: "Navigation", label: "Person Profiles", meta: "/persons", to: "/persons" },
  { id: "nav-new", group: "Navigation", label: "Create Person Dossier", meta: "/persons/new", to: "/persons/new" },
  { id: "nav-media", group: "Navigation", label: "Media Archive", meta: "/media", to: "/media" },
  { id: "nav-compare", group: "Navigation", label: "1:1 Face Verification", meta: "/compare", to: "/compare" },
  { id: "nav-investigations", group: "Navigation", label: "Investigations", meta: "/investigations", to: "/investigations" },
  { id: "nav-history", group: "Navigation", label: "Investigation History", meta: "/history", to: "/history" },
  { id: "nav-jobs", group: "Navigation", label: "Background Jobs & Sync Manager", meta: "/jobs", to: "/jobs" },
  { id: "nav-settings", group: "Navigation", label: "Settings & Reset", meta: "/settings", to: "/settings" },
  { id: "nav-about", group: "Navigation", label: "System Information", meta: "/about", to: "/about" },
];

export function CommandPalette({ open, userId, onClose }: CommandPaletteProps) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [persons, setPersons] = useState<PersonRecord[]>([]);
  const [media, setMedia] = useState<MediaRecord[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIdx(0);
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const [p, m] = await Promise.all([
          listPersons(userId, query.trim() || undefined, 6, 0),
          listMedia(userId, { limit: 6, offset: 0 }),
        ]);
        if (!cancelled) {
          setPersons(p);
          setMedia(m);
        }
      } catch {
        // Keep navigation entries available even if API is offline
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, userId, query]);

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const navFiltered = q
      ? NAV_ENTRIES.filter(
          (n) => n.label.toLowerCase().includes(q) || n.meta.toLowerCase().includes(q)
        )
      : NAV_ENTRIES;

    const personEntries: PaletteEntry[] = persons.map((p) => ({
      id: `person-${p.id}`,
      group: "Subjects",
      label: p.name || "Unnamed Subject",
      meta: p.occupation || p.location || `${p.face_count} face(s)`,
      to: `/persons/${p.id}`,
    }));

    const mediaFiltered = q
      ? media.filter((m) => m.original_filename.toLowerCase().includes(q))
      : media.slice(0, 4);

    const mediaEntries: PaletteEntry[] = mediaFiltered.map((m) => ({
      id: `media-${m.id}`,
      group: "Media",
      label: m.original_filename,
      meta: `${m.media_type.toUpperCase()} · ${m.status.toUpperCase()} · ${m.faces_detected} face(s)`,
      to: "/media",
    }));

    return [...navFiltered, ...personEntries, ...mediaEntries];
  }, [query, persons, media]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [entries.length]);

  if (!open) return null;

  function activate(entry: PaletteEntry) {
    navigate(entry.to);
    onClose();
  }

  return (
    <div className="cmd-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Command Palette">
      <div className="cmd-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-input-row">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2">
            <circle cx="11" cy="11" r="8" />
            <path d="M21 21l-4.35-4.35" />
          </svg>
          <input
            ref={inputRef}
            className="cmd-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to page, search subjects, or inspect media..."
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(entries.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && entries[selectedIdx]) {
                e.preventDefault();
                activate(entries[selectedIdx]);
              }
            }}
          />
          <span className="kbd">ESC</span>
        </div>

        <div className="cmd-results">
          {entries.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--muted)", fontSize: "0.84rem" }}>
              No matching commands, subjects, or media.
            </div>
          ) : (
            entries.map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                className={`cmd-item ${idx === selectedIdx ? "selected" : ""}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => activate(entry)}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <span className="tag" style={{ minWidth: 74, textAlign: "center" }}>
                    {entry.group}
                  </span>
                  <span style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {entry.label}
                  </span>
                </div>
                <span className="mono" style={{ fontSize: "0.72rem", color: "var(--muted)", flexShrink: 0 }}>
                  {entry.meta}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

