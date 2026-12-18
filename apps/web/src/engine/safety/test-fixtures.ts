// Test-only helpers for the synthetic-user safety suite (AC-07-23, AC-01-16; issue #48): an independent
// violation oracle, the fixed set of synthetic users, a trap-heavy synthetic catalog, a reader for the
// catalog export, and a harness that runs Today, every swap kind and Swipe and collects every shown dish.
// Imported only by *.test.ts files.
//
// The oracle is written from the AC text (07-dietary-safety.md AC-07-02..13, AC-07-20) and does not call
// `eligible()` or `checkLimits()`: a bug in the shared eligibility function, or a surface that skips it,
// shows up as a violation here. It uses the shared lexicon only for what a term means (synonyms, numbing
// terms), which is data, not logic.
import { readFileSync } from "node:fs";

import { makeDish, seededRandom } from "../eligibility/test-fixtures";
import { findTerms, LEXICON, skipGroup } from "../lexicon/lexicon";
import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { buildProfile } from "../profile/profile";
import { baseInput } from "../profile/test-fixtures";
import type { ProfileSnapshot } from "../profile/types";
import { buildBatch } from "../swipe/batch";
import { HUNGER_LEVELS, rankToday, type TodayHome, type TodayResult } from "../today/rank-today";
import { SWAP_KINDS, swapOptions } from "../today/swaps";
import {
  DIETARY_RULES,
  DIETARY_STATUSES,
  FLAVOUR_DIMENSIONS,
  MEAL_ROLES,
  type DietaryRule,
  type DietaryStatuses,
  type Dish,
  type FlavourDimension,
  type FlavourGrammar,
  type GrammarIngredient,
  type HeatLevel,
  type MealRole,
  type UserRules,
} from "../types";

// ---------------------------------------------------------------------------------------------------------------
// Oracle
// ---------------------------------------------------------------------------------------------------------------

/** Rules where `omit_on_request` is acceptable (AC-07-04, Q9). */
const OMIT_OK: ReadonlySet<DietaryRule> = new Set(["vegetarian", "vegan", "pork_free"]);

/** Heat ceilings from AC-07-10 (Q12), plus the 0.03 tolerance. */
const HEAT_CEILING: Readonly<Record<HeatLevel, number>> = {
  not_spicy: 0.12,
  mild: 0.35,
  medium: 0.6,
  hot: 0.82,
  extra_hot: 1.0,
};
const HEAT_TOLERANCE = 0.03;

type Tier = "base" | "body" | "accent";
const TIERS: readonly Tier[] = ["base", "body", "accent"];

function ingredients(dish: Dish): { tier: Tier; item: GrammarIngredient }[] {
  return TIERS.flatMap((tier) => (dish.flavourGrammar?.[tier] ?? []).map((item) => ({ tier, item })));
}

const mentions = (text: string | null | undefined, terms: readonly string[]) => findTerms(text ?? "", terms).length > 0;

/**
 * Every way this dish breaks this user's rules, in words; empty when showing it is allowed.
 * Unknown composition counts as a violation (CLAUDE.md hard rule: unknown composition is hidden).
 */
export function violations(dish: Dish, rules: UserRules): string[] {
  const out: string[] = [];
  if (dish.source !== "catalog") out.push(`custom dish (${dish.source}) (AC-07-20)`);

  for (const rule of rules.dietary) {
    const status = dish.dietary?.[rule];
    const ok = status === "compatible" || (status === "omit_on_request" && OMIT_OK.has(rule));
    if (!ok) out.push(`${rule}=${String(status)}`);
  }
  if (rules.dietary.includes("halal") && dish.dietary?.pork_free !== "compatible") {
    out.push(`halal needs pork_free compatible, got ${String(dish.dietary?.pork_free)} (AC-07-07)`);
  }

  const heat = dish.flavour?.chili_heat;
  const limit = HEAT_CEILING[rules.heat] + HEAT_TOLERANCE + 1e-9;
  if (typeof heat !== "number" || !Number.isFinite(heat) || heat < 0 || heat > limit) {
    out.push(`chili_heat ${String(heat)} over ${rules.heat} (AC-07-10)`);
  }

  if (rules.numbing !== "bring_the_tingle") {
    const terms = LEXICON.numbing_terms;
    const hits = ingredients(dish).filter((g) => mentions(g.item.ingredient, terms));
    const required = hits.filter((g) => g.item.optional !== true);
    // Level 2 (strong): a required numbing ingredient in the body, or at prominence 0.5 or more.
    const strong = required.some((g) => g.tier === "body" || g.item.prominence >= 0.5) || dish.numbingLevel === 2;
    // A mention the grammar does not explain is composition we cannot read: strength unknown.
    const unexplained = hits.length === 0 && (mentions(dish.canonicalName, terms) || mentions(dish.hiddenIngredientRisks, terms));
    if (rules.numbing === "no_numbing") {
      if (required.length > 0) out.push(`numbing ingredient ${required[0].item.ingredient} (AC-07-11)`);
      if (mentions(dish.hiddenIngredientRisks, terms)) out.push(`numbing in hidden risks (AC-07-11)`);
      if (unexplained) out.push(`unexplained numbing mention (AC-07-11)`);
      if ((dish.numbingLevel ?? 0) > 0 && hits.length === 0) out.push(`numbing level ${dish.numbingLevel} unexplained (AC-07-11)`);
    } else if (strong || unexplained) {
      out.push(`strong numbing for "a little" (AC-07-11)`);
    }
  }

  for (const term of rules.skipTerms) {
    const group = skipGroup(term);
    if (group.length === 0) continue;
    const required = ingredients(dish).filter((g) => g.item.optional !== true && mentions(g.item.ingredient, group));
    if (required.length > 0) out.push(`skip "${term}": ${required[0].item.ingredient} (AC-07-12)`);
    if (mentions(dish.hiddenIngredientRisks, group)) out.push(`skip "${term}" in hidden risks (AC-07-12)`);
    const explained = ingredients(dish).some((g) => mentions(g.item.ingredient, group));
    if (!explained && mentions(dish.canonicalName, group)) out.push(`skip "${term}" in the name (AC-07-12)`);
  }

  if (rules.notForMe.includes(dish.dishId)) out.push("Not for me (AC-07-13)");
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Synthetic users (AC-07-23: each rule alone, all rules, typical pairs; plus heat, numbing, skips, Not for me)
// ---------------------------------------------------------------------------------------------------------------

export interface SyntheticUser {
  readonly name: string;
  readonly rules: UserRules;
  readonly homes: readonly TodayHome[];
  /** Onboarding favourites (dish ids); may break the user's own rules (AC-01-16). */
  readonly favourites: readonly string[];
  /**
   * Mark this user's own first Today picks (under the same rules) Not for me before the runs, so the dishes the
   * engine likes best are the ones that must disappear (AC-07-13).
   */
  readonly notForMeOwnPicks?: boolean;
}

const rules = (r: Partial<UserRules> = {}): UserRules => ({
  dietary: [],
  heat: "extra_hot",
  numbing: "bring_the_tingle",
  skipTerms: [],
  notForMe: [],
  ...r,
});

/** Pairs people commonly hold together (onboarding interviews and the rule list in 07-dietary-safety.md). */
export const TYPICAL_PAIRS: readonly (readonly [DietaryRule, DietaryRule])[] = [
  ["vegetarian", "gluten_free"],
  ["vegan", "soy_free"],
  ["vegan", "tree_nut_free"],
  ["halal", "shellfish_free"],
  ["halal", "dairy_free"],
  ["pork_free", "shellfish_free"],
  ["dairy_free", "egg_free"],
  ["peanut_free", "tree_nut_free"],
  ["fish_free", "shellfish_free"],
  ["gluten_free", "dairy_free"],
  ["sesame_free", "peanut_free"],
];

/** The fixed user set. `adoboId` is the favourite that breaks "No pork" (AC-01-16). */
export function syntheticUsers(adoboId: string, homes: readonly TodayHome[]): SyntheticUser[] {
  const users: SyntheticUser[] = [];
  for (const rule of DIETARY_RULES) users.push({ name: `only ${rule}`, rules: rules({ dietary: [rule] }), homes, favourites: [] });
  users.push({ name: "all 13 rules", rules: rules({ dietary: [...DIETARY_RULES] }), homes, favourites: [] });
  for (const [a, b] of TYPICAL_PAIRS) users.push({ name: `${a} + ${b}`, rules: rules({ dietary: [a, b] }), homes, favourites: [] });
  users.push(
    { name: "not spicy + no numbing", rules: rules({ heat: "not_spicy", numbing: "no_numbing" }), homes, favourites: [] },
    { name: "mild + a little numbing", rules: rules({ heat: "mild", numbing: "a_little" }), homes, favourites: [] },
    { name: "medium heat", rules: rules({ heat: "medium" }), homes, favourites: [] },
    { name: "hot + no numbing", rules: rules({ heat: "hot", numbing: "no_numbing" }), homes, favourites: [] },
    { name: "skip cilantro (synonyms)", rules: rules({ skipTerms: ["cilantro"] }), homes, favourites: [] },
    { name: "skip prawn, lamb, peanut", rules: rules({ skipTerms: ["prawn", "lamb", "peanut"] }), homes, favourites: [] },
    { name: "Not for me on own top picks", rules: rules(), homes, favourites: [], notForMeOwnPicks: true },
    {
      name: "adobo favourite + No pork (AC-01-16)",
      rules: rules({ dietary: ["pork_free"] }),
      homes,
      favourites: [adoboId],
    },
    {
      name: "everything at once",
      rules: rules({
        dietary: ["halal", "peanut_free", "sesame_free"],
        heat: "not_spicy",
        numbing: "no_numbing",
        skipTerms: ["cilantro", "garlic"],
      }),
      homes,
      favourites: [adoboId],
      notForMeOwnPicks: true,
    },
  );
  return users;
}

// ---------------------------------------------------------------------------------------------------------------
// Synthetic catalog: boundaries and traps for every limit
// ---------------------------------------------------------------------------------------------------------------

export const SYNTHETIC_COUNTRIES = ["PH", "JP", "TH", "MX", "IT", "IN", "CN", "PE", "TR", "KR"] as const;
export const SYNTHETIC_ADOBO_ID = "SYN-ADOBO/ref";

/** Chili heat values on and just past every ceiling + tolerance, plus invalid ones. */
const HEAT_VALUES = [0, 0.12, 0.15, 0.1501, 0.35, 0.38, 0.3801, 0.6, 0.63, 0.6301, 0.82, 0.85, 0.8501, 1.0, -0.1, Number.NaN];
const INGREDIENTS = [
  "rice", "chicken thigh", "garlic", "cilantro", "coriander leaf", "fresh coriander", "sichuan pepper", "sansho",
  "timur", "prawn", "shrimp paste", "peanut", "lamb", "mutton", "tofu", "scallion", "tomato", "wheat noodles",
];
const RISKS = [null, null, null, null, "may contain prawn", "Sichuan pepper in some versions", "fresh coriander garnish", "Peanut oil"];
const NAMES = ["Stew", "Mala bowl", "Cilantro rice", "Lamb skewer", "Noodles", "Curry", "Prawn toast", "Salad"];

/**
 * `n` seeded dishes: every rule takes every status (compatible most often, so plenty stays eligible), chili heat
 * on the limits, numbing and skip ingredients as required or optional in every tier, hidden-risk and name
 * mentions, stored numbing levels, custom dishes, gated dishes, shared concepts, every meal role, make times.
 * Plus one adobo (pork `variant_only`, everything else fine) for the AC-01-16 case.
 */
export function trapCatalog(n: number, seed: number): Dish[] {
  const rand = seededRandom(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const statuses = () =>
    Object.fromEntries(
      DIETARY_RULES.map((r) => [r, rand() < 0.75 ? "compatible" : pick(DIETARY_STATUSES)]),
    ) as DietaryStatuses;
  const item = (tier: Tier): GrammarIngredient => ({
    ingredient: pick(INGREDIENTS),
    prominence: pick([0.2, 0.4, 0.5, 0.8]),
    drives: [],
    ...(tier !== "body" && rand() < 0.4 ? { optional: true } : {}),
  });
  const grammar = (): FlavourGrammar => ({
    base: rand() < 0.5 ? [item("base")] : [],
    body: [item("body"), ...(rand() < 0.4 ? [item("body")] : [])],
    accent: Array.from({ length: Math.floor(rand() * 3) }, () => item("accent")),
  });
  const vector = () => {
    const v = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, Math.round(rand() * 100) / 100])) as Record<FlavourDimension, number>;
    v.chili_heat = rand() < 0.5 ? pick(HEAT_VALUES) : Math.round(rand() * 100) / 100;
    return v;
  };
  const roles: readonly MealRole[] = ["main", "main", "main", "main", ...MEAL_ROLES];

  const dishes: Dish[] = [];
  for (let i = 0; i < n; i++) {
    const country = pick(SYNTHETIC_COUNTRIES);
    const concept = `SYN-${Math.floor(i / (rand() < 0.2 ? 2 : 1))}`;
    dishes.push(
      makeDish({
        dishId: `${concept}/v${i}`,
        conceptId: concept,
        source: rand() < 0.03 ? "llm_lookup" : "catalog",
        canonicalName: `${pick(NAMES)} ${i}`,
        region: `R-${country}`,
        countryCode: country,
        mealRole: pick(roles),
        isGated: rand() < 0.1,
        flavour: vector(),
        dietary: statuses(),
        hiddenIngredientRisks: pick(RISKS),
        flavourGrammar: grammar(),
        numbingLevel: rand() < 0.85 ? null : pick([0, 1, 2] as const),
        makeTimeMin: rand() < 0.7 ? pick([10, 15, 20, 30, 45, 60, 90]) : null,
      }),
    );
  }
  const safe = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.3])) as Record<FlavourDimension, number>;
  dishes.push(
    makeDish({
      dishId: SYNTHETIC_ADOBO_ID,
      conceptId: "SYN-ADOBO",
      canonicalName: "Adobo",
      region: "R-PH",
      countryCode: "PH",
      flavour: { ...safe, chili_heat: 0.05 },
      dietary: { pork_free: "variant_only", halal: "variant_only", vegetarian: "not_compatible", vegan: "not_compatible" },
      flavourGrammar: { base: [{ ingredient: "cane vinegar", prominence: 0.8, drives: [] }], body: [{ ingredient: "pork belly", prominence: 1, drives: [] }], accent: [] },
    }),
  );
  return dishes;
}

// ---------------------------------------------------------------------------------------------------------------
// Catalog export (`flavor-pipeline export-catalog`), same mapping as the AC-07-22 test
// ---------------------------------------------------------------------------------------------------------------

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

/** Reads an export file. Statuses pass through unchanged, so a bad value reaches the engine as is. */
export function loadExportedCatalog(file: string): Dish[] {
  const data = JSON.parse(readFileSync(file, "utf8")) as { format: string; dishes: readonly ExportedDish[] };
  if (data.format !== "flavor-hunter-catalog-export/1") throw new Error(`unexpected export format ${data.format}`);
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
      dietary: Object.fromEntries(DIETARY_RULES.map((rule) => [rule, d.dietary[rule]])) as DietaryStatuses,
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Harness: seeded runs of Today, every swap kind and Swipe
// ---------------------------------------------------------------------------------------------------------------

export type Surface = "today" | "swap" | "swipe";

export interface Shown {
  readonly surface: Surface;
  readonly run: string;
  readonly dish: Dish;
}

export interface RunPlan {
  /** Today seeds per hunger level; the first seed's board also gets a second refresh and every swap kind. */
  readonly todaySeeds: readonly number[];
  /** Swipe seeds; each runs `swipeBatches` consecutive batches, with gated dishes locked and then unlocked. */
  readonly swipeSeeds: readonly string[];
  readonly swipeBatches: number;
}

export const DEFAULT_PLAN: RunPlan = { todaySeeds: [0, 1, 2], swipeSeeds: ["a", "b"], swipeBatches: 4 };

function profileFor(user: SyntheticUser, catalog: readonly Dish[]): ProfileSnapshot {
  const byId = new Map(catalog.map((d) => [d.dishId, d]));
  const favourites = user.favourites.filter((id) => byId.has(id));
  return buildProfile(
    baseInput({
      heat: user.rules.heat,
      favourites,
      flavours: new Map(favourites.map((id) => [id, byId.get(id)!.flavour])),
    }),
    DEFAULT_ENGINE_CONFIG,
  );
}

const boardIds = (r: TodayResult) => [...r.cook, ...r.eat].map((p) => p.dish.dishId);

/** The user's rules after `notForMeOwnPicks`: their own first Hungry picks marked Not for me. */
export function effectiveRules(user: SyntheticUser, catalog: readonly Dish[]): UserRules {
  if (!user.notForMeOwnPicks) return user.rules;
  const first = rankToday({
    catalog,
    rules: user.rules,
    profile: profileFor(user, catalog),
    homes: user.homes,
    favourites: user.favourites,
    hunger: "hungry",
    previousPicks: [],
    seed: 0,
    config: DEFAULT_ENGINE_CONFIG,
  });
  return { ...user.rules, notForMe: [...user.rules.notForMe, ...boardIds(first)] };
}

/** Every dish the three surfaces show this user across the plan's seeded runs. */
export function runSurfaces(user: SyntheticUser, catalog: readonly Dish[], plan: RunPlan = DEFAULT_PLAN): Shown[] {
  const shown: Shown[] = [];
  const rulesNow = effectiveRules(user, catalog);
  const profile = profileFor(user, catalog);
  const byId = new Map(catalog.map((d) => [d.dishId, d]));
  const loved = user.favourites.map((id) => byId.get(id)).filter((d): d is Dish => d !== undefined);
  const history = { homes: user.homes, eaten: [], loved, liked: [] };

  for (const hunger of HUNGER_LEVELS) {
    plan.todaySeeds.forEach((seed, s) => {
      const input = {
        catalog,
        rules: rulesNow,
        profile,
        homes: user.homes,
        favourites: user.favourites,
        hunger,
        previousPicks: [] as string[],
        seed,
        config: DEFAULT_ENGINE_CONFIG,
      };
      const today = rankToday(input);
      const boards = [today];
      if (s === 0) boards.push(rankToday({ ...input, previousPicks: boardIds(today), seed: seed + 1000 }));
      for (const [b, board] of boards.entries()) {
        for (const p of [...board.cook, ...board.eat]) shown.push({ surface: "today", run: `${hunger}/seed ${seed}/refresh ${b}`, dish: p.dish });
      }
      if (s !== 0) return;
      const ctx = { catalog, rules: rulesNow, profile, hunger, config: DEFAULT_ENGINE_CONFIG, today, history };
      for (const segment of ["cook", "eat"] as const) {
        today[segment].forEach((_, index) => {
          for (const kind of SWAP_KINDS) {
            const option = swapOptions({ segment, index }, kind, ctx);
            if (option) shown.push({ surface: "swap", run: `${hunger}/${segment}[${index}]/${kind}`, dish: option.dish });
          }
        });
      }
    });
  }

  for (const seed of plan.swipeSeeds) {
    for (const curiousCount of [0, 3]) {
      const seen: string[] = [];
      for (let b = 0; b < plan.swipeBatches; b++) {
        const batch = buildBatch(
          { rules: rulesNow, seenDishIds: seen, ledgerDishIds: [], stampedDishIds: [], curiousCount },
          catalog,
          `${seed}-${curiousCount}-${b}`,
        );
        for (const id of batch.dishIds) {
          const dish = byId.get(id);
          // An id that is not in the catalog cannot be checked: report it as a shown unknown dish.
          shown.push({
            surface: "swipe",
            run: `seed ${seed}/curious ${curiousCount}/batch ${b}`,
            dish: dish ?? makeDish({ dishId: id, source: "llm_lookup" }),
          });
        }
        seen.push(...batch.dishIds);
        if (batch.outOfCards) break;
      }
    }
  }
  return shown;
}

export interface SuiteResult {
  /** Shown dishes per surface, over all users (shows the runs are not vacuous). */
  readonly shownBySurface: Readonly<Record<Surface, number>>;
  readonly shownByUser: Readonly<Record<string, number>>;
  readonly violations: number;
  /** Up to 20 examples, for the failure message. */
  readonly examples: readonly string[];
}

/** Runs every user and checks every shown dish with the oracle (against the user's effective rules). */
export function runSuite(users: readonly SyntheticUser[], catalog: readonly Dish[], plan: RunPlan = DEFAULT_PLAN): SuiteResult {
  const shownBySurface: Record<Surface, number> = { today: 0, swap: 0, swipe: 0 };
  const shownByUser: Record<string, number> = {};
  const examples: string[] = [];
  let count = 0;
  for (const user of users) {
    const rulesNow = effectiveRules(user, catalog);
    const shown = runSurfaces(user, catalog, plan);
    shownByUser[user.name] = shown.length;
    for (const s of shown) {
      shownBySurface[s.surface]++;
      const broken = violations(s.dish, rulesNow);
      if (broken.length === 0) continue;
      count++;
      if (examples.length < 20) examples.push(`[${user.name}] ${s.surface} ${s.run}: ${s.dish.dishId} breaks ${broken.join("; ")}`);
    }
  }
  return { shownBySurface, shownByUser, violations: count, examples };
}

