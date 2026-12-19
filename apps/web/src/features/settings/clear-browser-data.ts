/**
 * Removes everything this app keeps in the browser (AC-09-06), so after sign-out no user data stays readable on a
 * shared device: local and session storage (the My Taste copy, the Swipe tip flag), every Cache Storage cache and
 * every IndexedDB database. The auth cookies are cleared by the server's sign-out. Each part is best effort: one
 * missing or failing store never stops the others.
 */
export async function clearBrowserData(): Promise<void> {
  for (const storage of [() => window.localStorage, () => window.sessionStorage]) {
    try {
      storage().clear();
    } catch {
      // storage unavailable (private mode): nothing stored there
    }
  }

  try {
    if (typeof caches !== "undefined" && caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch {
    // Cache Storage unavailable
  }

  try {
    if (typeof indexedDB !== "undefined" && indexedDB && typeof indexedDB.databases === "function") {
      const dbs = await indexedDB.databases();
      for (const db of dbs) if (db.name) indexedDB.deleteDatabase(db.name);
    }
  } catch {
    // IndexedDB unavailable
  }
}
