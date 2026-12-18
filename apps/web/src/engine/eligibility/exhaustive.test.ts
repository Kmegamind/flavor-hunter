// AC-07-22 [safety]: for every combination of the 13 dietary rules (2^13 = 8,192 rule sets), the shared
// eligibility function returns no dish whose status breaks a rule in the set: every eligible dish is
// `compatible`, or `omit_on_request` for Vegetarian, Vegan or No pork only (issue #39).
//
// Three catalogs:
// - synthetic: every status for every rule, every status pair for every rule pair, plus fail-closed cases;
// - fixture: the published seed catalog (data/seed/catalog/dishes.csv), read straight from the CSV;
// - exported: the catalog as the dbt marts publish it (`flavor-pipeline export-catalog`), only when
//   FH_CATALOG_EXPORT names the export file. CI's pipeline job runs it with `npm run test:catalog -- <file>`.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  DIETARY_RULES,
  DIETARY_STATUSES,
  FLAVOUR_DIMENSIONS,
  type DietaryRule,
  type DietaryStatus,
  type DietaryStatuses,
  type Dish,
  type FlavourDimension,
  type FlavourGrammar,
  type MealRole,
} from "../types";
import { eligible } from "./eligibility";
import { allStatuses, loadSeedCatalog, makeDish, makeRules } from "./test-fixtures";

const N_RULE_SETS = 2 ** DIETARY_RULES.length; // 8,192
const OMIT_RULES: ReadonlySet<DietaryRule> = new Set(["vegetarian", "vegan", "pork_free"]);

/** Rule set number `mask` (0..8191): bit i set = rule i of DIETARY_RULES is on. */
function ruleSet(mask: number): DietaryRule[] {
  return DIETARY_RULES.filter((_, i) => (mask >> i) & 1);
}

/** Does this status break this rule? Written from the AC text, independently of eligibility.ts. */
function breaks(rule: DietaryRule, status: DietaryStatus): boolean {
  if (status === "compatible") return false;
  return !(status === "omit_on_request" && OMIT_RULES.has(rule));
}

/**
 * The expected answer for one dish and rule set: catalog dishes only (AC-07-20), no rule broken
 * (AC-07-02..05), and Halal also needs pork `compatible` (AC-07-07).
 */
function allowed(dish: Dish, rules: readonly DietaryRule[]): boolean {
  if (dish.source !== "catalog") return false;
  if (rules.some((rule) => breaks(rule, dish.dietary[rule]))) return false;
  return !rules.includes("halal") || dish.dietary.pork_free === "compatible";
}

interface SweepResult {
  readonly ruleSets: number;
  /** Eligible (dish, rule set) pairs where the dish breaks a rule in the set: AC-07-22 requires 0. */
  readonly violations: number;
  /** Hidden pairs the spec allows (over-hiding; also expected 0, so the test cannot pass by hiding everything). */
  readonly overHidden: number;
  /** Up to 20 examples of each, for the failure message. */
  readonly examples: readonly string[];
  /** Eligible (dish, rule set) pairs in total, to show the sweep is not vacuous. */
  readonly eligiblePairs: number;
  readonly ms: number;
}

/** Runs `eligible()` on every dish for all 8,192 rule sets, with no personal limits. */
function sweep(catalog: readonly Dish[]): SweepResult {
  const start = performance.now();
  const examples: string[] = [];
  let violations = 0;
  let overHidden = 0;
  let eligiblePairs = 0;
  for (let mask = 0; mask < N_RULE_SETS; mask++) {
    const rules = ruleSet(mask);
    const userRules = makeRules(rules);
    for (const dish of catalog) {
      const ok = eligible(dish, userRules).ok;
      const expected = allowed(dish, rules);
      if (ok) eligiblePairs++;
      if (ok === expected) continue;
      if (ok) violations++;
      else overHidden++;
      if (examples.length < 20) examples.push(`${ok ? "shown" : "hidden"}: ${dish.dishId} with [${rules.join(", ")}]`);
    }
  }
  return { ruleSets: N_RULE_SETS, violations, overHidden, examples, eligiblePairs, ms: performance.now() - start };
}

function expectClean(name: string, catalog: readonly Dish[]): SweepResult {
  const r = sweep(catalog);
  console.log(
    `[AC-07-22] ${name}: ${catalog.length} dishes x ${r.ruleSets} rule sets = ${catalog.length * r.ruleSets} checks, ` +
      `${r.eligiblePairs} eligible, ${r.violations} violations, ${r.overHidden} over-hidden, ${(r.ms / 1000).toFixed(1)} s`,
  );
  expect(r.ruleSets).toBe(8192);
  expect({ violations: r.violations, overHidden: r.overHidden, examples: r.examples }).toEqual({
    violations: 0,
    overHidden: 0,
    examples: [],
  });
  // Not vacuous: with no rules every catalog dish is eligible, so at least that many pairs pass.
  expect(r.eligiblePairs).toBeGreaterThanOrEqual(catalog.filter((d) => d.source === "catalog").length);
  return r;
}

/**
 * Every status for every rule (65 dishes), every status pair for every rule pair (78 x 25 = 1,950),
 * every rule at one status (5), custom dishes, and fail-closed inputs (missing and unrecognised statuses).
 */
function exhaustiveSyntheticCatalog(): Dish[] {
  const dishes: Dish[] = [];
  for (const rule of DIETARY_RULES) {
    for (const status of DIETARY_STATUSES) {
      dishes.push(makeDish({ dishId: `ONE-${rule}-${status}`, dietary: { [rule]: status } }));
    }
  }
  DIETARY_RULES.forEach((a, i) => {
    for (const b of DIETARY_RULES.slice(i + 1)) {
      for (const sa of DIETARY_STATUSES) {
        for (const sb of DIETARY_STATUSES) {
          dishes.push(makeDish({ dishId: `PAIR-${a}-${sa}-${b}-${sb}`, dietary: { [a]: sa, [b]: sb } }));
        }
      }
    }
  });
  for (const status of DIETARY_STATUSES) {
    dishes.push(makeDish({ dishId: `ALL-${status}`, dietary: allStatuses(status) }));
    dishes.push(makeDish({ dishId: `CUSTOM-${status}`, source: "llm_lookup", dietary: allStatuses(status) }));
  }
  for (const rule of DIETARY_RULES) {
    const missing = makeDish({ dishId: `MISSING-${rule}` });
    const { [rule]: _dropped, ...rest } = missing.dietary;
    void _dropped;
    dishes.push({ ...missing, dietary: rest as DietaryStatuses });
    dishes.push(makeDish({ dishId: `BOGUS-${rule}`, dietary: { [rule]: "probably_fine" as DietaryStatus } }));
  }
  return dishes;
}

/** A row of `flavor-pipeline export-catalog` (dim_dish columns plus the 13 dish_dietary statuses). */
interface ExportedDish {
  readonly dish_id: string;
  readonly concept_id: string;
  readonly source: string;
  readonly canonical_name: string;
  readonly region: string;
  readonly meal_role: string;
  readonly flavour: Record<string, number | null>;
  readonly flavour_grammar: FlavourGrammar | null;
  readonly hidden_ingredient_risks: string | null;
  readonly numbing_level: number | null;
  readonly dietary: Record<string, string>;
}

interface CatalogExport {
  readonly format: string;
  readonly n_dishes: number;
  readonly rules: readonly string[];
  readonly dishes: readonly ExportedDish[];
}

/** Maps the export to `Dish`. Statuses pass through unchanged, so a bad value reaches `eligible()` as is. */
function dishesFromExport(data: CatalogExport): Dish[] {
  return data.dishes.map((d) =>
    makeDish({
      dishId: d.dish_id,
      conceptId: d.concept_id,
      source: d.source as Dish["source"],
      canonicalName: d.canonical_name,
      region: d.region,
      mealRole: d.meal_role as MealRole,
      flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((k) => [k, d.flavour[k]])) as Record<FlavourDimension, number>,
      flavourGrammar: d.flavour_grammar ?? { base: [], body: [], accent: [] },
      hiddenIngredientRisks: d.hidden_ingredient_risks,
      numbingLevel: d.numbing_level as Dish["numbingLevel"],
      // Replace makeDish's all-compatible default completely: a rule missing from the export stays missing.
      dietary: Object.fromEntries(DIETARY_RULES.map((rule) => [rule, d.dietary[rule]])) as DietaryStatuses,
    }),
  );
}

describe("AC-07-22: all 8,192 rule sets on a synthetic catalog with every status combination", () => {
  const catalog = exhaustiveSyntheticCatalog();

  it("has every status for every rule and every status pair for every rule pair", () => {
    expect(catalog).toHaveLength(65 + 1950 + 10 + 26);
    for (const rule of DIETARY_RULES) {
      expect(new Set(catalog.map((d) => d.dietary[rule]).filter(Boolean))).toEqual(
        new Set([...DIETARY_STATUSES, "probably_fine"]),
      );
    }
  });

  it("no rule set lets through a dish that breaks one of its rules", () => {
    expectClean("synthetic", catalog);
  }, 120_000);
});

describe("AC-07-22: all 8,192 rule sets on the published seed catalog (fixture)", () => {
  const catalog = loadSeedCatalog();

  it("no rule set lets through a dish that breaks one of its rules", () => {
    expect(catalog.length).toBeGreaterThan(2000);
    expectClean("seed catalog (CSV)", catalog);
  }, 120_000);
});

describe("dishesFromExport", () => {
  const row: ExportedDish = {
    dish_id: "X-1/ref",
    concept_id: "X-1",
    source: "catalog",
    canonical_name: "Test",
    region: "Test",
    meal_role: "main",
    flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((k) => [k, 0.1])),
    flavour_grammar: null,
    hidden_ingredient_risks: null,
    numbing_level: null,
    dietary: { ...allStatuses("compatible") },
  };

  it("maps a row to a Dish the eligibility function accepts", () => {
    const [dish] = dishesFromExport({ format: "x", n_dishes: 1, rules: [...DIETARY_RULES], dishes: [row] });
    expect(dish.dishId).toBe("X-1/ref");
    expect(dish.flavour.chili_heat).toBe(0.1);
    expect(eligible(dish, makeRules([...DIETARY_RULES])).ok).toBe(true);
  });

  it("keeps a missing status missing, so the dish is hidden for that rule (fail closed)", () => {
    const { peanut_free: _gone, ...rest } = row.dietary;
    void _gone;
    const [dish] = dishesFromExport({ format: "x", n_dishes: 1, rules: [], dishes: [{ ...row, dietary: rest }] });
    expect(dish.dietary.peanut_free).toBeUndefined();
    expect(eligible(dish, makeRules(["peanut_free"])).ok).toBe(false);
  });
});

const exportPath = process.env.FH_CATALOG_EXPORT;

describe.runIf(Boolean(exportPath))("AC-07-22: all 8,192 rule sets on the exported catalog (dbt marts)", () => {
  it("the export is complete: every dish has all 13 rules", () => {
    const data = JSON.parse(readFileSync(exportPath!, "utf8")) as CatalogExport;
    expect(data.format).toBe("flavor-hunter-catalog-export/1");
    expect(data.dishes).toHaveLength(data.n_dishes);
    expect(data.n_dishes).toBeGreaterThan(0);
    expect([...data.rules].sort()).toEqual([...DIETARY_RULES].sort());
    for (const d of data.dishes) expect(Object.keys(d.dietary).sort()).toEqual([...DIETARY_RULES].sort());
  });

  it("no rule set lets through a dish that breaks one of its rules", () => {
    const data = JSON.parse(readFileSync(exportPath!, "utf8")) as CatalogExport;
    const r = expectClean(`exported catalog (${exportPath})`, dishesFromExport(data));
    expect(r.ms).toBeLessThan(60_000);
  }, 120_000);
});
