import { SearchFaceResult } from "../api";

export interface SavedMatchHistoryItem {
  id: string;
  userId: string;
  savedAt: string;
  filename: string;
  mediaType: "image" | "video";
  framesAnalyzed?: number;
  /** Persistent compressed JPEG data URL (so it survives page reloads). */
  imageDataUrl: string | null;
  faces: SearchFaceResult[];
}

export interface SearchHistoryItem {
  id: string;
  userId: string;
  query: string;
  searchedAt: string;
  resultCount: number;
  topNames: string[];
}

const matchKey = (userId: string) => `markush_match_history_${userId}`;
const searchKey = (userId: string) => `markush_search_history_${userId}`;

export function loadMatchHistory(userId: string): SavedMatchHistoryItem[] {
  try {
    const raw = localStorage.getItem(matchKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveMatchHistoryItem(
  userId: string,
  item: SavedMatchHistoryItem
): SavedMatchHistoryItem[] {
  const existing = loadMatchHistory(userId).filter((x) => x.id !== item.id);
  const next = [item, ...existing].slice(0, 40);
  try {
    localStorage.setItem(matchKey(userId), JSON.stringify(next));
  } catch {
    // If quota is tight, trim older entries and retry once
    const trimmed = next.slice(0, 15);
    localStorage.setItem(matchKey(userId), JSON.stringify(trimmed));
    return trimmed;
  }
  return next;
}

export function deleteMatchHistoryItem(userId: string, id: string): SavedMatchHistoryItem[] {
  const next = loadMatchHistory(userId).filter((x) => x.id !== id);
  localStorage.setItem(matchKey(userId), JSON.stringify(next));
  return next;
}

export function clearMatchHistory(userId: string): void {
  localStorage.removeItem(matchKey(userId));
}

export function loadSearchHistory(userId: string): SearchHistoryItem[] {
  try {
    const raw = localStorage.getItem(searchKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordSearchHistory(
  userId: string,
  query: string,
  resultCount: number,
  topNames: string[]
): SearchHistoryItem[] {
  const clean = query.trim();
  if (!clean) return loadSearchHistory(userId);
  const existing = loadSearchHistory(userId).filter(
    (x) => x.query.toLowerCase() !== clean.toLowerCase()
  );
  const entry: SearchHistoryItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    userId,
    query: clean,
    searchedAt: new Date().toISOString(),
    resultCount,
    topNames: topNames.slice(0, 4),
  };
  const next = [entry, ...existing].slice(0, 50);
  try {
    localStorage.setItem(searchKey(userId), JSON.stringify(next));
  } catch {
    try {
      const trimmed = next.slice(0, 15);
      localStorage.setItem(searchKey(userId), JSON.stringify(trimmed));
      return trimmed;
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

export function deleteSearchHistoryItem(userId: string, id: string): SearchHistoryItem[] {
  const next = loadSearchHistory(userId).filter((x) => x.id !== id);
  localStorage.setItem(searchKey(userId), JSON.stringify(next));
  return next;
}

export function clearSearchHistory(userId: string): void {
  localStorage.removeItem(searchKey(userId));
}

/**
 * Compresses an image URL (blob: or data:) into a compact JPEG data URL (max 720px)
 * so saved match history survives browser reloads without exceeding localStorage quota.
 */
export async function imageUrlToCompactDataUrl(
  src: string
): Promise<{ dataUrl: string; scale: number } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const maxDim = 720;
        const origW = img.naturalWidth || 1;
        const origH = img.naturalHeight || 1;
        let w = origW;
        let h = origH;
        if (w > maxDim || h > maxDim) {
          const ratio = Math.min(maxDim / w, maxDim / h);
          w = Math.max(1, Math.round(w * ratio));
          h = Math.max(1, Math.round(h * ratio));
        }
        const scale = w / origW;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve({ dataUrl: canvas.toDataURL("image/jpeg", 0.78), scale });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
