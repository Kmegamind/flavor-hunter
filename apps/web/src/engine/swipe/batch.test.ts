// buildBatch (#46): AC-03-01 composition and country spacing, AC-03-02 [safety] rules and exclusions,
// AC-03-03 gated dishes, AC-03-04 short batch and out of cards.
import { describe, expect, it } from "vitest";

import { eligible } from "../eligibility/eligibility";
import { loadSeedCatalog, makeDish, makeRules, randomRuleSet, seededRandom, syntheticCatalog } from "../eligibility/test-fixtures";
import { DIETARY_RULES, HEAT_LEVELS, NUMBING_SETTINGS, type Dish, type MealRole, type UserRules } from "../types";
import { BATCH_SIZE, GATED_UNLOCK_CURIOUS, buildBatch, courseSlot, orderBySpacing, spacingKey, type SwipeUser } from "./batch";

const COUNTRIES = ["JP", "TH", "MX", "IT", "IN", "ET", "PE", "TR", "KR", "VN", "FR", "MA"];

function dish(i: number, mealRole: MealRole, extra: Partial<Dish> = {}): Dish {
  const country = COUNTRIES[i % COUNTRIES.length];
  return makeDish({ dishId: `D-${i}`, conceptId: `C-${i}`, mealRole, countryCode: country, region: `R-${country}`, ...extra });
}

/** 60 mains, 20 snacks, 10 sides, 10 small plates, 20 desserts, 5 seasonal across 12 countries. */
function catalog(): Dish[] {
  const out: Dish[] = [];
  let i = 0;
  const add = (role: MealRole, n: number) => {
    for (let k = 0; k < n; k += 1) out.push(dish(i++, role));
  };
  add("main", 60);
  add("snack", 20);
  add("side", 10);
  add("small plate", 10);
  add("dessert", 20);
  add("seasonal", 5);
  return out;
}

function user(overrides: Partial<SwipeUser> = {}): SwipeUser {
  return { rules: makeRules(), seenDishIds: [], ledgerDishIds: [], stampedDishIds: [], curiousCount: 0, ...overrides };
}

function byId(dishes: readonly Dish[]): Map<string, Dish> {
  return new Map(dishes.map((d) => [d.dishId, d]));
}

function expectNoAdjacentCountry(ids: readonly string[], index: Map<string, Dish>): void {
  for (let i = 1; i < ids.length; i += 1) {
    const a = index.get(ids[i - 1] as string) as Dish;
    const b = index.get(ids[i] as string) as Dish;
    expect(spacingKey(a), `positions ${i - 1} and ${i}`).not.toBe(spacingKey(b));
  }
}

describe("courseSlot", () => {
  it("maps meal roles to the 6 / 2 / 2 slots (seasonal is a top-up only)", () => {
    expect(courseSlot("main")).toBe("main");
    expect(courseSlot("snack")).toBe("small");
    expect(courseSlot("side")).toBe("small");
    expect(courseSlot("small plate")).toBe("small");
    expect(courseSlot("dessert")).toBe("sweet");
    expect(courseSlot("seasonal")).toBe("other");
  });
});

describe("buildBatch composition (AC-03-01)", () => {
  it("builds 10 cards: 6 mains, 2 snacks/small plates/sides, 2 desserts", () => {
    const dishes = catalog();
    const index = byId(dishes);
    const batch = buildBatch(user(), dishes, "seed-1");
    expect(batch.dishIds).toHaveLength(BATCH_SIZE);
    expect(batch.outOfCards).toBe(false);
    const slots = batch.dishIds.map((id) => courseSlot((index.get(id) as Dish).mealRole));
    expect(slots.filter((s) => s === "main")).toHaveLength(6);
    expect(slots.filter((s) => s === "small")).toHaveLength(2);
    expect(slots.filter((s) => s === "sweet")).toHaveLength(2);
    expect(new Set(batch.dishIds).size).toBe(BATCH_SIZE);
  });

  it("tops up from other courses when a slot has too few dishes, still 10 cards", () => {
    const dishes = catalog().filter((d) => d.mealRole !== "dessert");
    const index = byId(dishes);
    const batch = buildBatch(user(), dishes, "seed-2");
    expect(batch.dishIds).toHaveLength(BATCH_SIZE);
    expect(batch.dishIds.every((id) => (index.get(id) as Dish).mealRole !== "dessert")).toBe(true);
  });

  it("spreads cards across cuisines: no country appears more than twice when 12 are available", () => {
    const dishes = catalog();
    const index = byId(dishes);
    for (let s = 0; s < 50; s += 1) {
      const batch = buildBatch(user(), dishes, `spread-${s}`);
      const counts = new Map<string, number>();
      for (const id of batch.dishIds) {
        const key = spacingKey(index.get(id) as Dish);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
    }
  });

  it("never puts two dishes from the same country in a row, across many seeds", () => {
    const dishes = catalog();
    const index = byId(dishes);
    for (let s = 0; s < 200; s += 1) expectNoAdjacentCountry(buildBatch(user(), dishes, `adj-${s}`).dishIds, index);
  });

  it("keeps the spacing rule even when one country dominates the pool", () => {
    // 30 Japanese mains and only 3 dishes from elsewhere: at most 4 cards can be arranged without a repeat.
    const dishes = [
      ...Array.from({ length: 30 }, (_, i) => dish(i, "main", { countryCode: "JP", region: "East Asia" })),
      dish(100, "main", { countryCode: "TH", region: "Southeast Asia" }),
      dish(101, "dessert", { countryCode: "MX", region: "Latin America" }),
      dish(102, "snack", { countryCode: "IT", region: "Europe" }),
    ];
    const index = byId(dishes);
    const batch = buildBatch(user(), dishes, "dominant");
    expectNoAdjacentCountry(batch.dishIds, index);
    expect(batch.dishIds.length).toBe(7);
  });

  it("orders a selection whose countries arrive clustered so no two neighbours share a country", () => {
    const at = (i: number, countryCode: string) => dish(i, "main", { countryCode });
    const selection = [at(1, "JP"), at(2, "JP"), at(3, "JP"), at(4, "TH"), at(5, "TH"), at(6, "MX"), at(7, "MX")];
    const ordered = orderBySpacing(selection);
    expect(ordered).toHaveLength(selection.length);
    expectNoAdjacentCountry(
      ordered.map((d) => d.dishId),
      byId(selection),
    );
  });

  it("treats dishes with no country by their region for spacing", () => {
    const a = makeDish({ dishId: "A", countryCode: null, region: "West Africa" });
    const b = makeDish({ dishId: "B", countryCode: null, region: "West Africa" });
    expect(spacingKey(a)).toBe(spacingKey(b));
    expect(spacingKey(a)).not.toBe(spacingKey(makeDish({ dishId: "C", countryCode: "GH", region: "West Africa" })));
  });

  it("is deterministic for a seed and varies across seeds", () => {
    const dishes = catalog();
    expect(buildBatch(user(), dishes, "same").dishIds).toEqual(buildBatch(user(), dishes, "same").dishIds);
    const distinct = new Set(Array.from({ length: 10 }, (_, s) => buildBatch(user(), dishes, `v-${s}`).dishIds.join(",")));
    expect(distinct.size).toBeGreaterThan(1);
  });
});

describe("buildBatch exclusions (AC-03-02) [safety]", () => {
  it("never shows a dish that breaks a strict rule or has unknown composition for it", () => {
    const dishes = catalog().map((d, i) =>
      i % 3 === 0 ? { ...d, dietary: { ...d.dietary, vegan: "unknown" as const } } : i % 3 === 1 ? { ...d, dietary: { ...d.dietary, vegan: "not_compatible" as const } } : d,
    );
    const rules = makeRules(["vegan"]);
    const index = byId(dishes);
    for (let s = 0; s < 30; s += 1) {
      const batch = buildBatch(user({ rules }), dishes, `vegan-${s}`);
      expect(batch.dishIds.length).toBeGreaterThan(0);
      for (const id of batch.dishIds) expect((index.get(id) as Dish).dietary.vegan).toBe("compatible");
    }
  });

  it("applies heat ceiling, numbing, skip terms and Not for me through the shared eligibility function", () => {
    const dishes = catalog().map((d, i) => ({
      ...d,
      flavour: { ...d.flavour, chili_heat: i % 2 === 0 ? 0.9 : 0 },
      numbingLevel: (i % 5 === 0 ? 2 : 0) as 0 | 2,
      flavourGrammar: i % 7 === 0 ? { base: [], body: [{ ingredient: "cilantro", prominence: 1, drives: [] }], accent: [] } : d.flavourGrammar,
    }));
    const rules: UserRules = { dietary: [], heat: "mild", numbing: "no_numbing", skipTerms: ["cilantro"], notForMe: ["D-1", "D-3"] };
    for (let s = 0; s < 30; s += 1) {
      const batch = buildBatch(user({ rules }), dishes, `limits-${s}`);
      for (const id of batch.dishIds) {
        const d = dishes.find((x) => x.dishId === id) as Dish;
        expect(eligible(d, rules).ok).toBe(true);
        expect(d.flavour.chili_heat).toBe(0);
        expect(d.numbingLevel).toBe(0);
        expect(rules.notForMe).not.toContain(id);
      }
    }
  });

  it("excludes dishes seen in an earlier batch, in any ledger list, or stamped", () => {
    const dishes = catalog();
    const all = dishes.map((d) => d.dishId);
    const seenDishIds = all.slice(0, 40);
    const ledgerDishIds = all.slice(40, 70);
    const stampedDishIds = all.slice(70, 100);
    const excluded = new Set([...seenDishIds, ...ledgerDishIds, ...stampedDishIds]);
    for (let s = 0; s < 30; s += 1) {
      const batch = buildBatch(user({ seenDishIds, ledgerDishIds, stampedDishIds }), dishes, `seen-${s}`);
      for (const id of batch.dishIds) expect(excluded.has(id)).toBe(false);
    }
  });

  it("never shows custom (AI-looked-up) dishes", () => {
    const dishes = catalog().map((d, i) => (i % 2 === 0 ? { ...d, source: "llm_lookup" as const } : d));
    const batch = buildBatch(user(), dishes, "custom");
    for (const id of batch.dishIds) expect(dishes.find((d) => d.dishId === id)?.source).toBe("catalog");
  });

  it("property: every card is eligible for random rule sets and limits on synthetic and seed catalogs", () => {
    const rand = seededRandom(46);
    const synthetic = syntheticCatalog(400, 46).map((d, i) => ({
      ...d,
      countryCode: COUNTRIES[i % COUNTRIES.length] as string,
      mealRole: (["main", "main", "main", "snack", "dessert", "side"] as const)[i % 6],
      flavour: { ...d.flavour, chili_heat: rand() },
      numbingLevel: ([0, 1, 2, null] as const)[i % 4],
    }));
    const seed = loadSeedCatalog();
    for (const [dishes, runs] of [[synthetic, 150], [seed, 40]] as const) {
      const index = byId(dishes);
      for (let s = 0; s < runs; s += 1) {
        const rules: UserRules = {
          dietary: randomRuleSet(rand),
          heat: HEAT_LEVELS[Math.floor(rand() * HEAT_LEVELS.length)] as UserRules["heat"],
          numbing: NUMBING_SETTINGS[Math.floor(rand() * NUMBING_SETTINGS.length)] as UserRules["numbing"],
          skipTerms: rand() < 0.3 ? ["peanut"] : [],
          notForMe: [],
        };
        const batch = buildBatch(user({ rules, curiousCount: rand() < 0.5 ? 5 : 0 }), dishes, `prop-${s}`);
        for (const id of batch.dishIds) {
          const d = index.get(id) as Dish;
          expect(eligible(d, rules).ok, `${id} under ${rules.dietary.join("+")}`).toBe(true);
          for (const rule of rules.dietary) {
            expect(DIETARY_RULES).toContain(rule);
            expect(["compatible", "omit_on_request"]).toContain(d.dietary[rule]);
          }
        }
      }
    }
  }, 30_000);
});

describe("buildBatch gated dishes (AC-03-03)", () => {
  const gated = catalog().map((d, i) => (i % 2 === 0 ? { ...d, isGated: true } : d));

  it("hides gated dishes until the user has made 3 Curious swipes", () => {
    for (const curiousCount of [0, 1, GATED_UNLOCK_CURIOUS - 1]) {
      for (let s = 0; s < 20; s += 1) {
        const batch = buildBatch(user({ curiousCount }), gated, `g-${curiousCount}-${s}`);
        for (const id of batch.dishIds) expect(gated.find((d) => d.dishId === id)?.isGated).toBe(false);
      }
    }
  });

  it("allows gated dishes once 3 Curious swipes are reached", () => {
    const onlyGated = gated.filter((d) => d.isGated);
    expect(buildBatch(user({ curiousCount: GATED_UNLOCK_CURIOUS - 1 }), onlyGated, "x").dishIds).toHaveLength(0);
    expect(buildBatch(user({ curiousCount: GATED_UNLOCK_CURIOUS }), onlyGated, "x").dishIds).toHaveLength(BATCH_SIZE);
  });
});

describe("buildBatch short batches (AC-03-04)", () => {
  it("is as long as what remains when fewer than 10 eligible unseen dishes are left", () => {
    const dishes = catalog();
    const keep = new Set(["D-0", "D-61", "D-101"]); // a main, a snack, a dessert, all different countries
    const seenDishIds = dishes.map((d) => d.dishId).filter((id) => !keep.has(id));
    const batch = buildBatch(user({ seenDishIds }), dishes, "short");
    expect([...batch.dishIds].sort()).toEqual([...keep].sort());
    expect(batch.outOfCards).toBe(false);
  });

  it("returns an empty batch flagged out of cards when nothing is left", () => {
    const dishes = catalog();
    const batch = buildBatch(user({ seenDishIds: dishes.map((d) => d.dishId) }), dishes, "none");
    expect(batch.dishIds).toEqual([]);
    expect(batch.outOfCards).toBe(true);
    expect(buildBatch(user(), [], "empty").outOfCards).toBe(true);
  });

  it("uses each dish once even if the catalog lists it twice", () => {
    const d = dish(0, "main");
    expect(buildBatch(user(), [d, d], "dup").dishIds).toEqual(["D-0"]);
  });
});
