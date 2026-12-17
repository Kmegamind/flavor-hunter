// Shared engine types: the catalog contract (one `Dish` per row of the dish marts) and the
// user's rules. Every engine module (eligibility, ranking, swipe, recipes) imports from here,
// so later issues add types only in their own folders.
//
// Column names follow the dbt staging/mart models in `pipeline/dbt/models/` (snake_case in SQL,
// camelCase here). Spec: docs/features/07-dietary-safety.md and docs/features/11-data-model.md.

/**
 * The five dietary statuses, from most to least permissive. A status answers
 * "can a person following this rule eat this dish?". `unknown` is never treated as compatible.
 */
export const DIETARY_STATUSES = [
  "compatible",
  "omit_on_request",
  "unknown",
  "variant_only",
  "not_compatible",
] as const;
export type DietaryStatus = (typeof DIETARY_STATUSES)[number];

/**
 * The 13 v1 dietary rules: four diets plus the US "big 9" allergens.
 * Names match `rule` in the dbt model `stg_catalog__dietary`.
 */
export const DIETARY_RULES = [
  "vegetarian",
  "vegan",
  "halal",
  "pork_free",
  "dairy_free",
  "egg_free",
  "fish_free",
  "shellfish_free",
  "tree_nut_free",
  "peanut_free",
  "gluten_free",
  "soy_free",
  "sesame_free",
] as const;
export type DietaryRule = (typeof DIETARY_RULES)[number];

/** One status per rule. `fish_free` is the legacy fish status, which covers fish and shellfish (Q11). */
export type DietaryStatuses = Readonly<Record<DietaryRule, DietaryStatus>>;

export const MEAL_ROLES = ["main", "snack", "dessert", "side", "small plate", "seasonal"] as const;
export type MealRole = (typeof MEAL_ROLES)[number];

/** The 17 flavour and texture dimensions, each on a 0–1 scale. */
export const FLAVOUR_DIMENSIONS = [
  "sweet",
  "salty",
  "sour_citrus",
  "sour_ferment",
  "umami",
  "richness",
  "chili_heat",
  "warm_earthy_spice",
  "herbaceous_green",
  "allium_pungent",
  "hardness",
  "elasticity",
  "fracturability",
  "adhesiveness_viscosity",
  "serving_temp",
  "funky_ferment",
  "bitter",
] as const;
export type FlavourDimension = (typeof FLAVOUR_DIMENSIONS)[number];
export type FlavourVector = Readonly<Record<FlavourDimension, number>>;

/** One ingredient in the flavour grammar. `optional` ingredients can be left out (used by personal limits). */
export interface GrammarIngredient {
  readonly ingredient: string;
  readonly prominence: number;
  readonly drives: readonly FlavourDimension[];
  readonly optional?: boolean;
}

/** Ingredients by tier: base (sauce, broth), body (main components), accent (garnish, finish). */
export interface FlavourGrammar {
  readonly base: readonly GrammarIngredient[];
  readonly body: readonly GrammarIngredient[];
  readonly accent: readonly GrammarIngredient[];
}

/**
 * Where a dish row came from. `catalog` is our curated catalog. `llm_lookup` is a user's
 * AI-looked-up favourite (a custom dish): a taste signal only, never recommended (AC-07-20).
 */
export type DishSource = "catalog" | "llm_lookup";

/** One dish as the app loads it from the marts (`dim_dish` + `dish_dietary` + derived fields). */
export interface Dish {
  readonly dishId: string;
  readonly conceptId: string;
  readonly source: DishSource;
  readonly batch: string | null;
  readonly canonicalName: string;
  readonly variantLabel: string | null;
  readonly region: string;
  readonly subregion: string | null;
  /** ISO 3166 alpha-2; null for dishes with no single country. */
  readonly countryCode: string | null;
  readonly mealRole: MealRole;
  readonly isGated: boolean;
  readonly isEligibleAfterConsensus: boolean;
  readonly ratingSource: string;
  readonly labelVersion: string;
  readonly flavour: FlavourVector;
  readonly dietary: DietaryStatuses;
  /** Free text, e.g. "Fish paste; curry paste may contain shrimp". Null when none are recorded. */
  readonly hiddenIngredientRisks: string | null;
  readonly flavourGrammar: FlavourGrammar;
  /** Derived 0/1/2 numbing level (AC-11-16); null until the pipeline derives it. */
  readonly numbingLevel: 0 | 1 | 2 | null;
  /** Practicality fields (AC-11-16); null until labelled. */
  readonly makeTimeMin: number | null;
  readonly homeMakeDifficulty: 0 | 1 | 2 | 3 | null;
  readonly eatOutUs: 1 | 2 | 3 | 4 | 5 | null;
}

export const HEAT_LEVELS = ["not_spicy", "mild", "medium", "hot", "extra_hot"] as const;
export type HeatLevel = (typeof HEAT_LEVELS)[number];

export const NUMBING_SETTINGS = ["no_numbing", "a_little", "bring_the_tingle"] as const;
export type NumbingSetting = (typeof NUMBING_SETTINGS)[number];

/**
 * Everything that limits what a user may be shown. `eligible()` applies `dietary` (and the
 * custom-dish rule) today; heat, numbing, skip terms and Not for me are applied by the
 * personal-limits extension (#38).
 */
export interface UserRules {
  readonly dietary: readonly DietaryRule[];
  readonly heat: HeatLevel;
  readonly numbing: NumbingSetting;
  readonly skipTerms: readonly string[];
  /** Dish ids the user marked Not for me. */
  readonly notForMe: readonly string[];
}
