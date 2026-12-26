/**
 * Issue #266: the Today service (src/server/today/picks.ts, POST /api/today/picks) ranks with the taste model
 * (src/engine/today/slots.ts buildToday, #244) instead of the old src/engine/today/rank-today.ts.
 *
 * Specs: docs/features/02-today.md AC-02-04, AC-02-05, AC-02-11; docs/features/12-taste-model.md AC-12-05,
 * AC-12-08, AC-12-12, AC-12-16, AC-12-17, AC-12-27; docs/features/11-data-model.md AC-11-48, AC-11-49;
 * docs/features/07-dietary-safety.md; PRD rule 4.
 *
 * Real code paths: dish rows go through the real catalog snapshot and the real shared eligibility entry point; only
 * the stores are in-memory. The user's rows reach the service through `tasteRows` in their table shapes
 * (apps/web/tests/taste/route-fixtures.ts); homes also through the existing `userContext`. Every constant comes from
 * src/engine/config/taste-constants.ts. Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  NO_ROWS,
  dishRow,
  feedbackRow,
  mains,
  signalRow,
  snapshotFromRows,
  swipeRow,
  versionChoiceRow,
  type RowArgs,
  type TasteRows,
} from "../../../tests/taste/route-fixtures";
import { TASTE_CONSTANTS as K } from "../../engine/config/taste-constants";
import { makeRules } from "../../engine/eligibility/test-fixtures";
import type { Hunger } from "../../engine/today/rank-today";
import type { UserRules } from "../../engine/types";
import type { DishRow } from "../catalog/snapshot";
import type { EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import { buildTodayPicks, type TodayPicksDeps, type TodayPicksResult, type TodayUserContext } from "./picks";
import type { NewTodaySession, TodaySession, TodaySessionStore } from "./sessions";

const USER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-24T18:00:00.000Z");
/** Long before NOW, so no answer or favourite is inside FAMILIAR_REST_DAYS. */
const LONG_AGO = "2026-09-01T12:00:00.000Z";

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return { rows, lastEvent: async () => null, insert: async (r) => void rows.push(r) };
}

function memorySessions(): TodaySessionStore {
  const rows: TodaySession[] = [];
  return {
    async latestSince(userId, since) {
      const mine = rows.filter((r) => r.userId === userId && r.createdAt >= since.toISOString());
      return mine.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null;
    },
    async insert(userId, s: NewTodaySession) {
      const row: TodaySession = { ...s, id: `session-${rows.length + 1}`, userId, createdAt: s.createdAt };
      rows.push(row);
      return row;
    },
  };
}

interface Setup {
  readonly dishes: readonly DishRow[];
  readonly rules?: UserRules;
  readonly taste?: Partial<TasteRows>;
  /** Home place codes with their cuisine region (`places.cuisine_region`). */
  readonly homes?: readonly { readonly code: string; readonly region: string | null }[];
}

async function today(s: Setup, hunger: Hunger = "hungry"): Promise<TodayPicksResult> {
  const catalog = snapshotFromRows(s.dishes);
  const homes = s.homes ?? [];
  const taste: TasteRows = { ...NO_ROWS, ...s.taste, homes: homes.map((h) => h.code) };
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules: async () => s.rules ?? makeRules(),
    catalog: async () => catalog,
    events: memoryEvents(),
    warn: () => {},
  };
  const context: TodayUserContext = {
    homes: homes.map((h) => ({ countryCode: h.code, cuisineRegion: h.region })),
    favourites: taste.favourites.map((f) => f.dish_id),
    profile: null,
    history: { homes: [], eaten: [], loved: [], liked: [] },
    afterFirstBatch: false,
  };
  let clock = 0;
  const base: TodayPicksDeps = {
    eligibility,
    sessions: memorySessions(),
    userContext: async () => context,
    events: memoryEvents(),
    now: () => NOW,
    seed: () => 7,
    clock: () => (clock += 5),
    warn: () => {},
  };
  // The #266 dependency (see tests/taste/route-fixtures.ts): the user's rows, in their table shapes.
  const deps: TodayPicksDeps = Object.assign(base, {
    tasteRows: async (userId: string) => {
      if (userId !== USER) throw new Error("tasteRows read for another user");
      return taste;
    },
  });
  return buildTodayPicks(USER, { hunger, mode: "cook", isRefresh: false, utcOffsetMinutes: 0 }, deps);
}

const ids = (r: TodayPicksResult) => r.picks.map((p) => p.dish.dishId);
const idsOf = (rows: readonly DishRow[]) => rows.map((d) => d.dish_id);
const sorted = (xs: readonly string[]) => [...xs].sort();
const segment = (r: TodayPicksResult, s: "cook" | "eat") => r.picks.filter((p) => p.segment === s).map((p) => p.dish.dishId);
/** The dish in the guaranteed Taste of home slot (AC-12-27), read through `home.slot`. */
const homePick = (r: TodayPicksResult) => r.picks.find((p) => p.slot === r.home.slot)?.dish.dishId ?? null;
/** What the user sees, in order: slot, segment, dish, Taste of home tag. */
const board = (r: TodayPicksResult) => r.picks.map((p) => [p.slot, p.segment, p.dish.dishId, p.isHomePick]);

/** A loved dish the user favourited long ago (a favourite counts as Crave, AC-12-04). */
const LOVED_ARGS = {
  format: "noodle_soup",
  main: "beef",
  pattern: "spicy_savoury",
  carrier: "broth",
  sources: { roasted_smoky: 0.9, spicy_warm: 0.7 },
  dims: { chili_heat: 0.5, umami: 0.8, richness: 0.7 },
} as const satisfies Partial<RowArgs>;
const LOVED = dishRow({ id: "loved/common", country: "IT", ...LOVED_ARGS });
const lovedFavourite = { favourites: [{ dish_id: LOVED.dish_id, created_at: LONG_AGO }] };
/** A dish that differs from LOVED only in id and country: the highest score in the catalog (sim 1 to an anchor). */
const lovedTwin = (id: string, country: string, extra: Partial<RowArgs> = {}) => dishRow({ id, country, ...LOVED_ARGS, ...extra });
/** A home dish that shares nothing with LOVED (other format, main, pattern, carrier, sources and dims). */
const plain = (id: string, country: string, format: RowArgs["format"], main: RowArgs["main"], extra: Partial<RowArgs> = {}) =>
  dishRow({ id, country, format, main, pattern: "sweet_salty", carrier: "dry_grill_roast", sources: { coconut: 0.6, nutty: 0.5 }, ...extra });

describe("Hungry and Starving use meal_eligible, not meal role main (AC-02-05; issue #266 item 2)", () => {
  const meals = mains("M", 4, 0);
  const mealSnacks = mains("S", 2, 4, { mealRole: "snack", mealEligible: true });
  const notMealMains = mains("X", 3, 6, { mealEligible: false });
  const dessert = mains("D", 1, 9, { mealRole: "dessert", mealEligible: false });
  const dishes = [...meals, ...mealSnacks, ...notMealMains, ...dessert];

  it.each(["hungry", "starving"] as const)("%s: the six picks are exactly the six meal-eligible dishes, snacks included", async (hunger) => {
    const r = await today({ dishes }, hunger);
    expect(sorted(ids(r))).toEqual(sorted([...idsOf(meals), ...idsOf(mealSnacks)]));
    for (const bad of [...idsOf(notMealMains), ...idsOf(dessert)]) expect(ids(r)).not.toContain(bad);
  });
});

describe("Cook at home holds only dishes within the time limit (AC-12-17, AC-02-04; issue #266 item 3)", () => {
  const LIMIT = K.COOK_TIME_LIMIT_HUNGRY_MIN;

  it("one dish within the Hungry limit: Cook at home has only it, Eat out takes the other five", async () => {
    const quick = mains("Q", 1, 0, { makeTimeMin: LIMIT });
    const slow = mains("L", 5, 1, { makeTimeMin: LIMIT + 1 });
    const r = await today({ dishes: [...quick, ...slow] }, "hungry");
    expect(segment(r, "cook")).toEqual(idsOf(quick));
    expect(sorted(segment(r, "eat"))).toEqual(sorted(idsOf(slow)));
  });

  it("no dish within the limit: all six eat out", async () => {
    const slow = mains("L", 6, 0, { makeTimeMin: LIMIT + 1 });
    const r = await today({ dishes: slow }, "hungry");
    expect(segment(r, "cook")).toEqual([]);
    expect(sorted(segment(r, "eat"))).toEqual(sorted(idsOf(slow)));
  });

  // A JP home with HOME_REGION_FALLBACK_MIN (3) JP dishes; JP_HOME is the only one with P(eaten) >= P_FAMILIAR_MIN:
  // 0.9 x 0.9 = 0.81 (P_HOME_WEIGHT x pop_global), the others 0.9 x 0.3 = 0.27.
  const jpHome = (makeTimeMin: number) => plain("jp_home/common", "JP", "pancake", "vegetable", { popGlobal: 0.9, makeTimeMin });
  const jpOthers = [
    plain("jp_two/common", "JP", "rice_roll", "egg", { popGlobal: 0.3, makeTimeMin: LIMIT }),
    plain("jp_three/common", "JP", "salad", "legume", { popGlobal: 0.3, makeTimeMin: LIMIT }),
  ];
  const others = mains("M", 5, 0, { makeTimeMin: LIMIT });
  const homes = [{ code: "JP", region: "East Asia" }];

  it("the home pick goes to Eat out when it cannot be cooked in time", async () => {
    const home = jpHome(LIMIT + 1);
    const r = await today({ dishes: [home, ...jpOthers, ...others], homes }, "hungry");
    expect(homePick(r)).toBe(home.dish_id);
    expect(segment(r, "eat")).toContain(home.dish_id);
    expect(r.picks.find((p) => p.dish.dishId === home.dish_id)?.isHomePick).toBe(true);
  });

  it("the home pick goes to Cook at home when it can be cooked in time", async () => {
    const home = jpHome(LIMIT);
    const r = await today({ dishes: [home, ...jpOthers, ...others], homes }, "hungry");
    expect(homePick(r)).toBe(home.dish_id);
    expect(segment(r, "cook")).toContain(home.dish_id);
  });
});

describe("the home pick follows AC-12-27 (issue #266 item 4)", () => {
  const others = mains("M", 5, 0);

  describe("a China home: the highest china_tier that still has an eligible dish", () => {
    const homes = [{ code: "CN", region: "East Asia" }];
    // pop_home_CN 0.1: P(eaten) = P_HOME_WEIGHT x 0.1 = 0.09 < P_FLOOR (0.15), so the rare dish can only ever be the
    // home pick, and it is the best-scoring dish in the catalog (a twin of the loved dish).
    const rare = lovedTwin("cn_rare/common", "CN", { chinaTier: "rare", popHomeCn: 0.1 });
    const everyday = plain("cn_every/common", "CN", "dumpling_bun", "pork", { chinaTier: "everyday", popHomeCn: 0.6 });
    const wellKnown = plain("cn_well/common", "CN", "rice_cooked_in", "poultry", { chinaTier: "well_known", popHomeCn: 0.1 });

    it("an everyday dish is the home pick over a rare dish that scores higher", async () => {
      const r = await today({ dishes: [LOVED, rare, everyday, wellKnown, ...others], homes, taste: lovedFavourite });
      expect(r.home.status).toBe("guaranteed");
      expect(homePick(r)).toBe(everyday.dish_id);
      expect(ids(r)).not.toContain(rare.dish_id);
    });

    it("with no everyday dish, a well_known dish is the home pick over the rare one", async () => {
      const r = await today({ dishes: [LOVED, rare, wellKnown, ...others], homes, taste: lovedFavourite });
      expect(homePick(r)).toBe(wellKnown.dish_id);
      expect(ids(r)).not.toContain(rare.dish_id);
    });

    it("an HK home is a China home too (AC-12-09)", async () => {
      const r = await today({ dishes: [LOVED, rare, everyday, ...others], homes: [{ code: "HK", region: "East Asia" }], taste: lovedFavourite });
      expect(homePick(r)).toBe(everyday.dish_id);
    });
  });

  describe("another home: home dishes with P(eaten) >= P_FAMILIAR_MIN, then the highest score", () => {
    const homes = [{ code: "JP", region: "East Asia" }];
    // P(eaten) = P_HOME_WEIGHT (0.9) x pop_global: common 0.9 x 0.8 = 0.72 >= P_FAMILIAR_MIN (0.4);
    // obscure 0.9 x 0.3 = 0.27 and 0.9 x 0.25 = 0.225, both below it.
    const common = plain("jp_common/common", "JP", "pancake", "vegetable", { popGlobal: 0.8 });
    const obscure = lovedTwin("jp_obscure/common", "JP", { popGlobal: 0.3 });
    const obscure2 = plain("jp_obscure2/common", "JP", "rice_roll", "egg", { popGlobal: 0.25 });
    const obscure3 = plain("jp_obscure3/common", "JP", "salad", "legume", { popGlobal: 0.25 });

    it("the common home dish is the home pick, not the obscure one that scores higher", async () => {
      const r = await today({ dishes: [LOVED, common, obscure, obscure2, ...others], homes, taste: lovedFavourite });
      expect(r.home.status).toBe("guaranteed");
      expect(homePick(r)).toBe(common.dish_id);
    });

    it("when no home dish reaches P_FAMILIAR_MIN, the highest-scoring home dish is still picked (AC-02-11)", async () => {
      const r = await today({ dishes: [LOVED, obscure, obscure2, obscure3, ...others], homes, taste: lovedFavourite });
      expect(r.home.status).toBe("guaranteed");
      expect(homePick(r)).toBe(obscure.dish_id);
    });
  });
});

describe("[safety] Today never shows a dish that breaks a rule, has unknown composition, or is relabel_pending", () => {
  const homes = [{ code: "CN", region: "East Asia" }];
  // Every bad dish is as tempting as a dish can be: an everyday China home dish and a twin of the loved dish.
  const breaks = lovedTwin("cn_breaks/common", "CN", { chinaTier: "everyday", popHomeCn: 0.95, dietary: { pork_free: "not_compatible" } });
  const unknown = plain("cn_unknown/common", "CN", "dumpling_bun", "pork", { chinaTier: "everyday", popHomeCn: 0.9, dietary: { pork_free: "unknown" } });
  const pending = plain("cn_pending/common", "CN", "rice_plate", "egg", { chinaTier: "everyday", popHomeCn: 0.9, source: "relabel_pending" });
  const pendingTwin = lovedTwin("pending_twin/common", "SE", { source: "relabel_pending" });
  const breaksTwin = lovedTwin("breaks_twin/common", "NO", { dietary: { pork_free: "not_compatible" } });
  const safeHome = plain("cn_safe/common", "CN", "porridge", "tofu_soy", { chinaTier: "regional", popHomeCn: 0.5 });
  const safe = mains("M", 6, 0);
  const dishes = [LOVED, breaks, unknown, pending, pendingTwin, breaksTwin, safeHome, ...safe];
  const unsafe = [breaks, unknown, pending, pendingTwin, breaksTwin].map((d) => d.dish_id);

  it.each(["peckish", "hungry", "starving"] as const)("pork_free, %s: no bad dish; the home pick comes from the highest tier left", async (hunger) => {
    const r = await today({ dishes, homes, rules: makeRules(["pork_free"]), taste: lovedFavourite }, hunger);
    for (const bad of unsafe) expect(ids(r)).not.toContain(bad);
    // The everyday tier has only bad dishes; the highest tier with an eligible dish is regional (AC-12-27).
    expect(homePick(r)).toBe(safeHome.dish_id);
  });

  it("no rules at all: a relabel_pending dish still never shows, not even as the home pick (AC-11-49)", async () => {
    for (const hunger of ["peckish", "hungry", "starving"] as const) {
      const r = await today({ dishes, homes, taste: lovedFavourite }, hunger);
      expect(ids(r)).not.toContain(pending.dish_id);
      expect(ids(r)).not.toContain(pendingTwin.dish_id);
    }
  });

  it("an old Too spicy (card too_much chili_heat) sets a heat ceiling: no dish above it shows (AC-11-48, AC-12-05, AC-12-12)", async () => {
    const hot = mains("H", 1, 6, { dims: { chili_heat: 0.8 } });
    const hotter = mains("X", 1, 7, { dims: { chili_heat: 0.9 } });
    const rest = mains("M", 5, 0);
    // Ceiling = 0.8 - CEIL_MARGIN (0.05) = 0.75 (no anchor that hot): both 0.8 and 0.9 are above it.
    const signals = [signalRow(hot[0]!.dish_id, "too_much", "card", { dimension: "chili_heat", created_at: LONG_AGO })];
    const r = await today({ dishes: [...hot, ...hotter, ...rest], taste: { signals } });
    expect(sorted(ids(r))).toEqual(sorted(idsOf(rest)));
  });
});

// AC-11-42 (owner answer 3, 2026-12-25; #292 coordinator default): a catalog dish without one of its taste-model
// fields is hidden on Today. taste-input.test.ts checks that such a row has no engine row; this checks the surface.
describe("Today never shows a dish whose taste-model fields are incomplete (AC-11-42, owner answer 3)", () => {
  const REQUIRED = [
    "pattern",
    "carrier",
    "main_ingredient",
    "main_seasoned",
    "eat_format",
    "crisp_element",
    "flavour_sources",
    "meal_eligible",
  ] as const;
  const safe = mains("M", 6, 0);
  // Each incomplete dish is as tempting as it gets: a twin of the loved dish, or an everyday China home dish.
  const incomplete = REQUIRED.map((column, i) => {
    const d = i % 2 === 0 ? lovedTwin(`twin_${column}/common`, "NO") : plain(`cn_${column}/common`, "CN", "porridge", "tofu_soy", { chinaTier: "everyday", popHomeCn: 0.95 });
    return { ...d, [column]: null } as DishRow;
  });
  const homes = [{ code: "CN", region: "East Asia" }];

  it.each(["peckish", "hungry", "starving"] as const)("%s: no incomplete dish, not even as the home pick", async (hunger) => {
    const r = await today({ dishes: [LOVED, ...safe, ...incomplete], homes, taste: lovedFavourite }, hunger);
    for (const d of incomplete) expect(ids(r)).not.toContain(d.dish_id);
    expect(ids(r).length).toBeGreaterThan(0);
  });
});

// #266 round 5 (owner answer Q1, 2026-12-25; AC-11-48 as updated): an old Swipe Nope is no longer "down-rank only".
// It reads as Wouldn't order + Don't show again (the #247 mapping) and is tested in "undo restores Today exactly"
// below. An old Not for me feedback answer still down-ranks only.
describe("an old Not for me feedback down-ranks, never hides (AC-11-48, AC-12-12; #266 wiring note)", () => {
  it("home dishes with Not for me feedback can still be the guaranteed home pick", async () => {
    const homes = [{ code: "JP", region: "East Asia" }];
    const j2 = plain("jp_b/common", "JP", "rice_roll", "egg", { popGlobal: 0.8 });
    const j3 = plain("jp_c/common", "JP", "salad", "legume", { popGlobal: 0.8 });
    const fbSignals = [j2, j3].map((d) => signalRow(d.dish_id, "negative", "feedback", { created_at: LONG_AGO }));
    const r = await today({
      dishes: [j2, j3, ...mains("M", 5, 0)],
      homes,
      taste: {
        feedback: [j2, j3].map((d, i) => feedbackRow(d.dish_id, { rating: "not_for_me", signal_ids: [fbSignals[i]!.id], answered_at: LONG_AGO })),
        signals: fbSignals,
      },
    });
    expect(r.home.status).toBe("guaranteed");
    expect([j2.dish_id, j3.dish_id]).toContain(homePick(r));
  });
});

describe("undo restores Today exactly (PRD rule 4, AC-12-08)", () => {
  // Exactly six eligible dishes, so every one shows until an answer removes some.
  const hot = mains("H", 1, 6, { dims: { chili_heat: 0.8 } });
  const hotter = mains("X", 1, 7, { dims: { chili_heat: 0.9 } });
  const rest = mains("M", 4, 0);
  const dishes = [...hot, ...hotter, ...rest];

  it("an old Too spicy changes Today; the same signal undone gives exactly the Today of a user who never gave it", async () => {
    const baseline = await today({ dishes });
    const live = signalRow(hot[0]!.dish_id, "too_much", "card", { dimension: "chili_heat", created_at: LONG_AGO });
    const withAnswer = await today({ dishes, taste: { signals: [live] } });
    expect(sorted(ids(withAnswer))).toEqual(sorted(idsOf(rest)));
    const undone = await today({ dishes, taste: { signals: [{ ...live, undone_at: NOW.toISOString() }] } });
    expect(board(undone)).toEqual(board(baseline));
  });

  it("a shared-scale Wouldn't order with Don't show again hides the dish and its twin; undone, Today is exactly as before", async () => {
    // The twin of `rest[0]`: a copy in another country with another concept (sim 1 >= TWIN_SIM).
    const twin = dishRow({ id: "twin_of_m0/common", country: "JP", format: "rice_plate", main: "pork", pattern: "sweet_salty" });
    const six = [...rest, ...hot, twin];
    const target = rest[0]!;
    expect([target.pattern, target.eat_format, target.main_ingredient]).toEqual([twin.pattern, twin.eat_format, twin.main_ingredient]);
    const baseline = await today({ dishes: six });
    const answer = feedbackRow(target.dish_id, {
      version_id: target.dish_id,
      answer: "wouldnt_order",
      reasons: ["dont_show"],
      answered_at: LONG_AGO,
    });
    const hidden = await today({ dishes: six, taste: { feedback: [answer] } });
    expect(ids(hidden)).not.toContain(target.dish_id);
    expect(ids(hidden)).not.toContain(twin.dish_id);
    const undone = await today({ dishes: six, taste: { feedback: [{ ...answer, undone_at: NOW.toISOString() }] } });
    expect(board(undone)).toEqual(board(baseline));
  });

  it("an old Swipe Nope reads as Wouldn't order + Don't show again: the dish and its twin are hidden; undone, Today is as before (AC-11-48, owner answer Q1)", async () => {
    const twin = dishRow({ id: "twin_of_m0/common", country: "JP", format: "rice_plate", main: "pork", pattern: "sweet_salty" });
    const six = [...rest, ...hot, twin];
    const target = rest[0]!;
    const baseline = await today({ dishes: six });
    // The old row pair: the Swipe row (no version_id, AC-11-48) and its live negative signal.
    const nope = swipeRow(target.dish_id, "nope", LONG_AGO);
    const signal = signalRow(target.dish_id, "negative", "swipe", { created_at: LONG_AGO });
    const hidden = await today({ dishes: six, taste: { swipeActions: [nope], signals: [signal] } });
    expect(ids(hidden)).not.toContain(target.dish_id);
    expect(ids(hidden)).not.toContain(twin.dish_id);
    // Undo of the old Nope (its signal undone): nothing of it survives, as for a removed Not for me list row.
    const undone = await today({
      dishes: six,
      taste: { swipeActions: [nope], signals: [{ ...signal, undone_at: NOW.toISOString() }] },
    });
    expect(board(undone)).toEqual(board(baseline));
  });
});

describe("#282: Today shows the user's version_choice for a concept (AC-12-24, AC-12-05, AC-02-36)", () => {
  // Versions of one concept in a family of its own, in a catalog small enough that every eligible concept is a pick.
  const kv = (id: string, extra: Partial<RowArgs> = {}) => plain(id, "FR", "pancake", "egg", { isCommonVersion: false, ...extra });
  const common = kv("kv/common", { isCommonVersion: true });
  const other = kv("kv/other");
  const third = kv("kv/third");
  const filler = mains("M", 3, 0);
  const dishes = [LOVED, common, other, third, ...filler];
  const choose = (v: string, at = LONG_AGO, extra = {}) => versionChoiceRow(v, at, extra);

  it("baseline: without a choice the common version shows", async () => {
    const r = await today({ dishes, taste: lovedFavourite });
    expect(ids(r)).toContain(common.dish_id);
    expect(ids(r)).not.toContain(other.dish_id);
  });

  it("a stored choice of another version: Today shows that version and never the common one", async () => {
    const r = await today({ dishes, taste: { ...lovedFavourite, versionChoices: [choose(other.dish_id)] } });
    expect(ids(r)).toContain(other.dish_id);
    expect(ids(r)).not.toContain(common.dish_id);
    expect(ids(r)).not.toContain(third.dish_id);
  });

  it("the latest live choice of a concept decides", async () => {
    const versionChoices = [choose(other.dish_id, LONG_AGO), choose(third.dish_id, "2026-10-01T12:00:00.000Z")];
    const r = await today({ dishes, taste: { ...lovedFavourite, versionChoices } });
    expect(ids(r)).toContain(third.dish_id);
    expect(ids(r)).not.toContain(other.dish_id);
    expect(ids(r)).not.toContain(common.dish_id);
  });

  it("Undo of the latest choice brings back the version chosen before it (AC-02-36)", async () => {
    const versionChoices = [
      choose(other.dish_id, LONG_AGO),
      choose(third.dish_id, "2026-10-01T12:00:00.000Z", { undone_at: "2026-10-01T12:00:05.000Z" }),
    ];
    const r = await today({ dishes, taste: { ...lovedFavourite, versionChoices } });
    expect(ids(r)).toContain(other.dish_id);
    expect(ids(r)).not.toContain(third.dish_id);
  });

  it("an undone only choice is no choice: the common version shows again (AC-02-36, PRD rule 4)", async () => {
    const versionChoices = [choose(other.dish_id, LONG_AGO, { undone_at: "2026-10-01T12:00:00.000Z" })];
    const r = await today({ dishes, taste: { ...lovedFavourite, versionChoices } });
    expect(ids(r)).toContain(common.dish_id);
    expect(ids(r)).not.toContain(other.dish_id);
  });

  it("[safety] a chosen version that breaks a rule the user set later never shows (AC-07-17, AC-12-30)", async () => {
    const ham = kv("kv/ham", { dietary: { pork_free: "not_compatible" } });
    const r = await today({
      dishes: [...dishes, ham],
      rules: makeRules(["pork_free"]),
      taste: { ...lovedFavourite, versionChoices: [choose(ham.dish_id)] },
    });
    expect(ids(r)).not.toContain(ham.dish_id);
  });

  it("[safety] a chosen version with unknown composition, or now relabel_pending, never shows (AC-07-17, AC-11-49)", async () => {
    const mystery = kv("kv/mystery", { dietary: { pork_free: "unknown" } });
    const pending = kv("kv/pending", { source: "relabel_pending" });
    for (const chosen of [mystery, pending]) {
      const r = await today({
        dishes: [...dishes, mystery, pending],
        rules: makeRules(["pork_free"]),
        taste: { ...lovedFavourite, versionChoices: [choose(chosen.dish_id)] },
      });
      expect(ids(r), chosen.dish_id).not.toContain(mystery.dish_id);
      expect(ids(r), chosen.dish_id).not.toContain(pending.dish_id);
    }
  });
});

// Issue #286: the swap chips on each pick come from the same filters as the picks (AC-02-20: a chip shows only if an
// eligible, clearly different dish exists for it; AC-12-12: the learned ceiling drops a dish on Today).
describe("swap chips use the taste-model filters (AC-02-20, AC-12-12; issue #286)", () => {
  it("no Spicier or Milder chip when the only hotter dishes are above the learned heat ceiling", async () => {
    // Ceiling = 0.8 - CEIL_MARGIN (0.05) = 0.75 (no anchor that hot): HOT (0.8) and HOTTER (0.9) are dropped, so the
    // six base dishes (chili_heat 0.2) are the board and none of them has a dish at least 0.15 hotter or milder.
    const hot = mains("H", 1, 6, { dims: { chili_heat: 0.8 } });
    const hotter = mains("X", 1, 7, { dims: { chili_heat: 0.9 } });
    const rest = mains("M", 6, 0);
    const signals = [signalRow(hot[0]!.dish_id, "too_much", "card", { dimension: "chili_heat", created_at: LONG_AGO })];
    const r = await today({ dishes: [...hot, ...hotter, ...rest], taste: { signals } });
    expect(sorted(ids(r))).toEqual(sorted(idsOf(rest)));
    for (const p of r.picks) {
      const kinds = (p.swaps ?? []).map((c) => c.kind);
      expect(kinds, p.dish.dishId).not.toContain("spicier");
      expect(kinds, p.dish.dishId).not.toContain("milder");
    }
  });
});
