export const MAX_PINNED_PROFILES = 6;

function storageKey(userId: string): string {
  return `markush_pinned_profiles_${userId || "user_1"}`;
}

export function getPinnedProfileIds(userId: string): string[] {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim() && !unique.includes(item)) {
        unique.push(item);
        if (unique.length >= MAX_PINNED_PROFILES) break;
      }
    }
    return unique;
  } catch {
    return [];
  }
}

export function savePinnedProfileIds(userId: string, ids: string[]): string[] {
  const unique = Array.from(new Set(ids.filter((id) => typeof id === "string" && id.trim()))).slice(
    0,
    MAX_PINNED_PROFILES
  );
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(unique));
  } catch {
    // ignore storage quota errors
  }
  return unique;
}

export function isProfilePinned(userId: string, personId: string): boolean {
  return getPinnedProfileIds(userId).includes(personId);
}

export function pinProfile(
  userId: string,
  personId: string
): { ok: boolean; ids: string[]; error?: string } {
  const current = getPinnedProfileIds(userId);
  if (current.includes(personId)) {
    return { ok: true, ids: current };
  }
  if (current.length >= MAX_PINNED_PROFILES) {
    return {
      ok: false,
      ids: current,
      error: `Maximum ${MAX_PINNED_PROFILES} pinned profiles allowed. Unpin one first.`,
    };
  }
  const next = savePinnedProfileIds(userId, [...current, personId]);
  return { ok: true, ids: next };
}

export function unpinProfile(userId: string, personId: string): string[] {
  const current = getPinnedProfileIds(userId);
  return savePinnedProfileIds(
    userId,
    current.filter((id) => id !== personId)
  );
}

