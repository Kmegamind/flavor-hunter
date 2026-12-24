// Synthetic catalog for the taste-model tests (issue #242, docs/features/12-taste-model.md).
// Until the one relabel run lands (AC-11-46), the new catalog fields come from this fixture. It follows the frozen
// field list in docs/features/11-data-model.md: 17 taste dims (0-1), layer-3 slots, version rows
// (`<concept>/<variant>`, variant_label, is_common_version), home_tier and pop_global. Every value is invented.
//
// The scoring fixture is 3 anchors (a1, a2, a3), 1 Wouldn't order dish (n1) and 5 candidates (x1 to x5); the
// expected values in src/engine/taste/score.test.ts are hand-computed from these numbers.
import { FLAVOUR_DIMENSIONS, type FlavourDimension } from "../../src/engine/types";
import type { SlotName, TasteCatalog, TasteDish } from "../../src/engine/taste/index";

export type Dims = Record<FlavourDimension, number>;

/**
 * Base layer-1 values. Hardness 0.20 sits in bin 1 (centre 0.175), elasticity 0.40 in bin 2 (centre 0.5);
 * bins are [0, 0.35), [0.35, 0.65), [0.65, 1] (decisions.md 2026-12-18).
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
  const out = { ...BASE_DIMS, ...overrides };
  if (Object.keys(out).length !== FLAVOUR_DIMENSIONS.length) throw new Error("fixture: unknown dimension");
  return out;
}

/** Layer-3 slots; main x plain and pattern x carrier are the combined values. Aroma = top 2 layer-2 sources. */
export function slots(
  pattern: string,
  carrier: string,
  main: string,
  seasoned: "carried" | "plain",
  aroma: string,
  texture: string,
  format: string,
): Record<SlotName, string> {
  return {
    pattern_carrier: `${pattern}|${carrier}`,
    main_plain: `${main}|${seasoned}`,
    pattern,
    carrier,
    main,
    aroma,
    texture,
    format,
  };
}

interface DishArgs {
  id: string; // "<concept>/<variant>"
  country: string;
  family: string;
  dims?: Partial<Dims>;
  slots: Record<SlotName, string>;
  ingredients?: { name: string; optional: boolean }[];
  is_common_version?: boolean;
  home_tier?: TasteDish["home_tier"];
  pop_global?: number;
}

export function dish(a: DishArgs): TasteDish {
  const [concept_id, variant_label] = a.id.split("/");
  return {
    version_id: a.id,
    concept_id,
    variant_label,
    is_common_version: a.is_common_version ?? true,
    country: a.country,
    family: a.family,
    home_tier: a.home_tier ?? null,
    pop_global: a.pop_global ?? 0.5,
    dims: dims(a.dims),
    slots: a.slots,
    ingredients: a.ingredients ?? [{ name: "pork", optional: false }],
  };
}

// ---- Scoring fixture: 3 anchors, 1 Wouldn't order, 5 candidates ----

/** Crave (W_CRAVE 1.0). */
export const A1 = dish({
  id: "a1/common",
  country: "CN",
  family: "braise",
  home_tier: "everyday",
  slots: slots("sweet_savoury", "braise_sauce", "pork", "carried", "soy+allium", "tender_fatty", "bowl_rice"),
});
/** Onboarding favourite, counts as Crave (W_CRAVE 1.0). sweet 0.6, chili_heat 0.5. */
export const A2 = dish({
  id: "a2/common",
  country: "CN",
  family: "hotpot",
  dims: { sweet: 0.6, chili_heat: 0.5 },
  slots: slots("mala", "broth", "beef", "carried", "numbing+chili", "tender", "bowl_soup"),
});
/** Would order (W_LIKE 0.85). sour_citrus 0.4, herbaceous_green 0.4. */
export const A3 = dish({
  id: "a3/common",
  country: "VN",
  family: "noodle_soup",
  dims: { sour_citrus: 0.4, herbaceous_green: 0.4 },
  slots: slots("sour_herbal", "broth", "noodle", "carried", "citrus+herb", "chewy", "bowl_noodle"),
});
/** Wouldn't order (V_NO, downranked). funky_ferment 0.6, umami 0.8. */
export const N1 = dish({
  id: "n1/common",
  country: "CN",
  family: "tofu",
  dims: { funky_ferment: 0.6, umami: 0.8 },
  slots: slots("funky_savoury", "dry_stirfry", "tofu", "carried", "ferment+allium", "soft", "plate_shared"),
});

/** Close to A1. hardness 0.30 stays in bin 1; salty 0.9 must not matter. */
export const X1 = dish({
  id: "x1/common",
  country: "CN",
  family: "braise",
  dims: { sweet: 0.36, chili_heat: 0.26, hardness: 0.3, salty: 0.9 },
  slots: slots("sweet_savoury", "braise_sauce", "pork", "carried", "soy+allium", "crispy_fried", "plate_shared"),
});
/** Close to A2. */
export const X2 = dish({
  id: "x2/common",
  country: "CN",
  family: "stirfry",
  dims: { sweet: 0.5, chili_heat: 0.5, umami: 0.7 },
  slots: slots("mala", "dry_stirfry", "beef", "carried", "numbing+chili", "tender", "plate_shared"),
});
/** Close to A3. elasticity 0.70 is bin 3 (centre 0.825). */
export const X3 = dish({
  id: "x3/common",
  country: "VN",
  family: "noodle_soup",
  dims: { sour_citrus: 0.4, herbaceous_green: 0.25, elasticity: 0.7 },
  slots: slots("sour_herbal", "broth", "chicken", "carried", "citrus+herb", "chewy", "bowl_noodle"),
});
/** Twin of N1 (sim >= TWIN_SIM): penalised. */
export const X4 = dish({
  id: "x4/common",
  country: "CN",
  family: "tofu",
  dims: { funky_ferment: 0.6, umami: 0.8, allium_pungent: 0.5 },
  slots: slots("funky_savoury", "dry_stirfry", "tofu", "carried", "ferment+allium", "soft", "bowl_rice"),
});
/** Far from everything. hardness 0.80 is bin 3. */
export const X5 = dish({
  id: "x5/common",
  country: "TH",
  family: "fried_fish",
  dims: { sweet: 0.9, sour_citrus: 0.7, richness: 0.9, hardness: 0.8, fracturability: 0.6 },
  slots: slots("sweet_sour", "fried_dry", "fish", "plain", "citrus+fruit", "crispy_fried", "plate_shared"),
});

// ---- Event fixture ----

/** Hotter than every anchor (chili_heat 0.7 > A2's 0.5). */
export const HOT = dish({
  id: "hot/common",
  country: "CN",
  family: "stirfry",
  dims: { chili_heat: 0.7, sweet: 0.5, salty: 0.8, bitter: 0.4 },
  slots: slots("mala", "dry_stirfry", "chicken", "carried", "numbing+chili", "crunchy", "plate_shared"),
  ingredients: [
    { name: "chicken", optional: false },
    { name: "coriander", optional: false },
  ],
});
/** chili_heat 0.45, below A2's 0.5: an anchor sits above it. */
export const WARM = dish({
  id: "warm/common",
  country: "CN",
  family: "stirfry",
  dims: { chili_heat: 0.45 },
  slots: slots("mala", "dry_stirfry", "pork", "carried", "numbing+chili", "crunchy", "plate_shared"),
});
/** Two versions of one concept, for "Not the version I know". */
export const MAPO_SICHUAN = dish({
  id: "mapo/sichuan",
  country: "CN",
  family: "tofu",
  is_common_version: true,
  dims: { chili_heat: 0.8 },
  slots: slots("mala", "braise_sauce", "tofu", "carried", "numbing+chili", "soft", "bowl_rice"),
});
export const MAPO_HOME = dish({
  id: "mapo/home",
  country: "CN",
  family: "tofu",
  is_common_version: false,
  dims: { chili_heat: 0.3 },
  slots: slots("sweet_savoury", "braise_sauce", "tofu", "carried", "soy+allium", "soft", "bowl_rice"),
});
/** A Japanese dish, for "other country" familiarity checks. */
export const JP_NOODLE = dish({
  id: "ramen/shoyu",
  country: "JP",
  family: "noodle_soup",
  slots: slots("clean_savoury", "broth", "noodle", "carried", "soy+allium", "chewy", "bowl_noodle"),
});

// ---- Filter fixture ----

export const CORIANDER_REQUIRED = dish({
  id: "cori/required",
  country: "TH",
  family: "salad",
  slots: slots("sour_herbal", "dressed", "beef", "carried", "citrus+herb", "crunchy", "plate_shared"),
  ingredients: [
    { name: "beef", optional: false },
    { name: "coriander", optional: false },
  ],
});
export const CORIANDER_OPTIONAL = dish({
  id: "cori/optional",
  country: "TH",
  family: "salad",
  slots: slots("sour_herbal", "dressed", "beef", "carried", "citrus+herb", "crunchy", "plate_shared"),
  ingredients: [
    { name: "beef", optional: false },
    { name: "coriander", optional: true },
  ],
});

export const ALL_DISHES: readonly TasteDish[] = [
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
];

export function catalogOf(dishes: readonly TasteDish[] = ALL_DISHES): TasteCatalog {
  return new Map(dishes.map((d) => [d.version_id, d]));
}

/** A copy of `d` with other dims and/or a new id. */
export function variant(d: TasteDish, id: string, overrides: Partial<Dims> = {}): TasteDish {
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
