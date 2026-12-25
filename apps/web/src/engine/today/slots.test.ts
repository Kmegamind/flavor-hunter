// Issue #244: Today's six slots on the taste engine. Spec: docs/features/12-taste-model.md AC-12-12 (the filters Today
// shares with Swipe; Wouldn't order never excludes), AC-12-13 (score), AC-12-15 (bitter gate), AC-12-16 (slots),
// AC-12-17 (cook / eat split), AC-12-18 (reason), AC-12-23 (family), AC-12-24 (version shown), AC-12-27 (home slot);
// docs/features/02-today.md AC-02-04, AC-02-05, AC-02-11 to AC-02-13, AC-02-18, AC-02-19, AC-02-40.
// Safety (every slot, real eligibility function, random rule sets): slots-safety.test.ts.
//
// Public interface these tests expect (new module ./slots; the old ./rank-today is not touched, the server switches over
// in a later wiring issue):
//   buildToday(input: BuildTodayInput): TodaySlots
//   BuildTodayInput = {
//     hunger: "peckish" | "hungry" | "starving";
//     seed: string; now: string (ISO; FAMILIAR_REST_DAYS counts back from it);
//     homes: readonly { country: string; cuisine_region: string | null }[];   // empty = the user skipped home
//     events: readonly { at: string; event: TasteEvent }[];  // stored events, oldest first; the profile is their
//                                                            // replay (AC-12-08, #242 wiring note 3)
//     catalog: ReadonlyMap<string, row>;   // the full catalog (#242 wiring note 2); a row is a TasteDish + PopularityRow
//                                          // + meal_eligible, meal_role, is_common_version, home_tier, region (cuisine
//                                          // region), make_time_min, name
//     isEligible: (row) => boolean;        // the shared eligibility function (07)
//   }
//   TodaySlots = {
//     cook: readonly TodaySlotPick[]; eat: readonly TodaySlotPick[];
//     home: { status: "no_home" | "guaranteed" | "no_eligible_home_dish"; note: string | null };
//   }
//   TodaySlotPick = {
//     version_id: string; slot_kind: "home" | "familiar" | "best_match" | "explore"; segment: "cook" | "eat";
//     is_home_pick: boolean;
//     reason: { text: string; loved_version_id: string | null; shared_slot: SlotName | null };
//   }
//
// Synthetic fixture only (tests/taste/today-fixtures.ts; scores checked in today-fixture.test.ts). Unless a test says
// otherwise: home CN, hunger Hungry, one Crave on LOVE 30 days ago, no dietary rules, every row 30 minutes to cook.
import { describe, expect, it } from "vitest";

import { SLOT_NAMES, TASTE_CONSTANTS as K, type SlotName } from "../config/taste-constants";
import { eligible } from "../eligibility/eligibility";
import { makeRules } from "../eligibility/test-fixtures";
import { createProfile, replay, similarity, type TasteEvent } from "../taste";
import type { UserRules } from "../types";
import {
  BASE,
  BITTER_ANSWERED,
  BITTER_TWIN,
  CN_RARE,
  CN_REG,
  CN_WELL,
  DESSERT_TOP,
  EXCL,
  EXCL_TWIN,
  EXP_1,
  EXP_2,
  EXP_LOWER,
  EXP_SAME_HI,
  EXP_SAME_LO,
  EXP_SAME_MID,
  FILLERS,
  HOME_1,
  HOME_2,
  HOT_SRC,
  HOT_TWIN,
  JP_LOW_FAR,
  JP_LOW_MID,
  JP_LOW_P,
  JP_MID,
  JP_OK,
  JP_TOP,
  LIKE2,
  LOVE,
  MEAL_SNACK,
  MY_SEA,
  NEW_WORLD,
  NH_90,
  NODATA_EXP,
  NODATA_TWIN,
  OPT_PORK,
  SEASONAL_TOP,
  SG_1,
  SG_2,
  SG_3,
  SIDE_TOP,
  SNACK_1,
  SNACK_2,
  SNACK_TOP,
  TW_HOME,
  TWIN_A,
  TWIN_B,
  TWIN_C,
  VER_COMMON,
  VER_OTHER,
  todayCatalog,
  toTodayEligibilityDish,
  withFields,
  withStatus,
  type TodaySynthetic,
} from "../../../tests/taste/today-fixtures";
import { buildToday } from "./slots";

// ---- Harness ----

const NOW = "2026-12-24T12:00:00.000Z";
const DAY_MS = 86_400_000;
const ago = (days: number): string => new Date(Date.parse(NOW) - days * DAY_MS).toISOString();
/** Cook at home time limits per hunger level, in minutes (02, AC-02-06; the 12 table has no time constant). */
const TIME_LIMIT = { peckish: 15, hungry: 45, starving: 25 } as const;
const SEEDS = ["s1", "s2", "s3", "s4", "s5", "s6"];

type Hunger = keyof typeof TIME_LIMIT;
type Dated = { readonly at: string; readonly event: TasteEvent };
type Home = { readonly country: string; readonly cuisine_region: string | null };
type Kind = "home" | "familiar" | "best_match" | "explore";
interface Pick {
  readonly version_id: string;
  readonly slot_kind: Kind;
  readonly segment: "cook" | "eat";
  readonly is_home_pick: boolean;
  readonly reason: { readonly text: string; readonly loved_version_id: string | null; readonly shared_slot: SlotName | null };
}
interface Result {
  readonly cook: readonly Pick[];
  readonly eat: readonly Pick[];
  readonly home: { readonly status: string; readonly note: string | null };
}

const CN: readonly Home[] = [{ country: "CN", cuisine_region: "China" }];
const JP: Home = { country: "JP", cuisine_region: "East Asia" };

const answer = (d: TodaySynthetic, a: "crave" | "would_order" | "wouldnt_order", days = 30, chips?: unknown[]): Dated => ({
  at: ago(days),
  event: { kind: "answer", version_id: d.version_id, answer: a, ...(chips ? { chips } : {}) } as TasteEvent,
});
const LOVED: readonly Dated[] = [answer(LOVE, "crave")];

interface Opts {
  dishes?: readonly TodaySynthetic[];
  homes?: readonly Home[];
  events?: readonly Dated[];
  hunger?: Hunger;
  rules?: Partial<UserRules>;
  seed?: string;
}

function run(o: Opts = {}): Result {
  const rules: UserRules = { ...makeRules(), ...o.rules };
  return buildToday({
    hunger: o.hunger ?? "hungry",
    seed: o.seed ?? "s1",
    now: NOW,
    homes: o.homes ?? CN,
    events: o.events ?? LOVED,
    catalog: todayCatalog(o.dishes ?? BASE),
    isEligible: (row: unknown) => eligible(toTodayEligibilityDish(row as TodaySynthetic), rules).ok,
  }) as unknown as Result;
}

const picks = (r: Result): Pick[] => [...r.cook, ...r.eat];
const ids = (r: Result): string[] => picks(r).map((p) => p.version_id);
const ofKind = (r: Result, k: Kind): string[] => picks(r).filter((p) => p.slot_kind === k).map((p) => p.version_id).sort();
const vids = (...ds: TodaySynthetic[]): string[] => ds.map((d) => d.version_id).sort();
const without = (ds: readonly TodaySynthetic[], ...out: TodaySynthetic[]) => ds.filter((d) => !out.includes(d));
const replace = (ds: readonly TodaySynthetic[], old: TodaySynthetic, next: TodaySynthetic) =>
  ds.map((d) => (d === old ? next : d));
const rowOf = (dishes: readonly TodaySynthetic[], id: string): TodaySynthetic => {
  const d = dishes.find((x) => x.version_id === id);
  if (!d) throw new Error(`no row ${id}`);
  return d;
};
const kindCounts = (r: Result) => {
  const c: Record<string, number> = {};
  for (const p of picks(r)) c[p.slot_kind] = (c[p.slot_kind] ?? 0) + 1;
  return c;
};

// ---- Six slots ----

describe("six slots: 1 home, 1 familiar, 2 best match, 2 explore (AC-12-16, AC-02-40)", () => {
  it("fills each slot with the hand-checked dish", () => {
    const r = run();
    expect(picks(r)).toHaveLength(6);
    expect(kindCounts(r)).toEqual({ home: 1, familiar: 1, best_match: 2, explore: 2 });
    expect(ofKind(r, "home")).toEqual(vids(HOME_1));
    expect(ofKind(r, "familiar")).toEqual(vids(LOVE));
    expect(ofKind(r, "best_match")).toEqual(vids(TWIN_A, TWIN_B));
    expect(ofKind(r, "explore")).toEqual(vids(EXP_1, EXP_2));
    expect(r.home).toEqual({ status: "guaranteed", note: null });
  });

  it("no dish, concept or family appears twice, for every seed (AC-02-04, AC-12-23)", () => {
    for (const seed of SEEDS) {
      const r = run({ seed });
      const rows = ids(r).map((id) => rowOf(BASE, id));
      expect(new Set(ids(r)).size, seed).toBe(6);
      expect(new Set(rows.map((d) => d.concept_id)).size, seed).toBe(6);
      expect(new Set(rows.map((d) => d.family)).size, seed).toBe(6);
    }
  });

  it("is deterministic: the same input gives the same picks", () => {
    expect(run({ seed: "x" })).toEqual(run({ seed: "x" }));
  });

  it("the home pick carries the Taste of home tag (AC-02-11)", () => {
    const home = picks(run()).find((p) => p.slot_kind === "home");
    expect(home?.is_home_pick).toBe(true);
  });
});

// ---- Family rule ----

describe("no two picks share a family (AC-12-16, AC-12-23)", () => {
  it("a best match in the family of a higher best match is skipped for the next dish of another family", () => {
    const dishes = replace(BASE, TWIN_B, withFields(TWIN_B, { family: TWIN_A.family }));
    const r = run({ dishes });
    expect(ids(r)).not.toContain(TWIN_B.version_id);
    expect(ofKind(r, "best_match")).toEqual(vids(TWIN_A, TWIN_C));
  });

  it("a best match in the home pick's family is skipped", () => {
    const dishes = replace(BASE, TWIN_A, withFields(TWIN_A, { family: HOME_1.family }));
    const r = run({ dishes });
    expect(ofKind(r, "home")).toEqual(vids(HOME_1));
    expect(ids(r)).not.toContain(TWIN_A.version_id);
    expect(ofKind(r, "best_match")).toEqual(vids(TWIN_B, TWIN_C));
  });

  it("a best match in the familiar pick's family is skipped", () => {
    const dishes = replace(BASE, TWIN_A, withFields(TWIN_A, { family: LOVE.family }));
    const r = run({ dishes });
    expect(ofKind(r, "familiar")).toEqual(vids(LOVE));
    expect(ids(r)).not.toContain(TWIN_A.version_id);
    expect(ofKind(r, "best_match")).toEqual(vids(TWIN_B, TWIN_C));
  });

  it("an explore dish in a best match's family is skipped", () => {
    const dishes = replace(BASE, EXP_1, withFields(EXP_1, { family: TWIN_A.family }));
    const r = run({ dishes });
    expect(ids(r)).not.toContain(EXP_1.version_id);
    expect(ofKind(r, "explore")).toContain(EXP_2.version_id);
    expect(ofKind(r, "explore")).toHaveLength(2);
  });
});

// ---- Home slot ----

describe("home slot (AC-12-27, AC-02-11 to AC-02-13)", () => {
  it("China home: the highest china_tier that has a dish (everyday), not a higher-scoring well_known dish", () => {
    const r = run();
    expect(ofKind(r, "home")).toEqual(vids(HOME_1));
    expect(picks(r).find((p) => p.version_id === CN_WELL.version_id)?.slot_kind).not.toBe("home");
  });

  it("China home: falls to well_known, then regional, then rare when the tiers above have no eligible dish", () => {
    const egg = (ds: readonly TodaySynthetic[], ...bad: TodaySynthetic[]) =>
      ds.map((d) => (bad.includes(d) ? withStatus(d, "egg_free", "unknown") : d));
    const rules = { dietary: ["egg_free"] as const };
    expect(ofKind(run({ dishes: egg(BASE, HOME_1, HOME_2), rules }), "home")).toEqual(vids(CN_WELL));
    expect(ofKind(run({ dishes: egg(BASE, HOME_1, HOME_2, CN_WELL), rules }), "home")).toEqual(vids(CN_REG));
    // The rare row has P(eaten) 0.27: the China tier pool has no P(eaten) floor.
    expect(ofKind(run({ dishes: egg(BASE, HOME_1, HOME_2, CN_WELL, CN_REG), rules }), "home")).toEqual(vids(CN_RARE));
  });

  it("an HK home uses the China tiers, Taiwanese rows included (AC-12-09)", () => {
    const hk = [{ country: "HK", cuisine_region: "China" }];
    expect(ofKind(run({ homes: hk }), "home")).toEqual(vids(HOME_1));
    expect(ofKind(run({ homes: hk, dishes: [...BASE, TW_HOME] }), "home")).toEqual(vids(TW_HOME));
  });

  it("another home: that home's dishes with P(eaten) >= P_FAMILIAR_MIN, highest score", () => {
    const r = run({ homes: [JP], dishes: [...BASE, JP_LOW_P, JP_MID, JP_OK] });
    // JP_LOW_P scores higher (0.6893) but has P 0.36 < P_FAMILIAR_MIN; JP_MID 0.6333 at P 0.405 beats JP_OK.
    expect(ofKind(r, "home")).toEqual(vids(JP_MID));
    expect(K.P_FAMILIAR_MIN).toBe(0.4);
  });

  // Owner decision 2026-12-25 (option A): a non-China home whose eligible dishes all sit below P_FAMILIAR_MIN still
  // gets a home pick: the highest-scoring eligible home dish, tagged Taste of home (AC-12-27, AC-02-11).
  it("another home with every eligible dish below P_FAMILIAR_MIN: the highest-scoring one is the home pick, tagged", () => {
    // Three JP rows (no region fallback): JP_LOW_P 0.6893 at P 0.36, JP_LOW_MID 0.6333 at P 0.27, JP_LOW_FAR 0.484 at P 0.18.
    const r = run({ homes: [JP], dishes: [...BASE, JP_LOW_P, JP_LOW_MID, JP_LOW_FAR] });
    expect(ofKind(r, "home")).toEqual(vids(JP_LOW_P));
    expect(picks(r).find((p) => p.version_id === JP_LOW_P.version_id)?.is_home_pick).toBe(true);
    expect(r.home).toEqual({ status: "guaranteed", note: null });
    expect(picks(r)).toHaveLength(6);
    // Control: once one eligible JP dish reaches P_FAMILIAR_MIN, it is preferred over a higher-scoring lower-P dish.
    const c = run({ homes: [JP], dishes: [...BASE, JP_LOW_P, JP_MID, JP_LOW_FAR] });
    expect(ofKind(c, "home")).toEqual(vids(JP_MID));
    expect(picks(c).find((p) => p.version_id === JP_LOW_P.version_id)?.slot_kind).not.toBe("home");
  });

  it("the P_FAMILIAR_MIN check counts eligible dishes only: an ineligible high-P home dish does not block the fallback", () => {
    const rules = { dietary: ["egg_free"] as const };
    const r = run({
      homes: [JP],
      rules,
      dishes: [...BASE, withStatus(JP_MID, "egg_free", "unknown"), JP_LOW_P, JP_LOW_FAR],
    });
    expect(ids(r)).not.toContain(JP_MID.version_id);
    expect(ofKind(r, "home")).toEqual(vids(JP_LOW_P));
    expect(r.home.status).toBe("guaranteed");
  });

  it("the below-P_FAMILIAR_MIN fallback never takes an ineligible home dish (real eligible())", () => {
    const rules = { dietary: ["egg_free"] as const };
    const bad = (d: TodaySynthetic) => withStatus(d, "egg_free", "unknown");
    // The top-scoring low-P dish has unknown egg status: the fallback skips it for the next eligible one.
    const r = run({ homes: [JP], rules, dishes: [...BASE, bad(JP_LOW_P), JP_LOW_MID, JP_LOW_FAR] });
    expect(ids(r)).not.toContain(JP_LOW_P.version_id);
    expect(ofKind(r, "home")).toEqual(vids(JP_LOW_MID));
    expect(r.home.status).toBe("guaranteed");
    // Every JP row ineligible: no home pick, no tag, the note, still six picks, and none of them shows.
    const none = run({ homes: [JP], rules, dishes: [...BASE, bad(JP_LOW_P), bad(JP_LOW_MID), bad(JP_LOW_FAR)] });
    expect(picks(none)).toHaveLength(6);
    for (const d of [JP_LOW_P, JP_LOW_MID, JP_LOW_FAR]) expect(ids(none)).not.toContain(d.version_id);
    expect(picks(none).some((p) => p.is_home_pick || p.slot_kind === "home")).toBe(false);
    expect(none.home).toEqual({ status: "no_eligible_home_dish", note: "No dishes from home fit your rules right now." });
  });

  it("the fallback is per home: a JP home with only low-P dishes competes with a CN home's everyday tier", () => {
    // CN everyday: HOME_1 0.6333; JP fallback: JP_LOW_P 0.6893 (P 0.36). The highest score wins across homes.
    const dishes = [...BASE, JP_LOW_P, JP_LOW_MID, JP_LOW_FAR];
    expect(ofKind(run({ homes: [...CN, JP], dishes }), "home")).toEqual(vids(JP_LOW_P));
    expect(ofKind(run({ homes: CN, dishes }), "home")).toEqual(vids(HOME_1));
  });

  it("several homes: the candidates of every home compete; the highest score wins", () => {
    const dishes = [...BASE, JP_TOP, JP_MID, JP_OK];
    expect(ofKind(run({ homes: [...CN, JP], dishes }), "home")).toEqual(vids(JP_TOP));
    expect(ofKind(run({ homes: [JP, ...CN], dishes }), "home")).toEqual(vids(JP_TOP));
    expect(ofKind(run({ homes: CN, dishes }), "home")).toEqual(vids(HOME_1));
  });

  it("fewer than HOME_REGION_FALLBACK_MIN catalog dishes from the home country: its cuisine region stands in", () => {
    expect(K.HOME_REGION_FALLBACK_MIN).toBe(3);
    const sg = [{ country: "SG", cuisine_region: "Southeast Asia" }];
    const rules = { dietary: ["egg_free"] as const };
    const bad = (d: TodaySynthetic) => withStatus(d, "egg_free", "unknown");
    const world = without(BASE, TWIN_B, TWIN_C); // no other Southeast Asian rows
    // Two Singapore rows (both ineligible): the region fallback is on and the Malaysian row is the home pick.
    const r = run({ homes: sg, rules, dishes: [...world, bad(SG_1), bad(SG_2), MY_SEA] });
    expect(ofKind(r, "home")).toEqual(vids(MY_SEA));
    expect(picks(r).find((p) => p.version_id === MY_SEA.version_id)?.is_home_pick).toBe(true);
    expect(r.home.status).toBe("guaranteed");
    // Three Singapore rows: no fallback, and none is eligible, so no home pick and the note shows.
    const r3 = run({ homes: sg, rules, dishes: [...world, bad(SG_1), bad(SG_2), bad(SG_3), MY_SEA] });
    expect(ofKind(r3, "home")).toEqual([]);
    expect(picks(r3).some((p) => p.is_home_pick)).toBe(false);
    expect(r3.home).toEqual({ status: "no_eligible_home_dish", note: "No dishes from home fit your rules right now." });
  });

  it("a user who skipped home gets a third best match and no Taste of home tag", () => {
    const r = run({ homes: [] });
    expect(kindCounts(r)).toEqual({ familiar: 1, best_match: 3, explore: 2 });
    expect(ofKind(r, "best_match")).toEqual(vids(TWIN_A, TWIN_B, TWIN_C));
    expect(ofKind(r, "explore")).toEqual(vids(EXP_1, EXP_2));
    expect(picks(r).some((p) => p.is_home_pick)).toBe(false);
    expect(r.home).toEqual({ status: "no_home", note: null });
  });

  it("no eligible home dish: no tag, no guarantee, the note, and still six picks", () => {
    const dishes = BASE.map((d) => (d.country === "CN" ? withStatus(d, "egg_free", "unknown") : d));
    const r = run({ dishes, rules: { dietary: ["egg_free"] } });
    expect(picks(r)).toHaveLength(6);
    expect(picks(r).some((p) => p.is_home_pick || p.slot_kind === "home")).toBe(false);
    expect(r.home).toEqual({ status: "no_eligible_home_dish", note: "No dishes from home fit your rules right now." });
  });

  it("a Wouldn't order home dish is ranked lower (HOME_1 0.3075 < HOME_2 0.4747), never excluded", () => {
    const events = [...LOVED, answer(HOME_1, "wouldnt_order")];
    expect(ofKind(run({ events }), "home")).toEqual(vids(HOME_2));
    // The only everyday dish stays the home pick: Wouldn't order never excludes (AC-12-12).
    expect(ofKind(run({ events, dishes: without(BASE, HOME_2) }), "home")).toEqual(vids(HOME_1));
  });

  it("Don't show again excludes the dish: the home pick moves on", () => {
    const events = [...LOVED, answer(HOME_1, "wouldnt_order", 30, [{ kind: "dont_show_again" }])];
    const r = run({ events });
    expect(ids(r)).not.toContain(HOME_1.version_id);
    expect(ofKind(r, "home")).toEqual(vids(HOME_2));
  });

  it("the profile is the replay of the stored events: a Don't show again moved to Would order no longer excludes", () => {
    const dishes = without(BASE, HOME_2);
    const dontShow = answer(HOME_1, "wouldnt_order", 40, [{ kind: "dont_show_again" }]);
    const moved: Dated = { at: ago(35), event: { kind: "list_move", version_id: HOME_1.version_id, to: "would_order" } };
    // CN_WELL is a twin of HOME_1 (sim 0.84 >= TWIN_SIM), so it is hidden too and the regional row is the home pick.
    expect(similarity(CN_WELL, HOME_1)).toBeGreaterThanOrEqual(K.TWIN_SIM);
    expect(ofKind(run({ dishes, events: [...LOVED, dontShow] }), "home")).toEqual(vids(CN_REG));
    expect(ofKind(run({ dishes, events: [...LOVED, dontShow, moved] }), "home")).toEqual(vids(HOME_1));
  });
});

// ---- Familiar slot ----

describe("familiar slot (AC-12-16)", () => {
  it("the user's Liked dish rested FAMILIAR_REST_DAYS or more (exactly 14 days counts)", () => {
    expect(K.FAMILIAR_REST_DAYS).toBe(14);
    expect(ofKind(run({ events: [answer(LOVE, "crave", 14)] }), "familiar")).toEqual(vids(LOVE));
    expect(ofKind(run({ events: [answer(LOVE, "would_order", 30)] }), "familiar")).toEqual(vids(LOVE));
  });

  it("a Liked dish answered 13 days ago rests: the fallback (other country, P >= P_FAMILIAR_MIN, score + P) fills it", () => {
    const r = run({ events: [answer(LOVE, "crave", 13)] });
    expect(ids(r)).not.toContain(LOVE.version_id);
    expect(ofKind(r, "familiar")).toEqual(vids(TWIN_A));
    expect(ofKind(r, "best_match")).toEqual(vids(TWIN_B, TWIN_C));
  });

  it("a Liked dish eaten (Eat this) 5 days ago rests even though it was answered 30 days ago", () => {
    const eaten: Dated = { at: ago(5), event: { kind: "eat_this", version_id: LOVE.version_id } };
    const r = run({ events: [...LOVED, eaten] });
    expect(ids(r)).not.toContain(LOVE.version_id);
    expect(ofKind(r, "familiar")).toEqual(vids(TWIN_A));
  });

  it("of two rested Liked dishes the higher score wins; a resting one gives way to the other", () => {
    const dishes = [...BASE, LIKE2];
    const both = run({ dishes, events: [answer(LOVE, "crave"), answer(LIKE2, "would_order")] });
    expect(ofKind(both, "familiar")).toEqual(vids(LOVE));
    expect(ids(both)).not.toContain(LIKE2.version_id);
    const loveResting = run({ dishes, events: [answer(LIKE2, "would_order", 30), answer(LOVE, "crave", 5)] });
    expect(ofKind(loveResting, "familiar")).toEqual(vids(LIKE2));
    expect(ids(loveResting)).not.toContain(LOVE.version_id);
  });

  it("a new user gets the other-country dish with the highest P(eaten), never a home-country dish", () => {
    const r = run({ dishes: NEW_WORLD, events: [] });
    expect(ofKind(r, "familiar")).toEqual(vids(NH_90));
    expect(rowOf(NEW_WORLD, ofKind(r, "familiar")[0]).country).not.toBe("CN");
  });

  it("a new user with no home also gets the highest P(eaten) dish", () => {
    expect(ofKind(run({ dishes: NEW_WORLD, events: [], homes: [] }), "familiar")).toEqual(vids(NH_90));
  });
});

// ---- Best match and explore ----

describe("best match and explore (AC-12-16)", () => {
  it("best match never takes an answered dish", () => {
    const r = run({ events: [...LOVED, answer(TWIN_A, "would_order", 3)] });
    expect(ids(r)).not.toContain(TWIN_A.version_id);
    expect(ofKind(r, "best_match")).toContain(TWIN_B.version_id);
  });

  it("best match and explore need P(eaten) >= P_FLOOR: no-data dishes (P 0.035) never fill them", () => {
    const r = run({ dishes: [...BASE, NODATA_TWIN, NODATA_EXP] });
    expect(ids(r)).not.toContain(NODATA_TWIN.version_id);
    expect(ids(r)).not.toContain(NODATA_EXP.version_id);
    expect(ofKind(r, "best_match")).toEqual(vids(TWIN_A, TWIN_B));
    expect(ofKind(r, "explore")).toEqual(vids(EXP_1, EXP_2));
  });

  it("above the floor P(eaten) does not rank best match: TWIN_A at P 0.175 stays; at P 0.14 it is out", () => {
    const at = (pop: number) => run({ dishes: replace(BASE, TWIN_A, withFields(TWIN_A, { pop_global: pop })) });
    expect(ofKind(at(0.25), "best_match")).toEqual(vids(TWIN_A, TWIN_B));
    expect(ids(at(0.2))).not.toContain(TWIN_A.version_id);
  });

  it("explore takes only patterns the user has not answered; a higher-scoring answered-pattern dish is not explore", () => {
    for (const seed of SEEDS) {
      const r = run({ seed });
      for (const id of ofKind(r, "explore")) expect(rowOf(BASE, id).pattern, seed).not.toBe(LOVE.pattern);
      expect(ids(r), seed).not.toContain(TWIN_C.version_id); // 0.7453 beats EXP_1, but its pattern is answered
    }
  });

  it("explore is ranked by score; P(eaten) only breaks ties", () => {
    const dishes = [...without(BASE, EXP_1, EXP_2), EXP_SAME_HI, EXP_SAME_MID, EXP_SAME_LO, EXP_LOWER];
    // Equal scores 0.7173 with P 0.63 / 0.42 / 0.21, and EXP_LOWER at 0.6613 with P 0.63.
    expect(ofKind(run({ dishes }), "explore")).toEqual(vids(EXP_SAME_HI, EXP_SAME_MID));
  });
});

// ---- Filters shared with Swipe ----

describe("filters before the slots (AC-12-12, AC-12-15, AC-12-24)", () => {
  it("no bitter-led dish before the user has answered one (control: after one, it shows)", () => {
    const dishes = [...BASE, BITTER_TWIN, BITTER_ANSWERED];
    for (const seed of SEEDS) expect(ids(run({ dishes, seed })), seed).not.toContain(BITTER_TWIN.version_id);
    const after = run({ dishes, events: [...LOVED, answer(BITTER_ANSWERED, "would_order")] });
    expect(ids(after)).toContain(BITTER_TWIN.version_id);
  });

  it("a Too spicy ceiling hides hotter dishes (control: without the chip the hot twin is a best match)", () => {
    const dishes = [...BASE, HOT_TWIN, HOT_SRC];
    const chip = answer(HOT_SRC, "wouldnt_order", 30, [{ kind: "too_much", dim: "chili_heat" }]);
    expect(ids(run({ dishes, events: [...LOVED, chip] }))).not.toContain(HOT_TWIN.version_id);
    expect(ofKind(run({ dishes }), "best_match")).toEqual(vids(TWIN_A, HOT_TWIN));
  });

  it("twins of a Don't show again dish are hidden even when that dish is no Today candidate (full catalog)", () => {
    const dishes = [...BASE, EXCL, EXCL_TWIN];
    expect(ofKind(run({ dishes }), "explore")).toEqual(vids(EXP_1, EXCL_TWIN));
    const r = run({ dishes, events: [...LOVED, answer(EXCL, "wouldnt_order", 30, [{ kind: "dont_show_again" }])] });
    expect(ids(r)).not.toContain(EXCL_TWIN.version_id);
    expect(ids(r)).not.toContain(EXCL.version_id);
  });

  it("an avoid ingredient hides every dish that needs it; optional is fine", () => {
    const chip = answer(FILLERS[0], "wouldnt_order", 30, [{ kind: "avoid_ingredient", ingredient: "pork" }]);
    const dishes = [...BASE, OPT_PORK];
    const r = run({ dishes, events: [...LOVED, chip] });
    for (const id of ids(r)) {
      const g = rowOf(dishes, id).flavour_grammar;
      const required = [...g.base, ...g.body, ...g.accent].filter((i) => !i.optional).map((i) => i.ingredient);
      expect(required, id).not.toContain("pork");
    }
    expect(ids(r)).toContain(OPT_PORK.version_id);
  });

  it("only the common version of a concept shows when the user chose none", () => {
    const dishes = [...BASE, VER_COMMON, VER_OTHER];
    for (const seed of SEEDS) expect(ids(run({ dishes, seed })), seed).not.toContain(VER_OTHER.version_id);
  });
});

// ---- Hunger and meal roles ----

describe("hunger and meal roles (AC-02-05)", () => {
  it("Hungry and Starving: only meal_eligible dishes; Peckish also takes a snack", () => {
    const dishes = [...BASE, SNACK_TOP];
    expect(ids(run({ dishes, hunger: "hungry" }))).not.toContain(SNACK_TOP.version_id);
    expect(ids(run({ dishes, hunger: "starving" }))).not.toContain(SNACK_TOP.version_id);
    expect(ids(run({ dishes, hunger: "peckish" }))).toContain(SNACK_TOP.version_id);
  });

  it("Hungry: a meal-eligible snack is a pick like any main", () => {
    expect(ofKind(run({ dishes: [...BASE, MEAL_SNACK] }), "best_match")).toContain(MEAL_SNACK.version_id);
  });

  it("sides, desserts and seasonal dishes never appear, at any hunger level", () => {
    const dishes = [...BASE, SIDE_TOP, DESSERT_TOP, SEASONAL_TOP];
    for (const hunger of ["peckish", "hungry", "starving"] as const) {
      const shown = ids(run({ dishes, hunger }));
      for (const d of [SIDE_TOP, DESSERT_TOP, SEASONAL_TOP]) expect(shown, `${hunger} ${d.version_id}`).not.toContain(d.version_id);
    }
  });

  it("Peckish prefers snacks and small plates over higher-scoring mains", () => {
    const dishes = [...BASE, SNACK_1, SNACK_2];
    expect(ofKind(run({ dishes, hunger: "peckish" }), "best_match")).toEqual(vids(SNACK_1, SNACK_2));
    const hungry = ids(run({ dishes, hunger: "hungry" }));
    expect(hungry).not.toContain(SNACK_1.version_id);
    expect(hungry).not.toContain(SNACK_2.version_id);
  });
});

// ---- Cook at home / Eat out ----

describe("3 cook / 3 eat out by the hunger level's time limit (AC-12-17, AC-02-40, AC-02-04)", () => {
  it("Hungry (45 min), all 30 min: 3 + 3; the home pick and the two highest-ranked go to Cook at home", () => {
    const r = run();
    expect(r.cook.map((p) => p.version_id).sort()).toEqual(vids(HOME_1, LOVE, TWIN_A));
    expect(r.eat.map((p) => p.version_id).sort()).toEqual(vids(TWIN_B, EXP_1, EXP_2));
    expect(r.cook.every((p) => p.segment === "cook") && r.eat.every((p) => p.segment === "eat")).toBe(true);
  });

  it("Starving (25 min), all 30 min: nothing can be cooked, so all six are Eat out", () => {
    const r = run({ hunger: "starving" });
    expect(r.cook).toHaveLength(0);
    expect(r.eat).toHaveLength(6);
  });

  it("Starving with two 20-minute dishes: those two cook, the other four eat out", () => {
    const dishes = replace(replace(BASE, TWIN_B, withFields(TWIN_B, { make_time_min: 20 })), EXP_2, withFields(EXP_2, { make_time_min: 20 }));
    const r = run({ dishes, hunger: "starving" });
    expect(r.cook.map((p) => p.version_id).sort()).toEqual(vids(TWIN_B, EXP_2));
    expect(r.eat).toHaveLength(4);
  });

  it("a home pick that cannot be cooked in time goes to Eat out", () => {
    const dishes = replace(BASE, HOME_1, withFields(HOME_1, { make_time_min: 60 }));
    const r = run({ dishes });
    expect(r.eat.find((p) => p.version_id === HOME_1.version_id)?.slot_kind).toBe("home");
    expect(r.cook.map((p) => p.version_id).sort()).toEqual(vids(LOVE, TWIN_A, TWIN_B));
    expect(r.eat.map((p) => p.version_id).sort()).toEqual(vids(HOME_1, EXP_1, EXP_2));
  });

  it("Peckish (15 min): a 15-minute dish is within the limit, a 20-minute one is not", () => {
    const dishes = replace(replace(BASE, TWIN_A, withFields(TWIN_A, { make_time_min: 15 })), TWIN_B, withFields(TWIN_B, { make_time_min: 20 }));
    const r = run({ dishes, hunger: "peckish" });
    expect(r.cook.map((p) => p.version_id)).toEqual([TWIN_A.version_id]);
    expect(r.eat).toHaveLength(5);
  });

  it("for every hunger and seed: cook picks fit the limit; an eat-out pick that fits only when cook is full", () => {
    const times = [10, 15, 20, 25, 30, 45, 60];
    const dishes = BASE.map((d, i) => withFields(d, { make_time_min: times[i % times.length] }));
    for (const hunger of ["peckish", "hungry", "starving"] as const) {
      for (const seed of SEEDS) {
        const r = run({ dishes, hunger, seed });
        const limit = TIME_LIMIT[hunger];
        const time = (p: Pick) => rowOf(dishes, p.version_id).make_time_min;
        expect(picks(r), `${hunger} ${seed}`).toHaveLength(6);
        expect(r.cook.length).toBeLessThanOrEqual(3);
        for (const p of r.cook) expect(time(p), `${hunger} ${seed} ${p.version_id}`).toBeLessThanOrEqual(limit);
        if (r.eat.some((p) => time(p) <= limit)) expect(r.cook, `${hunger} ${seed}`).toHaveLength(3);
        const home = picks(r).find((p) => p.slot_kind === "home");
        if (home) expect(home.segment).toBe(time(home) <= limit ? "cook" : "eat");
      }
    }
  });
});

// ---- Template reason ----

const BANNED = /\d|%|score|algorithm|\bAI\b|model|exotic|strange|weird|surprisingly/i;

describe("template reason from the slot shared with the nearest loved dish (AC-12-18, AC-02-18, AC-02-19)", () => {
  it("names the nearest loved dish and a slot the pick shares with it; no number, score or model word", () => {
    const r = run();
    for (const p of picks(r).filter((x) => x.version_id !== LOVE.version_id)) {
      const row = rowOf(BASE, p.version_id);
      expect(p.reason.loved_version_id, p.version_id).toBe(LOVE.version_id);
      const slot = p.reason.shared_slot as SlotName;
      expect(SLOT_NAMES, p.version_id).toContain(slot);
      expect(row.slots[slot], `${p.version_id} ${slot}`).toBe(LOVE.slots[slot]);
      expect(p.reason.text, p.version_id).toContain(LOVE.name);
      expect(p.reason.text, p.version_id).not.toMatch(BANNED);
    }
  });

  it("with two loved dishes, each reason uses the anchor with the highest weight x similarity", () => {
    const dishes = [...BASE, LIKE2];
    const events = [answer(LOVE, "crave"), answer(LIKE2, "would_order")];
    const catalog = todayCatalog(dishes);
    const profile = replay(createProfile({ home_countries: ["CN"] }), events.map((e) => e.event), catalog);
    const r = run({ dishes, events });
    for (const p of picks(r).filter((x) => !profile.anchors.some((a) => a.version_id === x.version_id))) {
      const x = rowOf(dishes, p.version_id);
      const best = [...profile.anchors].sort(
        (a, b) =>
          b.weight * similarity(x, rowOf(dishes, b.version_id)) - a.weight * similarity(x, rowOf(dishes, a.version_id)),
      )[0];
      expect(p.reason.loved_version_id, p.version_id).toBe(best.version_id);
    }
  });

  it("a new user's reason names no loved dish and still reads as dish words", () => {
    for (const p of picks(run({ dishes: NEW_WORLD, events: [] }))) {
      expect(p.reason.loved_version_id).toBeNull();
      expect(p.reason.shared_slot).toBeNull();
      expect(p.reason.text.length).toBeGreaterThan(0);
      expect(p.reason.text).not.toMatch(BANNED);
    }
  });
});
