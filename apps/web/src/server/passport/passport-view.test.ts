/**
 * Issue #91 (docs/features/06-passport.md AC-06-07 to AC-06-11): the Passport's screen data. Stamps are history (not
 * re-filtered by the current rules); the Want to try outline stamps open a dish with Eat this, so they come only from
 * getEligibleDishes(userId, "eat_this"), which this test runs for real over an in-memory catalog.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { ProfileSignal } from "../../engine/profile/types";
import { DIETARY_RULES, type Dish, type UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { EligibilityDeps } from "../eligibility/service";
import { placeIndex } from "../places/places";
import { summarizePassport, type StampRecord } from "./passport";
import { loadPassport, loadPassportStamps, openPassport, type PassportViewDeps } from "./passport-view";

const USER = "11111111-1111-4111-8111-111111111111";

// Neutral examples only (PLACE DATA RULE): JP, NL and a made-up code with no flag.
const JP_FLAG = "\u{1F1EF}\u{1F1F5}";
const NL_FLAG = "\u{1F1F3}\u{1F1F1}";
const PLACES = placeIndex([
  { iso2: "JP", display_name: "Japan", flag_emoji: JP_FLAG, alt_names: [] },
  { iso2: "NL", display_name: "Netherlands", flag_emoji: NL_FLAG, alt_names: [] },
  { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] },
]);

let clock = 0;
/** A stamp eaten `n` meals, the later in the list the more recent. */
const stamp = (dishId: string, count: number, placeCode: string | null, region: string | null): StampRecord => {
  clock += 1;
  const at = new Date(Date.UTC(2026, 11, 1, 0, clock)).toISOString();
  return { dishId, count, firstEatenAt: at, lastEatenAt: at, placeCode, region };
};

function snapshotOf(dishes: readonly Dish[]): CatalogSnapshot {
  return {
    engineVersion: "test-v1",
    engineConfig: DEFAULT_ENGINE_CONFIG,
    dishes,
    dishById: new Map(dishes.map((d) => [d.dishId, d])),
    regionPriors: [],
    loadMs: 1,
  };
}

const signal = (dishId: string, kind: ProfileSignal["kind"], source: ProfileSignal["source"], minute: number): ProfileSignal => ({
  id: `S-${dishId}-${kind}-${source}`,
  kind,
  dishId,
  source,
  createdAt: new Date(Date.UTC(2026, 11, 2, 0, minute)).toISOString(),
  undoneAt: null,
});

function fakeDeps(opts: {
  stamps?: StampRecord[];
  names?: Record<string, string>;
  signals?: ProfileSignal[];
  /** Issue #253: the My dishes lists (myDishes over the user's taste rows), newest first per list. */
  lists?: { loved?: string[]; want_to_try?: string[]; not_for_me?: string[] };
  catalog?: Dish[];
  rules?: UserRules;
}) {
  const events: { eventName: string; props: Record<string, unknown> }[] = [];
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules: async () => opts.rules ?? makeRules(),
    catalog: async () => snapshotOf(opts.catalog ?? []),
    events: { lastEvent: async () => null, insert: async () => {} },
  };
  const deps: PassportViewDeps = {
    passport: async () => summarizePassport(opts.stamps ?? [], PLACES),
    dishNames: async (ids) => new Map(Object.entries(opts.names ?? {}).filter(([id]) => ids.includes(id))),
    places: async () => PLACES,
    signals: async () => opts.signals ?? [],
    // Issue #253 pins this dep (AC-06-10: outline stamps follow the Want to eat list, AC-05-17, AC-11-48 one reader).
    lists: async () => {
      const entries = (ids: string[] = []) => ids.map((dishId) => ({ dishId }));
      return { loved: entries(opts.lists?.loved), want_to_try: entries(opts.lists?.want_to_try), not_for_me: entries(opts.lists?.not_for_me) };
    },
    eligibility,
    logEvent: async (_userId, eventName, props) => void events.push({ eventName, props }),
  };
  return { deps, events };
}

describe("loadPassportStamps (AC-06-07, AC-06-09, AC-06-11)", () => {
  it("lists the 8 most recent stamps, newest first, with names, places and counts", async () => {
    const records = Array.from({ length: 10 }, (_, i) => stamp(`D${i}`, i === 9 ? 3 : 1, i % 2 ? "JP" : "NL", "R"));
    const names = Object.fromEntries(records.map((r) => [r.dishId, `Dish ${r.dishId}`]));
    const { deps } = fakeDeps({ stamps: records, names });

    const view = await loadPassportStamps(deps, USER);

    expect(view.recent.map((s) => s.dishId)).toEqual(["D9", "D8", "D7", "D6", "D5", "D4", "D3", "D2"]);
    expect(view.recent[0]).toEqual({ dishId: "D9", name: "Dish D9", place: { name: "Japan", flag: JP_FLAG }, count: 3 });
    expect(view.nDishes).toBe(10);
    expect(view.nPlaces).toBe(2);
  });

  it("groups by place, most stamps first then by name; a dish with no known country goes under its region and does not count", async () => {
    const records = [
      stamp("N1", 1, "NL", "Western Europe"),
      stamp("J1", 1, "JP", "East Asia"),
      stamp("W1", 2, null, "West Africa"),
      stamp("T1", 1, "XT", "Test"),
      stamp("J2", 4, "JP", "East Asia"),
      stamp("Q1", 1, "QQ", "Somewhere"), // a code the places table lacks: grouped by region
    ];
    const names = { N1: "N one", J1: "J one", W1: "W one", T1: "T one", J2: "J two", Q1: "Q one" };
    const { deps } = fakeDeps({ stamps: records, names });

    const view = await loadPassportStamps(deps, USER);

    expect(view.groups.map((g) => [g.title, g.flag, g.stamps.map((s) => s.dishId)])).toEqual([
      ["Japan", JP_FLAG, ["J2", "J1"]],
      ["Netherlands", NL_FLAG, ["N1"]],
      ["Somewhere", null, ["Q1"]],
      ["Testland", null, ["T1"]],
      ["West Africa", null, ["W1"]],
    ]);
    expect(view.groups.find((g) => g.title === "West Africa")!.stamps[0].place).toEqual({ name: "West Africa", flag: null });
    expect(view.nPlaces).toBe(3);
    expect(view.nDishes).toBe(6);
  });

  it("leaves out a stamp whose dish left the catalog (it cannot be named), but keeps the counts of the identity card", async () => {
    const { deps } = fakeDeps({ stamps: [stamp("GONE", 1, null, null), stamp("J1", 1, "JP", "East Asia")], names: { J1: "J one" } });

    const view = await loadPassportStamps(deps, USER);

    expect(view.recent.map((s) => s.dishId)).toEqual(["J1"]);
    expect(view.groups.map((g) => g.title)).toEqual(["Japan"]);
    expect(view.nDishes).toBe(2);
  });

  it("marks a stamp first earned after the last My Taste visit as new (AC-06-05); a repeat meal is not a new stamp", async () => {
    const old = { ...stamp("OLD", 1, "JP", "East Asia"), firstEatenAt: "2026-12-01T00:00:00.000Z", lastEatenAt: "2026-12-01T00:00:00.000Z" };
    const again = { ...stamp("AGAIN", 2, "NL", "Western Europe"), firstEatenAt: "2026-12-01T00:00:00.000Z", lastEatenAt: "2026-12-05T00:00:00.000Z" };
    const fresh = { ...stamp("NEW", 1, "JP", "East Asia"), firstEatenAt: "2026-12-05T00:00:01.000Z", lastEatenAt: "2026-12-05T00:00:01.000Z" };
    const names = { OLD: "Old", AGAIN: "Again", NEW: "New" };
    const { deps } = fakeDeps({ stamps: [old, again, fresh], names });

    // A Postgres timestamp as app_events.server_ts returns it (microseconds, offset).
    const view = await loadPassportStamps(deps, USER, { seenAt: "2026-12-04T00:00:00.123456+00:00" });
    expect(Object.fromEntries(view.recent.map((s) => [s.dishId, s.isNew ?? false]))).toEqual({ NEW: true, AGAIN: false, OLD: false });
    expect(view.groups.flatMap((g) => g.stamps).filter((s) => s.isNew).map((s) => s.dishId)).toEqual(["NEW"]);

    // Never opened My Taste: every stamp is new to the user.
    const first = await loadPassportStamps(deps, USER, { seenAt: null });
    expect(first.recent.every((s) => s.isNew)).toBe(true);

    // No visit given (the full Passport): nothing is marked.
    const plain = await loadPassportStamps(deps, USER);
    expect(plain.recent.some((s) => "isNew" in s)).toBe(false);
  });

  it("has no stamps and no groups for a new user (AC-06-08)", async () => {
    const view = await loadPassportStamps(fakeDeps({}).deps, USER);
    expect(view).toEqual({ nDishes: 0, nPlaces: 0, recent: [], groups: [] });
  });
});

// Issue #253 (AC-06-10 revised 2026-12-23): the outline stamps follow My Taste's Want to eat list (the `lists` dep,
// myDishes over the user's taste rows), not the old positive signals, so a Want to eat list row or a Swipe Want to try
// written since the shared scale shows here exactly as it does on My dishes.
describe("loadPassport: Want to eat outline stamps (AC-06-10, AC-07-17)", () => {
  it("shows the Want to eat dishes in the list's order (newest first), dressed as dish cards with their place", async () => {
    const catalog = [
      makeDish({ dishId: "A/ref", canonicalName: "Dish A", countryCode: "JP" }),
      makeDish({ dishId: "B/ref", canonicalName: "Dish B", countryCode: null, region: "West Africa" }),
    ];
    const { deps } = fakeDeps({ catalog, lists: { want_to_try: ["B/ref", "A/ref"] } });

    const view = await loadPassport(deps, USER);

    expect(view.wantToTry.map((c) => c.dishId)).toEqual(["B/ref", "A/ref"]);
    expect(view.wantToTry[1].card.name).toBe("Dish A");
    expect(view.wantToTry[1].card.place).toEqual({ name: "Japan", flag: JP_FLAG });
    expect(view.wantToTry[0].card.place).toEqual({ name: "West Africa", flag: null });
  });

  it.each(DIETARY_RULES)(
    "never shows a Want to eat dish that breaks %s or whose status for it is unknown [safety]",
    async (rule) => {
      const catalog = [
        makeDish({ dishId: "SAFE/ref" }),
        makeDish({ dishId: "BREAKS/ref", dietary: { [rule]: "not_compatible" } }),
        makeDish({ dishId: "UNKNOWN/ref", dietary: { [rule]: "unknown" } }),
      ];
      const { deps } = fakeDeps({ catalog, lists: { want_to_try: ["SAFE/ref", "BREAKS/ref", "UNKNOWN/ref"] }, rules: makeRules([rule]) });

      const view = await loadPassport(deps, USER);

      expect(view.wantToTry.map((c) => c.dishId)).toEqual(["SAFE/ref"]);
    },
  );

  it("leaves out Liked and Not for me dishes, and dishes that left the catalog", async () => {
    const catalog = [makeDish({ dishId: "W/ref" }), makeDish({ dishId: "L/ref" }), makeDish({ dishId: "N/ref" })];
    const { deps } = fakeDeps({
      catalog,
      lists: { want_to_try: ["W/ref", "GONE/ref"], loved: ["L/ref"], not_for_me: ["N/ref"] },
    });

    expect((await loadPassport(deps, USER)).wantToTry.map((c) => c.dishId)).toEqual(["W/ref"]);
  });

  it("does not take Want to eat from the old positive signals (one reader, AC-11-48)", async () => {
    const catalog = [makeDish({ dishId: "OLD/ref" }), makeDish({ dishId: "NEW/ref" })];
    const signals = [signal("OLD/ref", "positive", "swipe", 1)];
    const { deps } = fakeDeps({ catalog, signals, lists: { want_to_try: ["NEW/ref"] } });

    expect((await loadPassport(deps, USER)).wantToTry.map((c) => c.dishId)).toEqual(["NEW/ref"]);
  });

  it("does not read the eligible dishes when there is nothing on Want to eat", async () => {
    const { deps } = fakeDeps({});
    const catalog = vi.spyOn(deps.eligibility, "catalog");
    expect((await loadPassport(deps, USER)).wantToTry).toEqual([]);
    expect(catalog).not.toHaveBeenCalled();
  });
});

describe("openPassport", () => {
  it("logs passport_opened with the numbers of stamps and places", async () => {
    const { deps, events } = fakeDeps({});
    await openPassport(deps, USER, { nDishes: 5, nPlaces: 3 });
    expect(events).toEqual([{ eventName: "passport_opened", props: { n_stamps: 5, n_places: 3 } }]);
  });

  it("never throws when the event is lost", async () => {
    const { deps } = fakeDeps({});
    deps.logEvent = async () => {
      throw new Error("down");
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(openPassport(deps, USER, { nDishes: 0, nPlaces: 0 })).resolves.toBeUndefined();
    error.mockRestore();
  });
});
