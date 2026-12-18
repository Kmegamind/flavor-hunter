// Personal limits (docs/features/07-dietary-safety.md AC-07-10..13): heat ceiling, numbing, skip terms
// and Not for me. Applied by `eligible()`; no surface checks them on its own. Pure: no I/O.
//
// Safety model: fail closed, like the dietary rules. A missing or invalid heat value, an invalid stored
// numbing level or an unrecognised setting hides the dish (or applies the strictest setting); it never lets
// a dish through. Ingredient matching uses the shared lexicon (`../lexicon/lexicon.ts`).
import {
  HEAT_LEVELS,
  NUMBING_SETTINGS,
  type Dish,
  type GrammarIngredient,
  type HeatLevel,
  type NumbingSetting,
  type UserRules,
} from "../types";
import { LEXICON, findTerms, skipGroup } from "../lexicon/lexicon";

/** Upper end of each heat level on the 0–1 `chili_heat` scale (Q12). */
export const HEAT_CEILINGS: Readonly<Record<HeatLevel, number>> = {
  not_spicy: 0.12,
  mild: 0.35,
  medium: 0.6,
  hot: 0.82,
  extra_hot: 1.0,
};
export const HEAT_TOLERANCE = 0.03;
/** Ceiling + tolerance, written out so the comparison has no floating-point drift (0.6 + 0.03 ≠ 0.63). */
export const HEAT_LIMITS: Readonly<Record<HeatLevel, number>> = {
  not_spicy: 0.15,
  mild: 0.38,
  medium: 0.63,
  hot: 0.85,
  extra_hot: 1.03,
};

export type NumbingLevel = 0 | 1 | 2;

/** Where a skip or numbing term was found. Only a `grammar` ingredient can be optional. */
export type MatchSource = "grammar" | "name" | "hidden_risks";

export type LimitExclusion =
  /** The dish's chili heat is above the user's ceiling + tolerance, or not a valid 0–1 number. */
  | { readonly reason: "heat"; readonly level: HeatLevel; readonly limit: number; readonly chiliHeat: number }
  /** A numbing ingredient (or level) the user's numbing setting does not allow. */
  | {
      readonly reason: "numbing";
      readonly setting: NumbingSetting;
      readonly level: NumbingLevel;
      /** The ingredient as written in the grammar (or the matched text); null when only the stored level says so. */
      readonly ingredient: string | null;
    }
  /** A non-optional ingredient matches one of the user's skip terms (or a listed synonym). */
  | { readonly reason: "skip"; readonly term: string; readonly ingredient: string; readonly where: MatchSource }
  /** The user marked this dish Not for me. */
  | { readonly reason: "not_for_me" };

/** "Skip the {ingredient}." for an optional ingredient that hits a numbing or skip limit. */
export interface LimitNote {
  readonly limit: "numbing" | "skip";
  readonly ingredient: string;
  readonly text: string;
}

export interface LimitsResult {
  readonly excludedBy: readonly LimitExclusion[];
  readonly notes: readonly LimitNote[];
}

interface Located {
  readonly ingredient: string;
  readonly tier: "base" | "body" | "accent";
  readonly item: GrammarIngredient;
}

function grammarIngredients(dish: Dish): Located[] {
  const out: Located[] = [];
  for (const tier of ["base", "body", "accent"] as const) {
    for (const item of dish.flavourGrammar?.[tier] ?? []) out.push({ ingredient: item.ingredient, tier, item });
  }
  return out;
}

/** Same rule as the pipeline (int_dish_derived_attributes.sql): optional -> 1; body tier or prominence >= 0.5 -> 2; else 1. */
function numbingLevelOf({ tier, item }: Located): NumbingLevel {
  if (item.optional === true) return 1;
  if (tier === "body" || !(item.prominence < 0.5)) return 2;
  return 1;
}

function storedNumbingLevel(dish: Dish): NumbingLevel {
  const v = dish.numbingLevel as unknown;
  if (v === null || v === undefined) return 0;
  if (v === 0 || v === 1 || v === 2) return v;
  return 2; // invalid value: assume strong (fail closed)
}

function skipNote(limit: LimitNote["limit"], ingredient: string): LimitNote {
  return { limit, ingredient, text: `Skip the ${ingredient}.` };
}

function checkHeat(dish: Dish, rawLevel: HeatLevel): LimitExclusion[] {
  const level: HeatLevel = (HEAT_LEVELS as readonly string[]).includes(rawLevel) ? rawLevel : "not_spicy";
  const limit = HEAT_LIMITS[level];
  const chiliHeat = dish.flavour?.chili_heat as number;
  const valid = typeof chiliHeat === "number" && Number.isFinite(chiliHeat) && chiliHeat >= 0;
  return valid && chiliHeat <= limit ? [] : [{ reason: "heat", level, limit, chiliHeat }];
}

function checkNumbing(dish: Dish, rawSetting: NumbingSetting, notes: LimitNote[]): LimitExclusion[] {
  const setting: NumbingSetting = (NUMBING_SETTINGS as readonly string[]).includes(rawSetting) ? rawSetting : "no_numbing";
  if (setting === "bring_the_tingle") return [];

  const terms = LEXICON.numbing_terms;
  const hits = grammarIngredients(dish).filter((g) => findTerms(g.ingredient, terms).length > 0);
  const inName = findTerms(dish.canonicalName ?? "", terms).length > 0;
  const inRisks = findTerms(dish.hiddenIngredientRisks ?? "", terms).length > 0;

  // Level: the strongest of the stored level, the grammar hits, and 2 for a name or hidden-risk mention
  // the grammar does not explain (its strength is unknown, so assume strong).
  let level: NumbingLevel = storedNumbingLevel(dish);
  for (const hit of hits) level = Math.max(level, numbingLevelOf(hit)) as NumbingLevel;
  if ((inName || inRisks) && hits.length === 0) level = 2;

  if (setting === "a_little") {
    if (level < 2) return [];
    const strongest = hits.find((h) => numbingLevelOf(h) === 2);
    return [{ reason: "numbing", setting, level, ingredient: strongest?.ingredient ?? null }];
  }

  // No numbing: any non-optional numbing ingredient, any hidden-risk mention, or a stored level / name the
  // optional ingredients do not explain, hides the dish. Optional ones only add "Skip the …".
  const required = hits.filter((h) => h.item.optional !== true);
  const optional = hits.filter((h) => h.item.optional === true);
  if (required.length > 0) return [{ reason: "numbing", setting, level, ingredient: required[0].ingredient }];
  if (inRisks) return [{ reason: "numbing", setting, level, ingredient: dish.hiddenIngredientRisks }];
  if (optional.length === 0 && (level > 0 || inName)) {
    return [{ reason: "numbing", setting, level, ingredient: inName ? dish.canonicalName : null }];
  }
  for (const h of optional) notes.push(skipNote("numbing", h.ingredient));
  return [];
}

function checkSkips(dish: Dish, skipTerms: readonly string[], notes: LimitNote[]): LimitExclusion[] {
  const excludedBy: LimitExclusion[] = [];
  const grammar = grammarIngredients(dish);
  for (const term of skipTerms ?? []) {
    const group = skipGroup(term);
    if (group.length === 0) continue; // blank term: nothing to skip
    const hits = grammar.filter((g) => findTerms(g.ingredient, group).length > 0);
    const required = hits.filter((h) => h.item.optional !== true);
    const optional = hits.filter((h) => h.item.optional === true);
    for (const h of required) excludedBy.push({ reason: "skip", term, ingredient: h.ingredient, where: "grammar" });
    if (dish.hiddenIngredientRisks && findTerms(dish.hiddenIngredientRisks, group).length > 0) {
      excludedBy.push({ reason: "skip", term, ingredient: dish.hiddenIngredientRisks, where: "hidden_risks" });
    }
    // A name mention is explained only by a grammar ingredient for the same term; otherwise hide the dish.
    if (hits.length === 0 && findTerms(dish.canonicalName ?? "", group).length > 0) {
      excludedBy.push({ reason: "skip", term, ingredient: dish.canonicalName, where: "name" });
    }
    for (const h of optional) notes.push(skipNote("skip", h.ingredient));
  }
  return excludedBy;
}

/**
 * Personal limits for one dish. Notes are returned only when nothing excludes the dish.
 * Not for me matches the exact `dishId`; other variants of the same concept stay eligible.
 */
export function checkLimits(dish: Dish, userRules: UserRules): LimitsResult {
  const notes: LimitNote[] = [];
  const excludedBy: LimitExclusion[] = [
    ...checkHeat(dish, userRules.heat),
    ...checkNumbing(dish, userRules.numbing, notes),
    ...checkSkips(dish, userRules.skipTerms, notes),
  ];
  if ((userRules.notForMe ?? []).includes(dish.dishId)) excludedBy.push({ reason: "not_for_me" });
  if (excludedBy.length > 0) return { excludedBy, notes: [] };
  const byIngredient = new Map<string, LimitNote>();
  for (const note of notes) if (!byIngredient.has(note.ingredient)) byIngredient.set(note.ingredient, note);
  return { excludedBy: [], notes: [...byIngredient.values()] };
}
