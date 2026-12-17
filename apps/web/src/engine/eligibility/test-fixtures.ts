// Test-only helpers: dish/rule builders, a seeded synthetic catalog and a reader for the real seed
// catalog (`data/seed/catalog/dishes.csv`). Imported only by *.test.ts files.
import { readFileSync } from "node:fs";
import path from "node:path";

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
  type UserRules,
} from "../types";

export const SEED_CATALOG_PATH = path.resolve(__dirname, "../../../../../data/seed/catalog/dishes.csv");

/** All 13 statuses set to one value. */
export function allStatuses(status: DietaryStatus): DietaryStatuses {
  return Object.fromEntries(DIETARY_RULES.map((rule) => [rule, status])) as DietaryStatuses;
}

const ZERO_FLAVOUR = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0])) as Record<FlavourDimension, number>;

/** A catalog dish that is `compatible` for every rule unless overridden. */
export function makeDish(
  overrides: Partial<Omit<Dish, "dietary">> & { dietary?: Partial<Record<DietaryRule, DietaryStatus>> } = {},
): Dish {
  const { dietary, ...rest } = overrides;
  return {
    dishId: "TEST-001/ref",
    conceptId: "TEST-001",
    source: "catalog",
    batch: "test",
    canonicalName: "Test dish",
    variantLabel: null,
    region: "Test",
    subregion: null,
    countryCode: null,
    mealRole: "main",
    isGated: false,
    isEligibleAfterConsensus: false,
    ratingSource: "llm_draft",
    labelVersion: "test",
    flavour: ZERO_FLAVOUR,
    hiddenIngredientRisks: null,
    flavourGrammar: { base: [], body: [{ ingredient: "rice", prominence: 1, drives: [] }], accent: [] },
    numbingLevel: null,
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    ...rest,
    dietary: { ...allStatuses("compatible"), ...dietary },
  };
}

export function makeRules(dietary: readonly DietaryRule[] = []): UserRules {
  return { dietary, heat: "extra_hot", numbing: "bring_the_tingle", skipTerms: [], notForMe: [] };
}

/** Deterministic PRNG (mulberry32) so property tests are reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A synthetic catalog where every rule takes every status with equal probability. */
export function syntheticCatalog(n: number, seed: number): Dish[] {
  const rand = seededRandom(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  return Array.from({ length: n }, (_, i) =>
    makeDish({
      dishId: `SYN-${i}`,
      source: rand() < 0.05 ? "llm_lookup" : "catalog",
      dietary: Object.fromEntries(DIETARY_RULES.map((r) => [r, pick(DIETARY_STATUSES)])),
    }),
  );
}

/** A seeded random subset of the 13 rules. */
export function randomRuleSet(rand: () => number): DietaryRule[] {
  return DIETARY_RULES.filter(() => rand() < 0.3);
}

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, embedded commas and newlines). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, j) => [h, r[j] ?? ""])));
}

/**
 * CSV status column for each rule. The seed catalog has no shellfish, egg or soy columns yet;
 * the pipeline sets those to `unknown` until labelled (AC-11-13), so this reader does the same.
 */
const SEED_STATUS_COLUMN: Record<DietaryRule, string | null> = {
  vegetarian: "veg_status",
  vegan: "vegan_status",
  halal: "halal_status",
  pork_free: "pork_status",
  dairy_free: "dairy_status",
  egg_free: null,
  fish_free: "fish_status",
  shellfish_free: null,
  tree_nut_free: "treenut_status",
  peanut_free: "peanut_status",
  gluten_free: "gluten_status",
  soy_free: null,
  sesame_free: "sesame_status",
};

/** Reads the real seed catalog into `Dish` objects. Status cells are passed through unchanged. */
export function loadSeedCatalog(): Dish[] {
  return parseCsv(readFileSync(SEED_CATALOG_PATH, "utf8")).map((r) => {
    const dietary = Object.fromEntries(
      DIETARY_RULES.map((rule) => {
        const column = SEED_STATUS_COLUMN[rule];
        return [rule, column === null ? "unknown" : r[column]];
      }),
    ) as DietaryStatuses;
    return {
      dishId: r.dish_id,
      conceptId: r.concept_id,
      source: "catalog",
      batch: r.batch || null,
      canonicalName: r.canonical_name,
      variantLabel: r.variant_label || null,
      region: r.region,
      subregion: r.subregion || null,
      countryCode: null,
      mealRole: r.meal_role as MealRole,
      isGated: r.gated === "True",
      isEligibleAfterConsensus: r.eligible_after_consensus === "True",
      ratingSource: r.rating_source,
      labelVersion: r.label_version,
      flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, Number(r[d])])) as Record<FlavourDimension, number>,
      dietary,
      hiddenIngredientRisks: r.hidden_ingredient_risks || null,
      flavourGrammar: JSON.parse(r.flavour_grammar) as FlavourGrammar,
      numbingLevel: null,
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
    };
  });
}
