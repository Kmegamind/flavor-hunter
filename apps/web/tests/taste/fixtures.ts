// Synthetic catalog for the taste-model tests (issue #242, docs/features/12-taste-model.md).
//
// Until the one relabel run lands (AC-11-46, issues #258/#259), the new catalog fields come from this fixture. Every
// dish carries the frozen field list of docs/features/11-data-model.md ("Catalog fields for the taste model"):
// 17 taste dims with per-field confidence (salty fixed at `l`), flavour grammar, flavour sources, pattern, sauce
// scales, carrier, crisp element and strength, main ingredient, main seasoned, eat format, numbing, funk type,
// eaten_with, version fields, meal_eligible, practicality fields, home_tier, pop_global and provenance.
// Every value and every enum value is invented. No real user's answers are in this file.
//
// Layer-3 slots: the engine reads `slots` as given. How slots are derived from the catalog fields is not part of
// #242; this fixture uses the plain reading: pattern x carrier = `pattern|carrier`, main x plain =
// `main_ingredient|main_seasoned`, aroma = the top 2 flavour sources joined by "+" (highest first),
// texture = crisp_element, format = eat_format.
//
// Scoring fixture: 3 anchors (A1 Crave, A2 onboarding favourite, A3 Would order), 1 Wouldn't order dish (N1) and
// 5 candidates (X1 to X5). The expected values in src/engine/taste/score.test.ts are worked out by hand in
// .agent-handoff/242/tests.md from the numbers below. Change a number here and the hand arithmetic must be redone.
import { FLAVOUR_DIMENSIONS, type FlavourDimension, type FlavourGrammar } from "../../src/engine/types";

export type Dims = Record<FlavourDimension, number>;
export type Conf = "h" | "m" | "l";
export type SlotName =
  | "pattern_carrier"
  | "main_plain"
  | "pattern"
  | "carrier"
  | "main"
  | "aroma"
  | "texture"
  | "format";
export type HomeTier = "everyday" | "well_known" | "regional" | "rare";

/** One version row of the synthetic catalog: the frozen field list plus the derived layer-3 slots. */
export interface SyntheticDish {
  // version fields (AC-11-44): dish id `<concept>/<variant>`
  readonly version_id: string;
  readonly concept_id: string;
  readonly variant_label: string;
  readonly version_note: string;
  readonly is_common_version: boolean;
  readonly country: string;
  readonly family: string;
  readonly meal_eligible: boolean;
  // layer 1
  readonly dims: Readonly<Dims>;
  readonly dim_conf: Readonly<Record<FlavourDimension, Conf>>;
  // layer 2 and slot inputs
  readonly flavour_grammar: FlavourGrammar;
  readonly flavour_sources: Readonly<Record<string, number>>;
  readonly pattern: string;
  readonly sauce_amount: number;
  readonly sauce_thickness: number;
  readonly carrier: string;
  readonly crisp_element: string;
  readonly crisp_strength: number;
  readonly main_ingredient: string;
  readonly main_seasoned: "carried" | "plain";
  readonly eat_format: string;
  readonly numbing: 0 | 1 | 2;
  readonly funk_type: string;
  readonly eaten_with: readonly string[];
  // practicality
  readonly make_time_min: number;
  readonly home_make_difficulty: 0 | 1 | 2 | 3;
  readonly needs_advance_prep: boolean;
  readonly special_equipment: readonly string[];
  readonly eat_out_us: 1 | 2 | 3 | 4 | 5;
  // familiarity
  readonly home_tier: HomeTier | null;
  readonly pop_global: number;
  // provenance
  readonly rubric_version: string;
  readonly human_edited: boolean;
  // layer 3 (derived, see the header)
  readonly slots: Readonly<Record<SlotName, string>>;
}

export type SyntheticCatalog = ReadonlyMap<string, SyntheticDish>;

/**
 * Base layer-1 values. Every dish starts here; the fixture lists only the dims that differ.
 * Hardness 0.20 sits in bin 1 (centre 0.175), elasticity 0.40 in bin 2 (centre 0.5); bins are [0, 0.35),
 * [0.35, 0.65), [0.65, 1] (DIM_BIN_EDGES in the feature 12 constants table).
 * HOT has bitter 0.40, below BITTER_LED_MIN (0.5), so it is not bitter-led.
 */
export const BASE_DIMS: Readonly<Dims> = Object.freeze({
  sweet: 0.3,
  salty: 0.5,
  sour_citrus: 0.1,
  sour_ferment: 0.1,
  umami: 0.6,
  richness: 0.5,
  chili_heat: 0.2,
  warm_earthy_spice: 0.2,
  herbaceous_green: 0.1,
  allium_pungent: 0.4,
  hardness: 0.2,
  elasticity: 0.4,
  fracturability: 0.1,
  adhesiveness_viscosity: 0.4,
  serving_temp: 0.8,
  funky_ferment: 0,
  bitter: 0,
});

export function dims(overrides: Partial<Dims> = {}): Dims {
  for (const k of Object.keys(overrides)) {
    if (!(FLAVOUR_DIMENSIONS as readonly string[]).includes(k)) throw new Error(`fixture: unknown dimension ${k}`);
  }
  return { ...BASE_DIMS, ...overrides };
}

const CONF: Readonly<Record<FlavourDimension, Conf>> = Object.freeze(
  Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, d === "salty" ? "l" : "m"])) as Record<FlavourDimension, Conf>,
);

interface DishArgs {
  id: string; // "<concept>/<variant>"
  country: string;
  family: string;
  dims?: Partial<Dims>;
  pattern: string;
  carrier: string;
  main: string;
  seasoned?: "carried" | "plain";
  /** The top 2 flavour sources, highest first. */
  aroma: [string, string];
  crisp?: string;
  format: string;
  ingredients?: { name: string; optional: boolean }[];
  is_common_version?: boolean;
  home_tier?: HomeTier | null;
  pop_global?: number;
}

export function dish(a: DishArgs): SyntheticDish {
  const [concept_id, variant_label] = a.id.split("/");
  if (!concept_id || !variant_label) throw new Error(`fixture: ${a.id} is not <concept>/<variant>`);
  const seasoned = a.seasoned ?? "carried";
  const crisp = a.crisp ?? "none";
  const ingredients = a.ingredients ?? [{ name: a.main, optional: false }];
  return {
    version_id: a.id,
    concept_id,
    variant_label,
    version_note: "",
    is_common_version: a.is_common_version ?? true,
    country: a.country,
    family: a.family,
    meal_eligible: true,
    dims: dims(a.dims),
    dim_conf: CONF,
    flavour_grammar: {
      base: [],
      body: ingredients.map((i) => ({ ingredient: i.name, prominence: 0.6, drives: [], optional: i.optional })),
      accent: [],
    },
    flavour_sources: { [a.aroma[0]]: 0.8, [a.aroma[1]]: 0.6 },
    pattern: a.pattern,
    sauce_amount: 0.5,
    sauce_thickness: 0.5,
    carrier: a.carrier,
    crisp_element: crisp,
    crisp_strength: crisp === "none" ? 0 : 0.7,
    main_ingredient: a.main,
    main_seasoned: seasoned,
    eat_format: a.format,
    numbing: 0,
    funk_type: "none",
    eaten_with: [],
    make_time_min: 30,
    home_make_difficulty: 1,
    needs_advance_prep: false,
    special_equipment: [],
    eat_out_us: 3,
    home_tier: a.home_tier ?? null,
    pop_global: a.pop_global ?? 0.5,
    rubric_version: "synthetic",
    human_edited: false,
    slots: {
      pattern_carrier: `${a.pattern}|${a.carrier}`,
      main_plain: `${a.main}|${seasoned}`,
      pattern: a.pattern,
      carrier: a.carrier,
      main: a.main,
      aroma: `${a.aroma[0]}+${a.aroma[1]}`,
      texture: crisp,
      format: a.format,
    },
  };
}

// ---- Scoring fixture: 3 anchors, 1 Wouldn't order, 5 candidates ----
// Layer-1 values are written as BASE_DIMS plus the listed changes.

/** Crave (W_CRAVE 1.0, V_CRAVE). Layer 1 = BASE_DIMS. */
export const A1 = dish({
  id: "a1/common",
  country: "CN",
  family: "braise",
  home_tier: "everyday",
  pattern: "sweet_savoury",
  carrier: "braise_sauce",
  main: "pork",
  aroma: ["soy", "allium"],
  format: "bowl_rice",
});
/** Onboarding favourite, counts as Crave (W_CRAVE 1.0, V_CRAVE). sweet 0.60 (+0.30), chili_heat 0.50 (+0.30). */
export const A2 = dish({
  id: "a2/common",
  country: "CN",
  family: "hotpot",
  dims: { sweet: 0.6, chili_heat: 0.5 },
  pattern: "mala",
  carrier: "broth",
  main: "beef",
  aroma: ["numbing", "chili"],
  format: "bowl_soup",
});
/** Would order (W_LIKE 0.85, V_LIKE). sour_citrus 0.40 (+0.30), herbaceous_green 0.40 (+0.30). */
export const A3 = dish({
  id: "a3/common",
  country: "VN",
  family: "noodle_soup",
  dims: { sour_citrus: 0.4, herbaceous_green: 0.4 },
  pattern: "sour_herbal",
  carrier: "broth",
  main: "noodle",
  aroma: ["citrus", "herb"],
  format: "bowl_noodle",
});
/** Wouldn't order (V_NO, downranked). funky_ferment 0.60 (+0.60), umami 0.80 (+0.20). */
export const N1 = dish({
  id: "n1/common",
  country: "CN",
  family: "tofu",
  dims: { funky_ferment: 0.6, umami: 0.8 },
  pattern: "funky_savoury",
  carrier: "dry_stirfry",
  main: "tofu",
  aroma: ["ferment", "allium"],
  format: "plate_shared",
});

/**
 * Close to A1. sweet 0.35 (+0.05), chili_heat 0.25 (+0.05); hardness 0.30 stays in bin 1 (no difference once
 * binned); salty 0.90 must not matter (AC-12-14). Crisp fried coating, shared plate.
 */
export const X1 = dish({
  id: "x1/common",
  country: "CN",
  family: "braise",
  dims: { sweet: 0.35, chili_heat: 0.25, hardness: 0.3, salty: 0.9 },
  pattern: "sweet_savoury",
  carrier: "braise_sauce",
  main: "pork",
  aroma: ["soy", "allium"],
  crisp: "fried_coating",
  format: "plate_shared",
});
/** Close to A2. sweet 0.50 (+0.20), chili_heat 0.50 (+0.30), umami 0.70 (+0.10). */
export const X2 = dish({
  id: "x2/common",
  country: "CN",
  family: "stirfry",
  dims: { sweet: 0.5, chili_heat: 0.5, umami: 0.7 },
  pattern: "mala",
  carrier: "dry_stirfry",
  main: "beef",
  aroma: ["numbing", "chili"],
  format: "plate_shared",
});
/** Close to A3. sour_citrus 0.40 (+0.30), herbaceous_green 0.25 (+0.15); elasticity 0.70 is bin 3 (centre 0.825). */
export const X3 = dish({
  id: "x3/common",
  country: "VN",
  family: "noodle_soup",
  dims: { sour_citrus: 0.4, herbaceous_green: 0.25, elasticity: 0.7 },
  pattern: "sour_herbal",
  carrier: "broth",
  main: "chicken",
  aroma: ["citrus", "herb"],
  format: "bowl_noodle",
});
/** Twin of N1 (sim 0.958 >= TWIN_SIM): penalised. funky_ferment 0.60, umami 0.80, allium_pungent 0.50 (+0.10). */
export const X4 = dish({
  id: "x4/common",
  country: "CN",
  family: "tofu",
  dims: { funky_ferment: 0.6, umami: 0.8, allium_pungent: 0.5 },
  pattern: "funky_savoury",
  carrier: "dry_stirfry",
  main: "tofu",
  aroma: ["ferment", "allium"],
  format: "bowl_rice",
});
/**
 * Far from everything. sweet 0.90 (+0.60), sour_citrus 0.70 (+0.60), richness 0.90 (+0.40), hardness 0.80 (bin 3,
 * centre 0.825), fracturability 0.60 (+0.50). Plain fish, fried coating.
 */
export const X5 = dish({
  id: "x5/common",
  country: "TH",
  family: "fried_fish",
  dims: { sweet: 0.9, sour_citrus: 0.7, richness: 0.9, hardness: 0.8, fracturability: 0.6 },
  pattern: "sweet_sour",
  carrier: "fried_dry",
  main: "fish",
  seasoned: "plain",
  aroma: ["citrus", "fruit"],
  crisp: "fried_coating",
  format: "plate_shared",
});

export const ANCHORS = [A1, A2, A3] as const;
export const CANDIDATES = [X1, X2, X3, X4, X5] as const;

// ---- Event fixture ----

/** Hotter than every anchor (chili_heat 0.70 > A2's 0.50); sweet 0.50, salty 0.80, bitter 0.40. */
export const HOT = dish({
  id: "hot/common",
  country: "CN",
  family: "stirfry",
  dims: { chili_heat: 0.7, sweet: 0.5, salty: 0.8, bitter: 0.4 },
  pattern: "mala",
  carrier: "dry_stirfry",
  main: "chicken",
  aroma: ["numbing", "chili"],
  crisp: "fried_coating",
  format: "plate_shared",
  ingredients: [
    { name: "chicken", optional: false },
    { name: "coriander", optional: false },
  ],
});
/** chili_heat 0.45, below A2's 0.50: an anchor sits above it. */
export const WARM = dish({
  id: "warm/common",
  country: "CN",
  family: "stirfry",
  dims: { chili_heat: 0.45 },
  pattern: "mala",
  carrier: "dry_stirfry",
  main: "pork",
  aroma: ["numbing", "chili"],
  format: "plate_shared",
});
/** Two versions of one concept, for "Not the version I know". */
export const MAPO_SICHUAN = dish({
  id: "mapo/sichuan",
  country: "CN",
  family: "tofu",
  is_common_version: true,
  dims: { chili_heat: 0.8 },
  pattern: "mala",
  carrier: "braise_sauce",
  main: "tofu",
  aroma: ["numbing", "chili"],
  format: "bowl_rice",
});
export const MAPO_HOME = dish({
  id: "mapo/home",
  country: "CN",
  family: "tofu",
  is_common_version: false,
  dims: { chili_heat: 0.3 },
  pattern: "sweet_savoury",
  carrier: "braise_sauce",
  main: "tofu",
  aroma: ["soy", "allium"],
  format: "bowl_rice",
});
/** A dish of another country, for familiarity checks. */
export const JP_NOODLE = dish({
  id: "ramen/shoyu",
  country: "JP",
  family: "noodle_soup",
  pattern: "clean_savoury",
  carrier: "broth",
  main: "noodle",
  aroma: ["soy", "allium"],
  format: "bowl_noodle",
});

// ---- Filter fixture ----

export const CORIANDER_REQUIRED = dish({
  id: "cori/required",
  country: "TH",
  family: "salad",
  pattern: "sour_herbal",
  carrier: "dressed",
  main: "beef",
  aroma: ["citrus", "herb"],
  format: "plate_shared",
  ingredients: [
    { name: "beef", optional: false },
    { name: "coriander", optional: false },
  ],
});
export const CORIANDER_OPTIONAL = dish({
  id: "cori/optional",
  country: "TH",
  family: "salad",
  pattern: "sour_herbal",
  carrier: "dressed",
  main: "beef",
  aroma: ["citrus", "herb"],
  format: "plate_shared",
  ingredients: [
    { name: "beef", optional: false },
    { name: "coriander", optional: true },
  ],
});
/** Bitter-led (AC-12-15: bitter >= BITTER_LED_MIN, derived from the dim, no catalog flag): bitter 0.90. */
export const BITTER_LED = dish({
  id: "bittermelon/stirfry",
  country: "CN",
  family: "stirfry",
  dims: { bitter: 0.9 },
  pattern: "clean_savoury",
  carrier: "dry_stirfry",
  main: "vegetable",
  aroma: ["bitter_green", "allium"],
  format: "plate_shared",
});
/** A second bitter-led dish, for "after the user answered one". */
export const BITTER_LED_2 = dish({
  id: "bitterleaf/soup",
  country: "NG",
  family: "soup",
  dims: { bitter: 0.85 },
  pattern: "clean_savoury",
  carrier: "broth",
  main: "vegetable",
  aroma: ["bitter_green", "smoke"],
  format: "bowl_soup",
});

export const ALL_DISHES: readonly SyntheticDish[] = [
  A1,
  A2,
  A3,
  N1,
  X1,
  X2,
  X3,
  X4,
  X5,
  HOT,
  WARM,
  MAPO_SICHUAN,
  MAPO_HOME,
  JP_NOODLE,
  CORIANDER_REQUIRED,
  CORIANDER_OPTIONAL,
  BITTER_LED,
  BITTER_LED_2,
];

// ---- Tag fixture (issue #245, AC-12-19, AC-12-20) ----
// Kept out of ALL_DISHES so the #242 tests see the same catalog as before. Every tag dish has the same layer-1 values
// (BASE_DIMS). Enum values are the v2.4 values of the #258 branch's dbt enum tests (commit ce61867,
// pipeline/dbt/tests/relabel/assert_relabel_*_in_enum.sql; main's 11-data-model.md lists only counts): pattern
// (sweet_salty, sweet_sour_spicy, mala, sour_spicy, sour_savoury, spicy_savoury, clean_savoury, funky_savoury, ...),
// carrier (broth, thick_sauce, light_sauce, dry_stirfry, rice_cooked_dry, dry_grill_roast, fried_dry, cold_dressed,
// porridge, plain), crisp_element (none, rice_crust, crisp_skin, fried_coating, pan_fried_base, crisp_flatbread,
// crunchy_topping), main_ingredient (pork, beef, poultry, fish, game, insect, tofu_soy, varies, ...), eat_format
// (plate, noodle_soup, shared_pot, dumpling_bun, ...) and the 16 flavour sources (11 aroma families plus numbing,
// marine, fermented_bean, pickled, pungent_funk). Every dish row is invented.
//
// Defaults: format `plate`, crisp `none`, no flavour source (every source 0), country CN. Slots follow AC-12-13:
// texture = crisp_element, format = eat_format, aroma = the top 2 aroma sources >= 0.3 (joined by "+", "none" when
// there is none; the derivation itself is tested in aroma.test.ts, not read from here).

export interface TagSlots {
  readonly pattern: string;
  readonly carrier: string;
  readonly main: string;
  readonly crisp?: string;
  readonly format?: string;
  /** Flavour-source strengths (0-1); a source not listed is 0. */
  readonly sources?: Readonly<Record<string, number>>;
  readonly country?: string;
  /** Variant label; default `common`. */
  readonly variant?: string;
}

const FIXTURE_AROMA_FAMILIES = [
  "caramel",
  "cheesy",
  "citrusy",
  "coconut",
  "dairy_cream",
  "fruity",
  "herbal",
  "mushroom",
  "nutty",
  "roasted_smoky",
  "spicy_warm",
];

/** One tag-fixture dish `<concept>/<variant>`. */
export function tagDish(concept: string, s: TagSlots): SyntheticDish {
  const crisp = s.crisp ?? "none";
  const format = s.format ?? "plate";
  const sources = { ...(s.sources ?? {}) };
  const aroma =
    Object.entries(sources)
      .filter(([k, v]) => FIXTURE_AROMA_FAMILIES.includes(k) && v >= 0.3)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 2)
      .map(([k]) => k)
      .join("+") || "none";
  const d = dish({
    id: `${concept}/${s.variant ?? "common"}`,
    country: s.country ?? "CN",
    family: `${format}\u00b7${s.main}`,
    pattern: s.pattern,
    carrier: s.carrier,
    main: s.main,
    aroma: ["none", "none"],
    crisp,
    format,
  });
  return { ...d, flavour_sources: sources, slots: { ...d.slots, aroma } };
}

/** `n` tag-fixture dishes `<prefix>-0/common` ... `<prefix>-(n-1)/common`, all with the same slots. */
export function tagSeries(prefix: string, n: number, s: TagSlots): SyntheticDish[] {
  return Array.from({ length: n }, (_, i) => tagDish(`${prefix}-${i}`, s));
}

/**
 * Six slot triples with no value in common (pattern, carrier and main all differ), for the ordering and limit
 * tests: a rule over one triple matches only that triple's dishes.
 */
export const DISJOINT_TAG_SLOTS: readonly TagSlots[] = Object.freeze([
  { main: "pork", pattern: "sweet_salty", carrier: "thick_sauce" },
  { main: "poultry", pattern: "sour_savoury", carrier: "broth" },
  { main: "beef", pattern: "mala", carrier: "dry_stirfry" },
  { main: "tofu_soy", pattern: "clean_savoury", carrier: "rice_cooked_dry" },
  { main: "game", pattern: "funky_savoury", carrier: "porridge" },
  { main: "insect", pattern: "sour_spicy", carrier: "fried_dry" },
]);

export function catalogOf(dishes: readonly SyntheticDish[] = ALL_DISHES): SyntheticCatalog {
  return new Map(dishes.map((d) => [d.version_id, d]));
}

/** A copy of `d` under a new version id, with other layer-1 values. */
export function variant(d: SyntheticDish, id: string, overrides: Partial<Dims> = {}): SyntheticDish {
  const [concept_id, variant_label] = id.split("/");
  return { ...d, version_id: id, concept_id, variant_label, dims: { ...d.dims, ...overrides } };
}

/** Deep-freezes a value so a test fails if a function mutates its input. */
export function deepFreeze<T>(x: T): T {
  if (x && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as object)) deepFreeze(v);
  }
  return x;
}
