import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { snapshot } from "../../engine/bands/test-fixtures";
import { OPEN_TO_ANYTHING } from "../../engine/templates/identity-tags";
import { placeIndex } from "../places/places";
import { summarizePassport, type StampRecord } from "../passport/passport";
import { loadMyTaste, openMyTaste, type MyTasteDeps } from "./my-taste";

// Neutral examples only (PLACE DATA RULE): JP, NL and a made-up code with no flag.
const PLACES = placeIndex([
  { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
  { iso2: "NL", display_name: "Netherlands", flag_emoji: "\u{1F1F3}\u{1F1F1}", alt_names: [] },
  { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] },
]);

const stamp = (dishId: string, placeCode: string | null): StampRecord => ({
  dishId,
  count: 1,
  firstEatenAt: "2026-12-01T12:00:00.000Z",
  lastEatenAt: "2026-12-02T12:00:00.000Z",
  placeCode,
  region: placeCode ? null : "Testland cuisine",
});

function deps(overrides: Partial<MyTasteDeps> = {}) {
  const events: { name: string; props: Record<string, unknown> }[] = [];
  let badge = false;
  const d: MyTasteDeps = {
    profile: async () => ({ displayName: "Maya", onboardingCompletedAt: "2026-12-01T00:00:00.000Z" }),
    homes: async () => ["XT", "JP"],
    latestSnapshot: async () => snapshot({ sour_ferment: { sweetSpot: 0.95 }, allium_pungent: { sweetSpot: 0.9 } }),
    passport: async () => summarizePassport([stamp("a", "JP"), stamp("b", "NL"), stamp("c", null)], PLACES),
    places: async () => PLACES,
    hasBadge: async () => badge,
    clearBadge: async () => {
      badge = false;
    },
    logEvent: async (_userId, name, props) => {
      events.push({ name, props });
    },
    ...overrides,
  };
  return {
    d,
    events,
    setBadge(on: boolean) {
      badge = on;
    },
    badge: () => badge,
  };
}

describe("loadMyTaste: the identity card (AC-05-01, AC-05-02)", () => {
  it("has the level, name, tags, counts from stamps, homes in order and the progress to the next level", async () => {
    const data = await loadMyTaste(deps().d, "u1");
    expect(data.displayName).toBe("Maya");
    // 2 places counted (JP, NL); the region-only stamp counts as a dish but not a place (AC-06-11).
    expect(data.nDishes).toBe(3);
    expect(data.nPlaces).toBe(2);
    expect(data.level).toEqual({ level: 2, name: "Taster" });
    expect(data.next).toEqual({ name: "Explorer", placesMissing: 2 });
    // Taster starts at 2 places, Explorer at 4: 0 of 2 done.
    expect(data.progress).toBe(0);
    expect(data.homes).toEqual([
      { iso2: "XT", displayName: "Testland", flag: null },
      { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
    ]);
    expect(data.tags).toEqual(["Pickle & tang", "Garlic first"]);
    expect(data.onboarded).toBe(true);
  });

  it("has no next level and no progress at the top level", async () => {
    const many = Array.from({ length: 16 }, (_, i) => `P${i}`);
    const places = placeIndex(many.map((iso2) => ({ iso2, display_name: iso2, flag_emoji: null, alt_names: [] })));
    const data = await loadMyTaste(
      deps({
        places: async () => places,
        passport: async () => summarizePassport(many.map((code) => stamp(code, code)), places),
        homes: async () => [],
      }).d,
      "u1",
    );
    expect(data.level).toEqual({ level: 6, name: "Cartographer" });
    expect(data.next).toBeNull();
    expect(data.progress).toBeNull();
  });

  it("gives the progress as the share of the way from this level to the next", async () => {
    const codes = ["JP", "NL", "XT"];
    const data = await loadMyTaste(
      deps({ passport: async () => summarizePassport(codes.map((c) => stamp(c, c)), PLACES) }).d,
      "u1",
    );
    expect(data.level.level).toBe(2);
    expect(data.progress).toBe(0.5);
  });

  it("shows 'Open to anything' when no dimension stands out", async () => {
    const data = await loadMyTaste(deps({ latestSnapshot: async () => snapshot() }).d, "u1");
    expect(data.tags).toEqual([OPEN_TO_ANYTHING]);
  });

  it("has no tags, no name and no homes for a new user without a snapshot", async () => {
    const data = await loadMyTaste(
      deps({
        profile: async () => ({ displayName: null, onboardingCompletedAt: null }),
        latestSnapshot: async () => null,
        homes: async () => [],
        passport: async () => summarizePassport([], PLACES),
      }).d,
      "u1",
    );
    expect(data).toMatchObject({ displayName: null, tags: [], homes: [], nDishes: 0, nPlaces: 0, onboarded: false });
    expect(data.level).toEqual({ level: 1, name: "Homebody" });
    expect(data.next).toEqual({ name: "Taster", placesMissing: 2 });
  });

  it("skips a home code the places table does not know (names come only from places, AC-06-12)", async () => {
    const data = await loadMyTaste(deps({ homes: async () => ["ZZ", "NL"] }).d, "u1");
    expect(data.homes.map((h) => h.iso2)).toEqual(["NL"]);
  });

  it("fails when a read fails, so the screen can show the error state (AC-05-25)", async () => {
    await expect(
      loadMyTaste(deps({ passport: () => Promise.reject(new Error("db down")) }).d, "u1"),
    ).rejects.toThrow("db down");
  });

  it("carries no email, user id or rules (AC-09-10)", async () => {
    const data = await loadMyTaste(deps().d, "user-123");
    const json = JSON.stringify(data);
    expect(json).not.toContain("user-123");
    expect(json).not.toContain("@");
  });
});

describe("openMyTaste: badge and my_taste_opened (AC-05-24)", () => {
  it("clears the badge and logs my_taste_opened with had_badge true", async () => {
    const t = deps();
    t.setBadge(true);
    await openMyTaste(t.d, "u1");
    expect(t.badge()).toBe(false);
    expect(t.events).toEqual([{ name: "my_taste_opened", props: { had_badge: true } }]);
  });

  it("logs had_badge false when there was no badge", async () => {
    const t = deps();
    const clearBadge = vi.fn(async () => {});
    await openMyTaste({ ...t.d, clearBadge }, "u1");
    expect(clearBadge).not.toHaveBeenCalled();
    expect(t.events).toEqual([{ name: "my_taste_opened", props: { had_badge: false } }]);
  });

  it("never throws: a failed badge write or event is only logged", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = deps({
      hasBadge: async () => true,
      clearBadge: () => Promise.reject(new Error("no")),
      logEvent: () => Promise.reject(new Error("no")),
    });
    await expect(openMyTaste(t.d, "u1")).resolves.toBeUndefined();
    error.mockRestore();
  });
});
