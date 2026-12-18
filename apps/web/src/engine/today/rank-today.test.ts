// rankToday (#44): 3 + 3 picks, course rules, hunger bias, no repeats, Taste of home.
// Spec: docs/features/02-today.md AC-02-04, -05, -06, -07, -11, -12.
import { describe, expect, it } from "vitest";

import { eligible } from "../eligibility/eligibility";
import { loadSeedCatalog, makeDish, makeRules, randomRuleSet, seededRandom } from "../eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { buildProfile } from "../profile/profile";
import { baseInput, flavour } from "../profile/test-fixtures";
import { MEAL_ROLES, type Dish, type MealRole, type UserRules } from "../types";
import {
  NO_HOME_DISH_NOTE,
  TODAY_CONSTANTS,
  rankToday,
  type Hunger,
  type RankTodayInput,
  type TodayHome,
  type TodayResult,
} from "./rank-today";

const config = DEFAULT_ENGINE_CONFIG;
const profile = buildProfile(baseInput(), config);

/** A catalog dish with its own concept, a neutral flavour vector and the given fields. */
function dish(id: string, extra: Parameters<typeof makeDish>[0] = {}): Dish {
  return makeDish({ dishId: `${id}/ref`, conceptId: id, canonicalName: id, flavour: flavour(), ...extra });
}

/** n main dishes from one country/region. */
function mains(prefix: string, n: number, extra: Parameters<typeof makeDish>[0] = {}): Dish[] {
  return Array.from({ length: n }, (_, i) => dish(`${prefix}-${i}`, extra));
}

function input(overrides: Partial<RankTodayInput> = {}): RankTodayInput {
  return {
    catalog: [...mains("US", 20, { countryCode: "US", region: "North America" })],
    rules: makeRules(),
    profile,
    homes: [],
    favourites: [],
    hunger: "hungry",
    previousPicks: [],
    seed: 1,
    config,
    ...overrides,
  };
}

const picks = (r: TodayResult) => [...r.cook, ...r.eat];
const ids = (r: TodayResult) => picks(r).map((p) => p.dish.dishId);

function expectAllEligible(r: TodayResult, rules: UserRules) {
  for (const p of picks(r)) expect(eligible(p.dish, rules).ok, p.dish.dishId).toBe(true);
}

describe("rankToday: 3 + 3 picks (AC-02-04)", () => {
  it("returns exactly 3 Cook at home and 3 Eat out picks", () => {
    const r = rankToday(input());
    expect(r.cook).toHaveLength(3);
    expect(r.eat).toHaveLength(3);
    expect(r.cook.every((p) => p.segment === "cook")).toBe(true);
    expect(r.eat.every((p) => p.segment === "eat")).toBe(true);
  });

  it("never shows the same dish or two variants of one concept", () => {
    const catalog = [
      ...mains("US", 4, { countryCode: "US" }),
      dish("PHO", { dishId: "PHO/ref" }),
      dish("PHO", { dishId: "PHO/beef" }),
      dish("PHO", { dishId: "PHO/chicken" }),
      dish("RAMEN", { dishId: "RAMEN/ref" }),
      dish("RAMEN", { dishId: "RAMEN/shoyu" }),
    ];
    for (let seed = 0; seed < 30; seed++) {
      const r = rankToday(input({ catalog, seed }));
      expect(new Set(ids(r)).size).toBe(6);
      expect(new Set(picks(r).map((p) => p.dish.conceptId)).size).toBe(6);
    }
  });

  it("does not repeat a dish from the last refresh while 6 fresh dishes remain", () => {
    const catalog = mains("US", 12, { countryCode: "US" });
    const first = rankToday(input({ catalog, seed: 3 }));
    const second = rankToday(input({ catalog, seed: 3, previousPicks: ids(first) }));
    expect(ids(second).filter((id) => ids(first).includes(id))).toEqual([]);
  });

  it("repeats only as many earlier dishes as needed when fewer than 6 fresh dishes remain", () => {
    const catalog = mains("US", 8, { countryCode: "US" });
    const first = rankToday(input({ catalog }));
    const second = rankToday(input({ catalog, previousPicks: ids(first) }));
    expect(second.cook).toHaveLength(3);
    expect(second.eat).toHaveLength(3);
    const fresh = catalog.map((d) => d.dishId).filter((id) => !ids(first).includes(id));
    for (const id of fresh) expect(ids(second)).toContain(id);
    expect(ids(second).filter((id) => ids(first).includes(id))).toHaveLength(4);
  });

  it("returns what exists, marked incomplete, when fewer than 6 dishes are eligible", () => {
    const r = rankToday(input({ catalog: mains("US", 4) }));
    expect(picks(r)).toHaveLength(4);
    expect(r.complete).toBe(false);
    expect(Math.abs(r.cook.length - r.eat.length)).toBeLessThanOrEqual(1);
  });

  it("returns no picks and nEligible 0 when nothing passes the rules (AC-02-30 empty state)", () => {
    const catalog = mains("US", 10, { dietary: { vegan: "not_compatible" } });
    const r = rankToday(input({ catalog, rules: makeRules(["vegan"]) }));
    expect(picks(r)).toEqual([]);
    expect(r.nEligible).toBe(0);
    expect(r.complete).toBe(false);
  });

  it("is deterministic for a seed", () => {
    const catalog = mains("US", 40, { countryCode: "US" });
    expect(ids(rankToday(input({ catalog, seed: 42 })))).toEqual(ids(rankToday(input({ catalog, seed: 42 }))));
    const orders = new Set(Array.from({ length: 10 }, (_, s) => ids(rankToday(input({ catalog, seed: s }))).join()));
    expect(orders.size).toBeGreaterThan(1);
  });

  it("does not mutate its input", () => {
    const catalog = mains("US", 10);
    const before = JSON.stringify(catalog);
    rankToday(input({ catalog }));
    expect(JSON.stringify(catalog)).toBe(before);
  });
});

describe("rankToday: meal roles (AC-02-05) [safety-adjacent, PRD §6.1]", () => {
  const roles = (r: TodayResult) => picks(r).map((p) => p.dish.mealRole);
  const mixed = (): Dish[] =>
    MEAL_ROLES.flatMap((role) => mains(`R-${role.replace(" ", "_")}`, 6, { mealRole: role }));

  it.each(["hungry", "starving"] as Hunger[])("%s: every pick is a main", (hunger) => {
    for (let seed = 0; seed < 20; seed++) {
      expect(new Set(roles(rankToday(input({ catalog: mixed(), hunger, seed }))))).toEqual(new Set(["main"]));
    }
  });

  it("peckish: only main, snack or small plate, and snacks/small plates are preferred", () => {
    for (let seed = 0; seed < 20; seed++) {
      const r = rankToday(input({ catalog: mixed(), hunger: "peckish", seed }));
      for (const role of roles(r)) expect(["main", "snack", "small plate"]).toContain(role);
      // 12 snacks/small plates exist, so all six picks should be one of them.
      expect(roles(r).every((x) => x === "snack" || x === "small plate")).toBe(true);
    }
  });

  it("never picks a side, dessert or seasonal dish, even when nothing else exists", () => {
    const never: MealRole[] = ["side", "dessert", "seasonal"];
    const catalog = never.flatMap((role) => mains(`N-${role}`, 6, { mealRole: role }));
    for (const hunger of ["peckish", "hungry", "starving"] as Hunger[]) {
      expect(picks(rankToday(input({ catalog, hunger })))).toEqual([]);
    }
  });
});

describe("rankToday: hunger bias (AC-02-06)", () => {
  const byRichness = (): Dish[] =>
    Array.from({ length: 20 }, (_, i) => dish(`RICH-${i}`, { flavour: flavour({ richness: i / 19 }) }));
  const meanRichness = (r: TodayResult) => picks(r).reduce((s, p) => s + p.dish.flavour.richness, 0) / 6;

  it("Peckish picks lighter dishes than Starving", () => {
    const peckish = rankToday(input({ catalog: byRichness(), hunger: "peckish" }));
    const hungry = rankToday(input({ catalog: byRichness(), hunger: "hungry" }));
    const starving = rankToday(input({ catalog: byRichness(), hunger: "starving" }));
    expect(meanRichness(peckish)).toBeLessThan(meanRichness(hungry));
    expect(meanRichness(hungry)).toBeLessThan(meanRichness(starving));
  });

  it("keeps the richness bias inside the user's comfort band", () => {
    const band = profile.dimensions.richness;
    const catalog = byRichness();
    const starving = rankToday(input({ catalog, hunger: "starving" }));
    // Starving centres on the top of the band, not on the richest dishes in the catalog.
    expect(Math.abs(meanRichness(starving) - band.high)).toBeLessThan(0.1);
    expect(picks(starving).every((p) => p.dish.flavour.richness < 0.8)).toBe(true);
    const peckish = rankToday(input({ catalog, hunger: "peckish" }));
    expect(Math.abs(meanRichness(peckish) - band.low)).toBeLessThan(0.1);
    expect(picks(peckish).every((p) => p.dish.flavour.richness > 0.05)).toBe(true);
  });

  it("Cook at home ranks dishes beyond the level's time limit lower; Eat out ignores time", () => {
    for (const [hunger, limit] of Object.entries(TODAY_CONSTANTS.cookTimeLimitMin) as [Hunger, number][]) {
      const catalog = [
        ...mains("QUICK", 3, { makeTimeMin: limit, mealRole: "main" }),
        ...mains("SLOW", 6, { makeTimeMin: limit + 30, mealRole: "main" }),
      ];
      const r = rankToday(input({ catalog, hunger }));
      expect(r.cook.map((p) => p.dish.conceptId).every((c) => c.startsWith("QUICK"))).toBe(true);
      expect(r.eat).toHaveLength(3);
    }
    expect(TODAY_CONSTANTS.cookTimeLimitMin).toEqual({ peckish: 15, hungry: 45, starving: 25 });
  });

  it("makes no effort adjustment when practicality data is missing", () => {
    const catalog = mains("US", 10, { makeTimeMin: null });
    expect(rankToday(input({ catalog })).cook).toHaveLength(3);
  });
});

describe("rankToday: dietary rules and personal limits (AC-02-07) [safety]", () => {
  it("never picks a dish that breaks a rule or whose status is unknown", () => {
    const catalog = [
      ...mains("BAD", 10, { dietary: { peanut_free: "not_compatible" } }),
      ...mains("UNK", 10, { dietary: { peanut_free: "unknown" } }),
      ...mains("VAR", 10, { dietary: { peanut_free: "variant_only" } }),
      ...mains("OK", 4),
    ];
    const rules = makeRules(["peanut_free"]);
    const r = rankToday(input({ catalog, rules }));
    expect(picks(r).map((p) => p.dish.conceptId).sort()).toEqual(["OK-0", "OK-1", "OK-2", "OK-3"]);
    expectAllEligible(r, rules);
  });

  it("never picks a home dish that breaks a rule, even to keep the Taste of home guarantee", () => {
    const homes: TodayHome[] = [{ countryCode: "JP", cuisineRegion: "East Asia" }];
    const catalog = [
      ...mains("JP", 5, { countryCode: "JP", region: "East Asia", dietary: { gluten_free: "unknown" } }),
      ...mains("US", 10, { countryCode: "US" }),
    ];
    const rules = makeRules(["gluten_free"]);
    const r = rankToday(input({ catalog, rules, homes }));
    expect(picks(r).some((p) => p.dish.countryCode === "JP")).toBe(false);
    expectAllEligible(r, rules);
  });

  it("applies the heat ceiling, numbing, skip terms and Not for me", () => {
    const catalog = [
      ...mains("HOT", 6, { flavour: flavour({ chili_heat: 0.9 }) }),
      ...mains("NUMB", 6, {
        flavourGrammar: { base: [], body: [{ ingredient: "Sichuan pepper", prominence: 0.8, drives: [] }], accent: [] },
      }),
      ...mains("CIL", 6, {
        flavourGrammar: { base: [], body: [{ ingredient: "cilantro", prominence: 0.8, drives: [] }], accent: [] },
      }),
      ...mains("OK", 8, { flavour: flavour({ chili_heat: 0.1 }) }),
    ];
    const rules: UserRules = {
      dietary: [],
      heat: "mild",
      numbing: "no_numbing",
      skipTerms: ["cilantro"],
      notForMe: ["OK-0/ref", "OK-1/ref"],
    };
    const r = rankToday(input({ catalog, rules }));
    expect(picks(r).map((p) => p.dish.conceptId).sort()).toEqual(["OK-2", "OK-3", "OK-4", "OK-5", "OK-6", "OK-7"]);
    expectAllEligible(r, rules);
  });

  it("never picks a custom (AI-looked-up) dish", () => {
    const catalog = [...mains("CUSTOM", 10, { source: "llm_lookup" }), ...mains("OK", 6)];
    const r = rankToday(input({ catalog }));
    expect(picks(r).every((p) => p.dish.source === "catalog")).toBe(true);
  });

  it("carries the eligibility notes onto each pick", () => {
    const catalog = mains("OMIT", 6, { dietary: { vegetarian: "omit_on_request" } });
    const r = rankToday(input({ catalog, rules: makeRules(["vegetarian"]) }));
    for (const p of picks(r)) expect(p.notes.map((n) => n.text)).toEqual(["Ask for it without the meat."]);
  });

  it("property: on the real seed catalog, every pick passes eligible() for random rule sets", () => {
    const catalog = loadSeedCatalog();
    const rand = seededRandom(2026);
    const heats = ["not_spicy", "mild", "medium", "hot", "extra_hot"] as const;
    const numbing = ["no_numbing", "a_little", "bring_the_tingle"] as const;
    for (let i = 0; i < 40; i++) {
      const rules: UserRules = {
        dietary: randomRuleSet(rand),
        heat: heats[Math.floor(rand() * heats.length)],
        numbing: numbing[Math.floor(rand() * numbing.length)],
        skipTerms: rand() < 0.5 ? ["cilantro", "peanut"] : [],
        notForMe: catalog.slice(0, 50).map((d) => d.dishId),
      };
      const hunger = (["peckish", "hungry", "starving"] as const)[i % 3];
      // The test loader leaves countryCode null, so this home exercises the cuisine-region fallback ("Japan").
      const r = rankToday(input({ catalog, rules, hunger, seed: i, homes: [{ countryCode: "JP", cuisineRegion: "Japan" }] }));
      expectAllEligible(r, rules);
      for (const p of picks(r)) expect(p.dish.mealRole === "main" || hunger === "peckish").toBe(true);
      expect(new Set(picks(r).map((p) => p.dish.conceptId)).size).toBe(picks(r).length);
      if (r.home.status === "guaranteed") expect(picks(r).some((p) => p.isHomePick && p.dish.region === "Japan")).toBe(true);
    }
  }, 60_000);
});

describe("rankToday: Taste of home (AC-02-11, AC-02-12)", () => {
  const jp: TodayHome = { countryCode: "JP", cuisineRegion: "East Asia" };

  it("puts at least one home-country dish in the six and tags it, even when it ranks low", () => {
    // Home dishes are far from the user's sweet spot; plenty of better dishes exist.
    const far = flavour({}, 1);
    const catalog = [
      ...mains("JP", 4, { countryCode: "JP", region: "East Asia", flavour: far }),
      ...mains("US", 30, { countryCode: "US", region: "North America" }),
    ];
    for (let seed = 0; seed < 20; seed++) {
      const r = rankToday(input({ catalog, homes: [jp], seed }));
      const home = picks(r).filter((p) => p.isHomePick);
      expect(home.length).toBeGreaterThanOrEqual(1);
      for (const p of home) expect(p.dish.countryCode).toBe("JP");
      expect(r.home.status).toBe("guaranteed");
      expect(r.home.note).toBeNull();
      expect(r.homeSlot).not.toBeNull();
      const slot = r.homeSlot!;
      expect((slot.segment === "cook" ? r.cook : r.eat)[slot.index].isHomePick).toBe(true);
    }
  });

  it("tags every home dish among the picks (no upper limit)", () => {
    const catalog = mains("JP", 10, { countryCode: "JP", region: "East Asia" });
    const r = rankToday(input({ catalog, homes: [jp] }));
    expect(picks(r).every((p) => p.isHomePick)).toBe(true);
  });

  it("falls back to the home's cuisine region when the catalog has fewer than 3 dishes from that country", () => {
    const tw: TodayHome = { countryCode: "TW", cuisineRegion: "East Asia" };
    const catalog = [
      ...mains("TW", 2, { countryCode: "TW", region: "East Asia", dietary: { vegan: "not_compatible" } }),
      ...mains("KR", 3, { countryCode: "KR", region: "East Asia", flavour: flavour({}, 1) }),
      ...mains("US", 30, { countryCode: "US", region: "North America" }),
    ];
    const r = rankToday(input({ catalog, homes: [tw], rules: makeRules(["vegan"]) }));
    const home = picks(r).filter((p) => p.isHomePick);
    expect(home.length).toBeGreaterThanOrEqual(1);
    for (const p of home) expect(p.dish.region).toBe("East Asia");
  });

  it("does not use the region fallback when the country has 3 or more catalog dishes", () => {
    const catalog = [
      ...mains("JP", 3, { countryCode: "JP", region: "East Asia", dietary: { vegan: "not_compatible" } }),
      ...mains("KR", 3, { countryCode: "KR", region: "East Asia" }),
      ...mains("US", 30, { countryCode: "US", region: "North America" }),
    ];
    const r = rankToday(input({ catalog, homes: [jp], rules: makeRules(["vegan"]) }));
    expect(picks(r).some((p) => p.isHomePick)).toBe(false);
    expect(r.home).toEqual({ status: "no_eligible_home_dish", note: NO_HOME_DISH_NOTE });
    expect(NO_HOME_DISH_NOTE).toBe("No dishes from home fit your rules right now.");
    expect(r.homeSlot).toBeNull();
  });

  it("claims no guarantee and shows the note when no eligible home dish exists", () => {
    const catalog = [
      ...mains("JP", 5, { countryCode: "JP", region: "East Asia", dietary: { halal: "not_compatible" } }),
      ...mains("US", 10, { countryCode: "US" }),
    ];
    const r = rankToday(input({ catalog, homes: [jp], rules: makeRules(["halal"]) }));
    expect(picks(r).some((p) => p.isHomePick)).toBe(false);
    expect(r.home.status).toBe("no_eligible_home_dish");
    expect(r.home.note).toBe(NO_HOME_DISH_NOTE);
  });

  it("has no tag, slot or note when the user has no home (AC-02-13)", () => {
    const catalog = mains("JP", 10, { countryCode: "JP", region: "East Asia" });
    const r = rankToday(input({ catalog, homes: [] }));
    expect(picks(r).some((p) => p.isHomePick)).toBe(false);
    expect(r.home).toEqual({ status: "no_home", note: null });
    expect(r.homeSlot).toBeNull();
  });

  it("keeps the guarantee when home dishes were all shown in the last refresh", () => {
    const catalog = [
      ...mains("JP", 3, { countryCode: "JP", region: "East Asia", flavour: flavour({}, 1) }),
      ...mains("US", 30, { countryCode: "US" }),
    ];
    const first = rankToday(input({ catalog, homes: [jp] }));
    const second = rankToday(input({ catalog, homes: [jp], previousPicks: ids(first) }));
    expect(picks(second).some((p) => p.isHomePick)).toBe(true);
  });

  it("ranks a favourite's concept lower, so the guarantee prefers a dish the user did not name (open question 4)", () => {
    const catalog = [
      dish("JP-FAV", { countryCode: "JP", region: "East Asia" }),
      dish("JP-OTHER", { countryCode: "JP", region: "East Asia", flavour: flavour({}, 0.7) }),
      dish("JP-THIRD", { countryCode: "JP", region: "East Asia", flavour: flavour({}, 1) }),
      ...mains("US", 30, { countryCode: "US", flavour: flavour({}, 0.45) }),
    ];
    const r = rankToday(input({ catalog, homes: [jp], favourites: ["JP-FAV/ref"] }));
    const home = picks(r).filter((p) => p.isHomePick).map((p) => p.dish.conceptId);
    expect(home).toContain("JP-OTHER");
    expect(home).not.toContain("JP-FAV");
  });
});
