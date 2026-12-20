// @vitest-environment jsdom
/**
 * Issue #92, AC-09-06: after sign-out no user data remains readable in the browser. clearBrowserData empties local
 * and session storage (the My Taste copy, the Swipe tip flag), every Cache Storage cache and every IndexedDB database,
 * and keeps going when one of them is missing or fails.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { MY_TASTE_CACHE_KEY } from "../my-taste/cache";
import { clearBrowserData } from "./clear-browser-data";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("clearBrowserData (AC-09-06)", () => {
  it("empties local and session storage, Cache Storage and IndexedDB", async () => {
    localStorage.setItem(MY_TASTE_CACHE_KEY, JSON.stringify({ owner: "x", data: {} }));
    localStorage.setItem("fh:swipe-tip-seen", "1");
    sessionStorage.setItem("fh:anything", "1");
    const deleted: string[] = [];
    const deletedDbs: string[] = [];
    vi.stubGlobal("caches", {
      keys: async () => ["next-data", "images"],
      delete: async (key: string) => (deleted.push(key), true),
    });
    vi.stubGlobal("indexedDB", {
      databases: async () => [{ name: "fh-db" }, { name: undefined }],
      deleteDatabase: (name: string) => (deletedDbs.push(name), {}),
    });

    await clearBrowserData();

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(deleted).toEqual(["next-data", "images"]);
    expect(deletedDbs).toEqual(["fh-db"]);
  });

  it("still clears storage when Cache Storage and IndexedDB are missing or fail", async () => {
    localStorage.setItem(MY_TASTE_CACHE_KEY, "x");
    vi.stubGlobal("caches", undefined);
    vi.stubGlobal("indexedDB", {
      databases: async () => {
        throw new Error("blocked");
      },
    });
    await expect(clearBrowserData()).resolves.toBeUndefined();
    expect(localStorage.length).toBe(0);
  });
});
