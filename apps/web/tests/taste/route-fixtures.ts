// Synthetic rows for the route-level taste-model tests (issue #266: the taste model wired into Swipe and Today).
//
// Everything here is invented: no row of any real CSV, no owner taste label, no real user's answers. Dish rows are
// `public.dishes` rows as the Data API returns them (the column names of 11-data-model, the #258 relabel columns and
// the #259 popularity columns), so they go through the real catalog snapshot (buildCatalogSnapshot) and the real
// shared eligibility entry point (getEligibleDishes) before Swipe or Today sees them. Only stores are faked.
//
// The user's own rows are given in their table shapes too (`swipe_actions`, `feedback`, `user_signals`,
// `user_dish_lists`, `meal_logs`, `user_favourites`, `user_homes`), old (pre-#247) and new-scale rows side by side,
// so the services read them through the AC-11-48 legacy reader and the taste replay (AC-12-08) themselves.
//
// The interface the #266 tests assume (a test change request may rename it; see .agent-handoff/266/tests.md):
//   SwipeDeps.tasteRows(userId)       and  TodayPicksDeps.tasteRows(userId)  -> Promise<TasteRows>
//   SwipeDeps.now?()                  the clock for the No impression cooldown (AC-03-32); Today already has `now`.
// Family is not a column: it is derived as eat_format + "·" + main_ingredient (AC-12-23), so every fixture that
// needs distinct families gives distinct (eat_format, main_ingredient) pairs.
import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import {
  DIETARY_RULES,
  FLAVOUR_DIMENSIONS,
  type DietaryRule,
  type DietaryStatus,
  type Dish,
  type DishTaste,
  type FlavourDimension,
} from "../../src/engine/types";
import { buildCatalogSnapshot, type CatalogSnapshot, type DishRow } from "../../src/server/catalog/snapshot";

/** The 16 flavour-source families every `flavour_sources` object holds (relabel migration check). */
export const SOURCE_FAMILIES = [
  "citrusy",
  "fruity",
  "herbal",
  "roasted_smoky",
  "spicy_warm",
  "nutty",
  "mushroom",
  "caramel",
  "cheesy",
  "dairy_cream",
  "coconut",
  "numbing",
  "marine",
  "fermented_bean",
  "pickled",
  "pungent_funk",
] as const;
export type SourceFamily = (typeof SOURCE_FAMILIES)[number];

/** Allowed values of the layer-3 columns (supabase/migrations/20261224200000_relabel_catalog.sql). */
export const EAT_FORMATS = [
  "rice_plate",
  "rice_cooked_in",
  "noodle_soup",
  "noodles_tossed",
  "soup_stew_bowl",
  "wrap_bread",
  "dumpling_bun",
  "shared_pot",
  "pancake",
  "rice_roll",
  "skewer_handheld",
  "salad",
  "plate",
  "porridge",
] as const;
export const MAINS = [
  "pork",
  "beef",
  "lamb_goat",
  "poultry",
  "fish",
  "shellfish",
  "mixed_seafood",
  "game",
  "tofu_soy",
  "egg",
  "vegetable",
  "legume",
  "grain_noodle",
  "cheese_dairy",
  "mixed",
] as const;
export const PATTERNS = [
  "sweet_salty",
  "sweet_sour_vinegar",
  "sweet_sour_fruit",
  "sweet_sour_spicy",
  "mala",
  "sour_spicy",
  "sour_savoury",
  "spicy_savoury",
  "clean_savoury",
  "rich_savoury",
  "warm_spiced",
  "herb_fresh",
  "funky_savoury",
  "sweet",
] as const;
export const CARRIERS = [
  "broth",
  "thick_sauce",
  "light_sauce",
  "dry_stirfry",
  "rice_cooked_dry",
  "dry_grill_roast",
  "fried_dry",
  "cold_dressed",
  "porridge",
  "plain",
] as const;

/** Base layer-1 values; a row lists only the dims that differ. Bitter 0 keeps every row out of the bitter gate. */
export const BASE_DIMS: Readonly<Record<FlavourDimension, number>> = Object.freeze({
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

export type ChinaTier = "everyday" | "well_known" | "regional" | "rare";

export interface RowArgs {
  /** `<concept>/<variant>`. */
  readonly id: string;
  readonly country: string;
  /** Cuisine region (`dishes.region`). */
  readonly region?: string;
  readonly mealRole?: "main" | "snack" | "dessert" | "side" | "small plate" | "seasonal";
  readonly mealEligible?: boolean;
  readonly isCommonVersion?: boolean;
  readonly format: (typeof EAT_FORMATS)[number];
  readonly main: (typeof MAINS)[number];
  readonly pattern?: (typeof PATTERNS)[number];
  readonly carrier?: (typeof CARRIERS)[number];
  /** Sources set above 0 (the rest are 0); default citrusy 0.8 and herbal 0.6. */
  readonly sources?: Partial<Record<SourceFamily, number>>;
  readonly dims?: Partial<Record<FlavourDimension, number>>;
  readonly popGlobal?: number;
  /** Only for rows of the China region (CN, HK, TW, MO). */
  readonly popHomeCn?: number | null;
  readonly chinaTier?: ChinaTier | null;
  readonly makeTimeMin?: number;
  readonly gated?: boolean;
  readonly source?: "catalog" | "relabel_pending";
  /** Per-rule statuses; every other rule `compatible` (a relabel_pending row defaults to all `unknown`, AC-11-49). */
  readonly dietary?: Partial<Record<DietaryRule, DietaryStatus>>;
}

/** One `public.dishes` row with its 13 `dish_dietary` rows. */
export function dishRow(a: RowArgs): DishRow {
  const [concept] = a.id.split("/");
  if (!concept || !a.id.includes("/")) throw new Error(`fixture: ${a.id} is not <concept>/<variant>`);
  const source = a.source ?? "catalog";
  const defaultStatus: DietaryStatus = source === "relabel_pending" ? "unknown" : "compatible";
  const dims = { ...BASE_DIMS, ...a.dims };
  const sources = Object.fromEntries(SOURCE_FAMILIES.map((f) => [f, 0])) as Record<SourceFamily, number>;
  Object.assign(sources, a.sources ?? { citrusy: 0.8, herbal: 0.6 });
  const popHomeCn = a.popHomeCn ?? null;
  return {
    dish_id: a.id,
    concept_id: concept,
    source,
    batch: "synthetic",
    canonical_name: `Synthetic ${a.id}`,
    variant_label: null,
    version_note: null,
    region: a.region ?? `Region of ${a.country}`,
    subregion: null,
    country_code: a.country,
    meal_role: a.mealRole ?? "main",
    meal_eligible: a.mealEligible ?? (a.mealRole ?? "main") === "main",
    is_common_version: a.isCommonVersion ?? true,
    is_gated: a.gated ?? false,
    is_eligible_after_consensus: true,
    rating_source: "synthetic",
    label_version: "synthetic",
    rubric_version: "v2.4",
    ...(Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, dims[d]])) as Record<string, number>),
    hidden_ingredient_risks: null,
    flavour_grammar: { base: [], body: [{ ingredient: a.main, prominence: 0.6, drives: [] }], accent: [] },
    numbing_level: 0,
    make_time_min: a.makeTimeMin ?? 20,
    home_make_difficulty: 1,
    eat_out_us: 3,
    // layer 3 (#258)
    pattern: a.pattern ?? "clean_savoury",
    carrier: a.carrier ?? "light_sauce",
    sauce_amount: 0.5,
    sauce_thickness: 0.5,
    crisp_element: "none",
    crisp_strength: 0,
    main_ingredient: a.main,
    main_seasoned: "carried",
    eat_format: a.format,
    numbing: 0,
    funk_type: "none",
    eaten_with: [],
    flavour_sources: sources,
    flavour_grammar_relabel: null,
    // popularity (#259)
    pop_global: a.popGlobal ?? 0.9,
    pop_source: "wikimedia",
    pop_home_cn: popHomeCn,
    pop_home_cn_source: popHomeCn === null ? null : "synthetic",
    china_tier: a.chinaTier ?? null,
    dish_dietary: DIETARY_RULES.map((rule) => ({ rule, status: a.dietary?.[rule] ?? defaultStatus })),
  } as DishRow;
}

/** The real catalog snapshot built from rows (relabel_pending rows included, as the loader reads them). */
export function snapshotFromRows(rows: readonly DishRow[]): CatalogSnapshot {
  return buildCatalogSnapshot(
    {
      engineConfig: { version: DEFAULT_ENGINE_CONFIG.version, config: DEFAULT_ENGINE_CONFIG },
      dishes: [...rows].sort((a, b) => (a.dish_id < b.dish_id ? -1 : 1)),
      regionPriors: [],
    },
    1,
  );
}

/**
 * `count` meal-eligible mains of distinct countries and families (distinct eat_format x main_ingredient pairs), all
 * popular (pop_global 0.9: P(eaten) for a non-home user = P_GLOBAL_WEIGHT x 0.9, above every gate). Rows are
 * numbered from `start`; two calls with ranges that do not overlap never share a country or a family. Countries
 * stay clear of CN, HK, TW, MO and JP (the homes the tests use).
 */
export const SPARE_COUNTRIES = [
  "AR", "BR", "CL", "DE", "EG", "FR", "GR", "IN", "KE", "MX", "NG", "PE", "PL", "SE", "TR", "US", "VN", "ZA", "NO", "IT",
];
export function mains(prefix: string, count: number, start = 0, extra: Partial<RowArgs> = {}): DishRow[] {
  if (start + count > SPARE_COUNTRIES.length) throw new Error("fixture: not enough countries");
  return Array.from({ length: count }, (_, i) => {
    const j = start + i;
    return dishRow({
      id: `${prefix}${j}/common`,
      country: SPARE_COUNTRIES[j]!,
      format: EAT_FORMATS[j % EAT_FORMATS.length]!,
      // j -> (format, main) is one-to-one for j < 20: the format repeats only from j = 14, and the main then differs.
      main: MAINS[(j * 2) % MAINS.length]!,
      pattern: PATTERNS[j % PATTERNS.length],
      ...extra,
    });
  });
}

// ---- The user's rows, in their table shapes ----

export interface SwipeActionRow {
  readonly id: string;
  readonly batch_id: string;
  readonly position: number;
  readonly dish_id: string;
  /** Null on rows written before #247 (AC-11-48). */
  readonly version_id: string | null;
  /** Old (`nope`, `curious`, `want`, `eat`) or shared scale (`crave`, `would_order`, `wouldnt_order`, `no_impression`). */
  readonly action: string;
  readonly reasons: readonly string[];
  readonly input: string;
  readonly undone_at: string | null;
  readonly created_at: string;
  /** `swipe_batches.completed_at` of the row's batch; null while the batch is open. */
  readonly batch_completed_at: string | null;
}

export interface FeedbackRow {
  readonly id: string;
  readonly dish_id: string;
  readonly version_id: string | null;
  readonly rating: string | null;
  readonly answer: string | null;
  readonly reasons: readonly string[];
  readonly signal_ids: readonly string[];
  readonly undone_at: string | null;
  readonly answered_at: string;
}

export interface SignalRow {
  readonly id: string;
  readonly kind: string;
  readonly dish_id: string;
  readonly version_id: string | null;
  readonly dimension: string | null;
  readonly chip: string | null;
  readonly source: string;
  readonly undone_at: string | null;
  readonly created_at: string;
}

export interface DishListRow {
  readonly id: string;
  readonly list: "liked" | "want_to_eat" | "not_for_me";
  readonly dish_id: string;
  readonly version_id: string;
  readonly crave: boolean;
  readonly source: "swipe" | "feedback" | "card" | "my_taste";
  readonly created_at: string;
  readonly removed_at: string | null;
  /** Why the row left its list (AC-11-58): `remove`, `move` or `undo`; null or absent on a live row. */
  readonly removal_reason?: "remove" | "move" | "undo" | null;
}

export interface MealLogRow {
  readonly id: string;
  readonly dish_id: string;
  readonly eaten_at: string;
  readonly undone_at: string | null;
}

/** Everything the taste model reads about one user (AC-12-01, AC-12-08, AC-11-48). */
export interface TasteRows {
  /** `user_homes.place_code` in position order. */
  readonly homes: readonly string[];
  /** Onboarding favourites (catalog dishes only); a favourite counts as Crave (AC-12-04). */
  readonly favourites: readonly { readonly dish_id: string; readonly created_at: string }[];
  /** Every row, undone ones included, with its batch's completed_at. */
  readonly swipeActions: readonly SwipeActionRow[];
  readonly feedback: readonly FeedbackRow[];
  /** Live and undone signals (AC-11-48 rule b reads the undone ones). */
  readonly signals: readonly SignalRow[];
  readonly lists: readonly DishListRow[];
  readonly meals: readonly MealLogRow[];
  /**
   * Issue #282: the user's "Not the version I know" picks (`public.user_version_choices`, AC-12-05, AC-12-24), undone
   * ones included. The live row of a concept with the latest `created_at` is its `version_choice`.
   */
  readonly versionChoices: readonly VersionChoiceRow[];
}

/** One `public.user_version_choices` row (issue #282, AC-12-05, AC-12-24, AC-02-36). */
export interface VersionChoiceRow {
  readonly id: string;
  readonly concept_id: string;
  readonly version_id: string;
  readonly created_at: string;
  readonly undone_at: string | null;
}

export const NO_ROWS: TasteRows = Object.freeze({
  homes: [],
  favourites: [],
  swipeActions: [],
  feedback: [],
  signals: [],
  lists: [],
  meals: [],
  versionChoices: [],
});

/** A live version choice of `version_id` for its concept (`<concept>/<variant>` ids), made at `at` (issue #282). */
export function versionChoiceRow(version_id: string, at: string, extra: Partial<VersionChoiceRow> = {}): VersionChoiceRow {
  const [concept] = version_id.split("/");
  return { id: rowId("0c000000"), concept_id: concept!, version_id, created_at: at, undone_at: null, ...extra };
}

let seq = 0;
export const rowId = (p: string) => `${p}-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

export function feedbackRow(dish_id: string, extra: Partial<FeedbackRow>): FeedbackRow {
  return {
    id: rowId("fb"),
    dish_id,
    version_id: null,
    rating: null,
    answer: null,
    reasons: [],
    signal_ids: [],
    undone_at: null,
    answered_at: "2026-10-01T12:00:00.000Z",
    ...extra,
  };
}

export function signalRow(dish_id: string, kind: string, source: string, extra: Partial<SignalRow> = {}): SignalRow {
  return {
    id: rowId("sg"),
    kind,
    dish_id,
    version_id: null,
    dimension: null,
    chip: null,
    source,
    undone_at: null,
    created_at: "2026-10-01T12:00:00.000Z",
    ...extra,
  };
}

/** One applied-batch swipe row (the batch completed right after it). */
export function swipeRow(dish_id: string, action: string, at: string, extra: Partial<SwipeActionRow> = {}): SwipeActionRow {
  return {
    id: rowId("sw"),
    batch_id: rowId("bt"),
    position: 1,
    dish_id,
    version_id: action === "nope" || action === "want" || action === "curious" ? null : dish_id,
    action,
    reasons: [],
    input: "button",
    undone_at: null,
    created_at: at,
    batch_completed_at: at,
    ...extra,
  };
}

// ---- Taste fields for `makeDish` dishes (issue #266 round 2) ----

const tasteIndex = new Map<string, number>();
const CHINA_CODES = new Set(["CN", "HK", "TW", "MO"]);

/**
 * The taste-model fields (`Dish.taste`) for an engine `Dish` built with `makeDish`, so the older Swipe and Today tests
 * keep testing what they tested now that a dish without these fields is hidden there (owner answer 3, AC-11-42).
 *
 * Each new dish id gets the next (eat_format, main_ingredient) pair, so up to 210 dishes in one test file have
 * distinct families (AC-12-23: Today never shows two of a family). The same id always gets the same pair within a
 * file. Meal-eligible = the dish is a main, unless `over` says otherwise; popular (pop_global 0.9); a China-region
 * dish has pop_home_CN 0.9 and the `everyday` tier, so it is a home dish for a China home (AC-12-09).
 */
export function tasteFor(d: Dish, over: Partial<DishTaste> = {}): DishTaste {
  let i = tasteIndex.get(d.dishId);
  if (i === undefined) {
    i = tasteIndex.size;
    tasteIndex.set(d.dishId, i);
  }
  const china = d.countryCode !== null && CHINA_CODES.has(d.countryCode);
  const sources = Object.fromEntries(SOURCE_FAMILIES.map((f) => [f, 0])) as Record<string, number>;
  sources.citrusy = 0.8;
  sources.herbal = 0.6;
  return {
    mealEligible: d.mealRole === "main",
    isCommonVersion: true,
    pattern: PATTERNS[i % PATTERNS.length]!,
    carrier: CARRIERS[i % CARRIERS.length]!,
    crispElement: "none",
    mainIngredient: MAINS[Math.floor(i / EAT_FORMATS.length) % MAINS.length]!,
    mainSeasoned: "carried",
    eatFormat: EAT_FORMATS[i % EAT_FORMATS.length]!,
    numbing: d.numbingLevel ?? 0,
    flavourSources: sources,
    popGlobal: 0.9,
    popHomeCn: china ? 0.9 : null,
    chinaTier: china ? "everyday" : null,
    ...over,
  };
}

/** `d` with taste-model fields (see tasteFor). */
export function withTaste<T extends Dish>(d: T, over: Partial<DishTaste> = {}): T {
  return { ...d, taste: tasteFor(d, over) };
}

/**
 * The taste-model columns of a `public.dishes` row (#258 layer 3, #259 popularity, `is_common_version`, #281
 * `meal_eligible`), for DB-shaped fixture rows built elsewhere. Distinct (eat_format, main_ingredient) per call index.
 */
export function tasteColumns(i: number, mealRole = "main", over: Record<string, unknown> = {}): Record<string, unknown> {
  const sources = Object.fromEntries(SOURCE_FAMILIES.map((f) => [f, 0])) as Record<string, number>;
  sources.citrusy = 0.8;
  sources.herbal = 0.6;
  return {
    is_common_version: true,
    // Seeded dishes are single-row catalog concepts, so the pipeline derives each as the shown common version
    // (AC-11-53); the column default (false) would leave Today and Swipe with no dish.
    shown_common_version: true,
    meal_eligible: mealRole === "main",
    pattern: PATTERNS[i % PATTERNS.length],
    carrier: CARRIERS[i % CARRIERS.length],
    sauce_amount: 0.5,
    sauce_thickness: 0.5,
    crisp_element: "none",
    crisp_strength: 0,
    main_ingredient: MAINS[Math.floor(i / EAT_FORMATS.length) % MAINS.length],
    main_seasoned: "carried",
    eat_format: EAT_FORMATS[i % EAT_FORMATS.length],
    numbing: 0,
    funk_type: "none",
    eaten_with: [],
    flavour_sources: sources,
    pop_global: 0.9,
    pop_source: "wikimedia",
    pop_home_cn: null,
    pop_home_cn_source: null,
    china_tier: null,
    ...over,
  };
}

export const DAY_MS = 86_400_000;
export const addDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * DAY_MS).toISOString();
