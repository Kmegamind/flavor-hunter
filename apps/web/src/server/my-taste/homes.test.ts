/**
 * Issue #288: editing home countries on the server (docs/features/05-my-taste.md AC-05-32 to AC-05-35, AC-05-38, the
 * `homes_changed` event row; 12 AC-12-01). Written before the code (test writer, issue #288).
 *
 * Interface these tests expect from src/server/my-taste/homes.ts:
 *   saveMyHomes(store: MyHomesStore, events: EventStore, userId, raw: unknown): Promise<SaveMyHomesResult>
 *     raw = { homes: string[] (ISO codes, the whole new order), action: "add" | "remove" | "undo" | "reorder" }
 *     SaveMyHomesResult = { ok: true; homes: string[] } | { ok: false; errorCode: "invalid_input" | "save_failed" }
 *     MyHomesStore = Pick<OnboardingStore, "getHomes" | "saveHomes"> (user_homes only, AC-05-35)
 *   loadMyHomes(deps: { homes(userId): Promise<string[]>; places(): Promise<PlaceIndex> }, userId)
 *     : Promise<{ iso2: string; displayName: string; flag: string | null; position: number }[]>
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppEventRow, EventStore } from "../events/log-event";
import { placeIndex, type PlaceIndex } from "../places/places";
import { loadMyHomes, parseSaveMyHomes, saveMyHomes } from "./homes";

const USER = "00000000-0000-4000-a000-000000000288";

const PLACES = placeIndex([
  { iso2: "JP", display_name: "Testland Override", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
  { iso2: "MX", display_name: "Mexico", flag_emoji: "\u{1F1F2}\u{1F1FD}", alt_names: [] },
  { iso2: "XT", display_name: "Flagless Testland", flag_emoji: null, alt_names: [] },
]);

/**
 * An in-memory user_homes store. Any method other than getHomes / saveHomes throws and is recorded, so a save that
 * touches another table or column fails the test (AC-05-35, AC-05-37: no answer, list row, signal, favourite, meal,
 * stamp or snapshot is written).
 */
function fakeStore(initial: string[] = [], { failSave = false } = {}) {
  let homes = [...initial];
  const saves: string[][] = [];
  const otherCalls: string[] = [];
  const base = {
    async getHomes() {
      return [...homes];
    },
    async saveHomes(_userId: string, next: readonly string[]) {
      if (failSave) throw new Error("db down");
      saves.push([...next]);
      homes = [...next];
    },
  };
  const store = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (typeof prop === "string" && prop !== "then") {
        otherCalls.push(prop);
        return () => {
          throw new Error(`homes save touched ${prop}`);
        };
      }
      return undefined;
    },
  });
  return { store, saves, otherCalls, current: () => homes };
}

/**
 * Round 2 (AC-05-32, AC-05-35 rewritten 2026-12-27): the save checks every code against the places table, so it takes
 * the places index as a fifth argument: saveMyHomes(store, events, userId, raw, places: () => Promise<PlaceIndex>).
 * parseSaveMyHomes(raw, places: PlaceIndex) refuses a code the index lacks. Every existing call goes through `save`.
 */
const PLACES_DEP = async () => PLACES;
// The expected signatures, written as casts so the build still type-checks before the code has them.
const saveWithPlaces = saveMyHomes as unknown as (
  store: never,
  events: EventStore,
  userId: string,
  raw: unknown,
  places: () => Promise<PlaceIndex>,
) => ReturnType<typeof saveMyHomes>;
const parseWithPlaces = parseSaveMyHomes as unknown as (
  raw: unknown,
  places: PlaceIndex,
) => ReturnType<typeof parseSaveMyHomes>;
function save(store: unknown, events: EventStore, userId: string, raw: unknown) {
  return saveWithPlaces(store as never, events, userId, raw, PLACES_DEP);
}

function fakeEvents(fail = false) {
  const rows: AppEventRow[] = [];
  const events: EventStore = {
    async lastEvent() {
      return null;
    },
    async insert(row) {
      if (fail) throw new Error("events down");
      rows.push(row);
    },
  };
  return { events, rows };
}

describe("saveMyHomes (AC-05-32 to AC-05-35)", () => {
  it("add: stores the new home as the last one, in user_homes only", async () => {
    const { store, saves, otherCalls } = fakeStore(["JP"]);
    const { events } = fakeEvents();
    const r = await save(store as never, events, USER, { homes: ["JP", "MX"], action: "add" });
    expect(r).toEqual({ ok: true, homes: ["JP", "MX"] });
    expect(saves).toEqual([["JP", "MX"]]);
    expect(otherCalls).toEqual([]);
  });

  it("remove, also of the last home: stores the remaining list (empty is allowed, AC-05-33)", async () => {
    const one = fakeStore(["JP", "MX", "XT"]);
    expect(await save(one.store as never, fakeEvents().events, USER, { homes: ["JP", "XT"], action: "remove" }))
      .toEqual({ ok: true, homes: ["JP", "XT"] });
    const last = fakeStore(["JP"]);
    expect(await save(last.store as never, fakeEvents().events, USER, { homes: [], action: "remove" })).toEqual({
      ok: true,
      homes: [],
    });
    expect(last.current()).toEqual([]);
  });

  it("undo and reorder store the whole order as sent (AC-05-33, AC-05-34)", async () => {
    const s = fakeStore(["JP", "XT"]);
    await save(s.store as never, fakeEvents().events, USER, { homes: ["JP", "MX", "XT"], action: "undo" });
    await save(s.store as never, fakeEvents().events, USER, { homes: ["XT", "JP", "MX"], action: "reorder" });
    expect(s.saves).toEqual([
      ["JP", "MX", "XT"],
      ["XT", "JP", "MX"],
    ]);
  });

  it("never stores a place twice: a list with a repeated code is rejected and nothing is written (AC-05-32)", async () => {
    const s = fakeStore(["JP"]);
    const r = await save(s.store as never, fakeEvents().events, USER, { homes: ["JP", "JP"], action: "add" });
    expect(r).toEqual({ ok: false, errorCode: "invalid_input" });
    expect(s.saves).toEqual([]);
  });

  it.each([
    ["not an object", "JP"],
    ["homes not a list", { homes: "JP", action: "add" }],
    ["a code that is not ISO alpha-2", { homes: ["jpn"], action: "add" }],
    ["an unknown action", { homes: ["JP"], action: "replace" }],
    ["no action", { homes: ["JP"] }],
  ])("rejects bad input (%s) without writing", async (_what, raw) => {
    const s = fakeStore(["JP"]);
    expect(await save(s.store as never, fakeEvents().events, USER, raw)).toEqual({
      ok: false,
      errorCode: "invalid_input",
    });
    expect(s.saves).toEqual([]);
  });

  it("a failed write answers save_failed, so the screen reverts and shows its inline error (AC-05-35)", async () => {
    const s = fakeStore(["JP"], { failSave: true });
    const { events, rows } = fakeEvents();
    expect(await save(s.store as never, events, USER, { homes: ["JP", "MX"], action: "add" })).toEqual({
      ok: false,
      errorCode: "save_failed",
    });
    expect(rows).toEqual([]);
  });
});

describe("codes not in the places table are refused (AC-05-32, AC-05-35; round 2)", () => {
  it("parseSaveMyHomes: a well-formed code the places table lacks ('ZZ') is refused; known codes pass", () => {
    expect(parseWithPlaces({ homes: ["ZZ"], action: "add" }, PLACES)).toBeNull();
    expect(parseWithPlaces({ homes: ["JP", "ZZ"], action: "reorder" }, PLACES)).toBeNull();
    expect(parseWithPlaces({ homes: ["JP", "XT"], action: "add" }, PLACES)).toEqual({
      homes: ["JP", "XT"],
      action: "add",
    });
  });

  it.each([
    ["alone", ["ZZ"], "add"],
    ["with known homes", ["JP", "ZZ", "MX"], "add"],
    ["in a reorder", ["ZZ", "JP"], "reorder"],
    ["in an undo", ["JP", "ZZ"], "undo"],
  ] as const)(
    "a save with 'ZZ' (%s), posted without a prior load, stores nothing, logs nothing and answers an error",
    async (_what, homes, action) => {
      const s = fakeStore(["JP"]);
      const { events, rows } = fakeEvents();
      const r = await saveWithPlaces(s.store as never, events, USER, { homes: [...homes], action }, PLACES_DEP);
      expect(r.ok).toBe(false);
      expect(r).toEqual({ ok: false, errorCode: "invalid_input" });
      expect(s.saves).toEqual([]);
      expect(s.current()).toEqual(["JP"]);
      expect(rows).toEqual([]);
    },
  );

  it("a places table that cannot be read fails closed: nothing is stored and save_failed is answered", async () => {
    const s = fakeStore(["JP"]);
    const { events, rows } = fakeEvents();
    const r = await saveWithPlaces(s.store as never, events, USER, { homes: ["JP", "MX"], action: "add" }, async () => {
      throw new Error("places down");
    });
    expect(r).toEqual({ ok: false, errorCode: "save_failed" });
    expect(s.saves).toEqual([]);
    expect(rows).toEqual([]);
  });
});

describe("homes_changed event (05 Analytics; AC-05-35)", () => {
  it.each([
    ["add", ["JP"], ["JP", "MX"], 2],
    ["remove", ["JP", "MX"], ["MX"], 1],
    ["remove", ["JP"], [], 0],
    ["undo", [], ["JP"], 1],
    ["reorder", ["JP", "MX", "XT"], ["XT", "MX", "JP"], 3],
  ] as const)("%s: logs action and n_homes (after the change) and no place code", async (action, before, after, n) => {
    const s = fakeStore([...before]);
    const { events, rows } = fakeEvents();
    await save(s.store as never, events, USER, { homes: [...after], action });
    expect(rows).toHaveLength(1);
    expect(rows[0].event_name).toBe("homes_changed");
    expect(rows[0].props).toEqual({ action, n_homes: n });
    const text = JSON.stringify(rows[0].props);
    for (const code of ["JP", "MX", "XT"]) expect(text).not.toContain(code);
  });

  it("a lost event never fails the save", async () => {
    const s = fakeStore(["JP"]);
    const r = await save(s.store as never, fakeEvents(true).events, USER, { homes: ["JP", "MX"], action: "add" });
    expect(r).toEqual({ ok: true, homes: ["JP", "MX"] });
    expect(s.current()).toEqual(["JP", "MX"]);
  });
});

describe("loadMyHomes (AC-05-38 data source, AC-06-12)", () => {
  it("returns the homes in stored order with positions 1..n and the places-table name and flag", async () => {
    const rows = await loadMyHomes({ homes: async () => ["XT", "JP"], places: async () => PLACES }, USER);
    expect(rows).toEqual([
      { iso2: "XT", displayName: "Flagless Testland", flag: null, position: 1 },
      { iso2: "JP", displayName: "Testland Override", flag: "\u{1F1EF}\u{1F1F5}", position: 2 },
    ]);
  });

  it("no row has a null place code, position or display name (allowed null rate 0)", async () => {
    const rows = await loadMyHomes(
      { homes: async () => ["JP", "ZZ", "MX"], places: async () => PLACES },
      USER,
    ).catch(() => null);
    // A code the places table lacks may fail the load (the screen's error state) or be left out, never a nameless row.
    if (rows === null) return;
    for (const r of rows) {
      expect(r.iso2).toMatch(/^[A-Z]{2}$/);
      expect(typeof r.displayName).toBe("string");
      expect(r.displayName.length).toBeGreaterThan(0);
      expect(Number.isInteger(r.position)).toBe(true);
    }
    expect(rows.map((r) => r.position)).toEqual(rows.map((_, i) => i + 1));
  });

  it("no home: an empty list (the screen then shows the AC-01-09 note, AC-05-36)", async () => {
    expect(await loadMyHomes({ homes: async () => [], places: async () => PLACES }, USER)).toEqual([]);
  });
});
