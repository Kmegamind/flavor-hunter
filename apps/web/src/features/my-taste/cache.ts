import type { MyTasteView } from "./model";

/**
 * The browser's last good copy of My Taste (AC-05-25): when a load fails, the screen shows it read-only with
 * "Couldn't refresh". Keyed by an opaque per-user hash from the server, so one person's card is never shown to
 * another on a shared device. Storage failures (private mode, full quota) are ignored: the cache is a nicety.
 */
export const MY_TASTE_CACHE_KEY = "fh:my-taste:v1";

interface Stored {
  readonly owner: string;
  readonly data: MyTasteView;
}

export function saveMyTasteCache(owner: string, data: MyTasteView): void {
  try {
    window.localStorage.setItem(MY_TASTE_CACHE_KEY, JSON.stringify({ owner, data } satisfies Stored));
  } catch {
    // ignore
  }
}

export function readMyTasteCache(owner: string | null): MyTasteView | null {
  if (!owner) return null;
  try {
    const raw = window.localStorage.getItem(MY_TASTE_CACHE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Partial<Stored>;
    return stored.owner === owner && stored.data && typeof stored.data === "object" ? stored.data : null;
  } catch {
    return null;
  }
}
