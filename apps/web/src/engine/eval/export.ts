// The study export the offline scorer reads (#99). One JSON document, study ids only: no names, emails, account ids
// or interview material (plan §3.1). It is a build artefact: keep it out of git.
//
// {
//   "format": "flavor-hunter-eval-export/1",
//   "engine_config": { "version": "...", "config": { ...the frozen engine_config row... } },
//   "region_priors": [{ "region", "meal_group", "dimension", "prior_mean", "prior_sd" }],
//   "places": [{ "iso2", "cuisine_region" }],
//   "dishes": [ the catalog export's dish rows (export_catalog.py) plus "country_code" and "wd_sitelinks" ],
//   "participants": [{ "study_id", "consent_at" | "consent_order", "status"?: "completed" | "test",
//                      "group"?: "dev" | "eval", "homes", "favourites", "rules", "skip_terms", "heat", "numbing" }],
//   "ratings": [{ "study_id", "dish_id", "eaten", "rating", "would_try", "group"?: "home" | "known" | "random" }]
// }
//
// Dietary data fails closed exactly as the app's catalog snapshot does: a missing or unrecognised status is `unknown`,
// which the eligibility function never treats as compatible. A missing flavour value stays missing (NaN). Anything
// else malformed stops the run.
import { parseEngineConfig } from "../profile/config";
import type { MealGroup, RegionPriorRow } from "../profile/types";
import {
  DIETARY_RULES,
  DIETARY_STATUSES,
  FLAVOUR_DIMENSIONS,
  HEAT_LEVELS,
  MEAL_ROLES,
  NUMBING_SETTINGS,
  type DietaryRule,
  type DietaryStatus,
  type DietaryStatuses,
  type Dish,
  type FlavourDimension,
  type FlavourGrammar,
  type FlavourVector,
  type GrammarIngredient,
  type HeatLevel,
  type MealRole,
  type NumbingSetting,
} from "../types";
import { EvalInputError } from "./score";
import {
  RATINGS,
  SAMPLE_GROUPS,
  WOULD_TRY,
  type EvalData,
  type Rating,
  type SampleGroup,
  type StudyRater,
  type StudyRating,
  type WouldTry,
} from "./types";

export const EVAL_EXPORT_FORMAT = "flavor-hunter-eval-export/1";

type Obj = Record<string, unknown>;

function fail(message: string): never {
  throw new EvalInputError(`eval export: ${message}`);
}

function isObj(x: unknown): x is Obj {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function list(raw: Obj, key: string): Obj[] {
  const v = raw[key];
  if (!Array.isArray(v) || !v.every(isObj)) fail(`${key} must be an array of objects`);
  return v as Obj[];
}

function text(row: Obj, key: string, where: string): string {
  const v = row[key];
  if (typeof v !== "string" || v.trim() === "") fail(`${where}: ${key} must be a non-empty string`);
  return v;
}

function optText(row: Obj, key: string, where: string): string | null {
  const v = row[key];
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") fail(`${where}: ${key} must be a string or null`);
  return v;
}

function strings(row: Obj, key: string, where: string): string[] {
  const v = row[key] ?? [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) fail(`${where}: ${key} must be an array of strings`);
  return v as string[];
}

function oneOf<T extends string>(values: readonly T[], v: unknown, what: string): T {
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) fail(`${what}: unknown value ${String(v)}`);
  return v as T;
}

function optOneOf<T extends string>(values: readonly T[], v: unknown, what: string): T | null {
  return v === null || v === undefined ? null : oneOf(values, v, what);
}

function optNumber(v: unknown, what: string): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${what} must be a number or null`);
  return v;
}

// ------------------------------------------------------------------------------------------------ dishes

const STATUS_SET: ReadonlySet<string> = new Set(DIETARY_STATUSES);
const DIMENSION_SET: ReadonlySet<string> = new Set(FLAVOUR_DIMENSIONS);

function grammarItem(id: string, raw: unknown): GrammarIngredient {
  if (!isObj(raw) || typeof raw.ingredient !== "string") fail(`dish ${id}: flavour_grammar item without an ingredient`);
  const prominence = typeof raw.prominence === "number" && Number.isFinite(raw.prominence) ? raw.prominence : 0;
  const drives = Array.isArray(raw.drives)
    ? (raw.drives.filter((d) => typeof d === "string" && DIMENSION_SET.has(d)) as FlavourDimension[])
    : [];
  return { ingredient: raw.ingredient, prominence, drives, optional: raw.optional === true };
}

function grammar(id: string, raw: unknown): FlavourGrammar {
  if (raw === null || raw === undefined) return { base: [], body: [], accent: [] };
  if (!isObj(raw)) fail(`dish ${id}: flavour_grammar must be an object`);
  const tier = (name: "base" | "body" | "accent") => {
    const items = raw[name];
    return Array.isArray(items) ? items.map((i) => grammarItem(id, i)) : [];
  };
  return { base: tier("base"), body: tier("body"), accent: tier("accent") };
}

function smallInt<T extends number>(id: string, key: string, v: unknown, min: number, max: number): T | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    fail(`dish ${id}: ${key} must be an integer in ${min}-${max} or null`);
  }
  return v as T;
}

function dishFromRow(row: Obj): Dish {
  const id = text(row, "dish_id", "dish");
  const where = `dish ${id}`;
  const flavourRaw = row.flavour;
  if (!isObj(flavourRaw)) fail(`${where}: flavour must be an object`);
  const flavour = Object.fromEntries(
    FLAVOUR_DIMENSIONS.map((d) => {
      const v = flavourRaw[d];
      if (v === null || v === undefined) return [d, Number.NaN];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) fail(`${where}: ${d} must be in 0-1 or null`);
      return [d, v];
    }),
  ) as FlavourVector;
  const dietaryRaw = isObj(row.dietary) ? row.dietary : {};
  const dietary = Object.fromEntries(
    DIETARY_RULES.map((rule) => {
      const s = dietaryRaw[rule];
      return [rule, typeof s === "string" && STATUS_SET.has(s) ? (s as DietaryStatus) : "unknown"];
    }),
  ) as DietaryStatuses;
  const source = oneOf(["catalog", "llm_lookup"] as const, row.source, `${where}: source`);
  return {
    dishId: id,
    conceptId: text(row, "concept_id", where),
    source,
    batch: optText(row, "batch", where),
    canonicalName: text(row, "canonical_name", where),
    variantLabel: optText(row, "variant_label", where),
    region: text(row, "region", where),
    subregion: optText(row, "subregion", where),
    countryCode: optText(row, "country_code", where),
    mealRole: oneOf<MealRole>(MEAL_ROLES, row.meal_role, `${where}: meal_role`),
    isGated: row.is_gated === true,
    isEligibleAfterConsensus: row.is_eligible_after_consensus === true,
    ratingSource: optText(row, "rating_source", where) ?? "",
    labelVersion: optText(row, "label_version", where) ?? "",
    flavour,
    dietary,
    hiddenIngredientRisks: optText(row, "hidden_ingredient_risks", where),
    flavourGrammar: grammar(id, row.flavour_grammar),
    numbingLevel: smallInt<0 | 1 | 2>(id, "numbing_level", row.numbing_level, 0, 2),
    makeTimeMin: smallInt<number>(id, "make_time_min", row.make_time_min, 1, 1440),
    homeMakeDifficulty: smallInt<0 | 1 | 2 | 3>(id, "home_make_difficulty", row.home_make_difficulty, 0, 3),
    eatOutUs: smallInt<1 | 2 | 3 | 4 | 5>(id, "eat_out_us", row.eat_out_us, 1, 5),
  };
}

// ------------------------------------------------------------------------------------------------ raters

/** Participant fields the export may carry: study answers and study_profiles bookkeeping, nothing identifying. */
const PARTICIPANT_KEYS: ReadonlySet<string> = new Set([
  "study_id",
  "consent_at",
  "consent_order",
  "status",
  "group",
  "homes",
  "favourites",
  "rules",
  "skip_terms",
  "heat",
  "numbing",
  "onboarding_step",
  "onboarding_done_at",
  "sample",
  "sample_seed",
  "sampled_at",
  "completed_at",
  "updated_at",
]);

function raterFromRow(row: Obj): Omit<StudyRater, "consentOrder"> & { order: number | null; consentAt: string | null } {
  const studyId = text(row, "study_id", "participant");
  const where = `participant ${studyId}`;
  for (const key of Object.keys(row)) {
    if (!PARTICIPANT_KEYS.has(key)) fail(`${where}: field ${key} is not allowed (study ids only)`);
  }
  const order = optNumber(row.consent_order, `${where}: consent_order`);
  if (order !== null && (!Number.isInteger(order) || order < 1)) fail(`${where}: consent_order must be a positive integer`);
  return {
    studyId,
    order,
    consentAt: optText(row, "consent_at", where),
    status: row.status === undefined || row.status === null ? "completed" : oneOf(["completed", "test"] as const, row.status, `${where}: status`),
    group: optOneOf(["dev", "eval"] as const, row.group, `${where}: group`),
    homes: strings(row, "homes", where),
    favourites: strings(row, "favourites", where),
    rules: strings(row, "rules", where).map((r) => oneOf<DietaryRule>(DIETARY_RULES, r, `${where}: rule`)),
    skipTerms: strings(row, "skip_terms", where),
    heat: optOneOf<HeatLevel>(HEAT_LEVELS, row.heat, `${where}: heat`),
    numbing: optOneOf<NumbingSetting>(NUMBING_SETTINGS, row.numbing, `${where}: numbing`),
  };
}

function ratingFromRow(row: Obj): StudyRating {
  const studyId = text(row, "study_id", "rating");
  const dishId = text(row, "dish_id", "rating");
  const where = `rating ${studyId} / ${dishId}`;
  if (typeof row.eaten !== "boolean") fail(`${where}: eaten must be true or false`);
  const rating = optOneOf<Rating>(RATINGS, row.rating, `${where}: rating`);
  const wouldTry = optOneOf<WouldTry>(WOULD_TRY, row.would_try, `${where}: would_try`);
  // The study_ratings answer shape: eaten with a rating and no would_try, or not eaten with no rating.
  if (row.eaten ? rating === null || wouldTry !== null : rating !== null) fail(`${where}: eaten, rating and would_try disagree`);
  return { studyId, dishId, eaten: row.eaten, rating, wouldTry, group: optOneOf<SampleGroup>(SAMPLE_GROUPS, row.group, `${where}: group`) };
}

// ------------------------------------------------------------------------------------------------ document

export function parseEvalExport(raw: unknown): EvalData {
  if (!isObj(raw)) fail("must be a JSON object");
  if (raw.format !== EVAL_EXPORT_FORMAT) fail(`format must be ${EVAL_EXPORT_FORMAT}, got ${String(raw.format)}`);

  const ec = raw.engine_config;
  if (!isObj(ec)) fail("engine_config must be { version, config }");
  let engineConfig;
  try {
    engineConfig = parseEngineConfig(ec.config);
  } catch (e) {
    fail((e as Error).message);
  }
  if (engineConfig.version !== ec.version) fail(`engine_config row ${String(ec.version)} holds version ${engineConfig.version}`);

  const regionPriors: RegionPriorRow[] = list(raw, "region_priors").map((r) => ({
    region: text(r, "region", "region prior"),
    mealGroup: oneOf<MealGroup>(["main", "snack_small_plate"], r.meal_group, "region prior meal_group"),
    dimension: text(r, "dimension", "region prior"),
    priorMean: optNumber(r.prior_mean, "region prior prior_mean") ?? Number.NaN,
    priorSd: optNumber(r.prior_sd, "region prior prior_sd"),
  }));

  const cuisineRegionByPlace = new Map<string, string | null>();
  for (const p of list(raw, "places")) cuisineRegionByPlace.set(text(p, "iso2", "place"), optText(p, "cuisine_region", "place"));

  const dishes = new Map<string, Dish>();
  const sitelinks = new Map<string, number>();
  for (const row of list(raw, "dishes")) {
    // AC-11-49: a relabel_pending dish (published, not reviewed yet) is hidden from every app ranking, so the offline
    // scorer never sees it either. Any other unknown source still stops the parse in dishFromRow.
    if (row.source === "relabel_pending") continue;
    const dish = dishFromRow(row);
    if (dishes.has(dish.dishId)) fail(`duplicate dish ${dish.dishId}`);
    dishes.set(dish.dishId, dish);
    const links = optNumber(row.wd_sitelinks, `dish ${dish.dishId}: wd_sitelinks`);
    if (links !== null) sitelinks.set(dish.dishId, links);
  }

  const parsed = list(raw, "participants").map(raterFromRow);
  const ids = new Set<string>();
  for (const p of parsed) {
    if (ids.has(p.studyId)) fail(`duplicate participant ${p.studyId}`);
    ids.add(p.studyId);
  }
  const anyOrder = parsed.some((p) => p.order !== null);
  if (anyOrder && parsed.some((p) => p.order === null)) fail("consent_order must be given for every participant or none");
  if (!anyOrder && parsed.some((p) => p.consentAt === null || Number.isNaN(Date.parse(p.consentAt)))) {
    fail("every participant needs consent_order or a readable consent_at");
  }
  const byConsent = anyOrder
    ? [...parsed].sort((a, b) => a.order! - b.order!)
    : [...parsed].sort((a, b) => Date.parse(a.consentAt!) - Date.parse(b.consentAt!) || (a.studyId < b.studyId ? -1 : 1));
  const raters: StudyRater[] = byConsent.map(({ order, consentAt: _at, ...r }, i) => {
    void _at;
    return { ...r, consentOrder: order ?? i + 1 };
  });

  return {
    dishes,
    sitelinks,
    regionPriors,
    cuisineRegionByPlace,
    engineConfig,
    raters,
    ratings: list(raw, "ratings").map(ratingFromRow),
  };
}
