// rankToday (#44): the six Today picks, 3 Cook at home + 3 Eat out (docs/features/02-today.md).
// Pure: no I/O, deterministic for a seed. The caller loads the catalog, the user's rules, homes, favourites,
// profile snapshot and the dish ids shown in the last refresh of the same local day.
//
// Order of work:
// 1. Eligibility first: every candidate must pass the shared `eligible()` (dietary rules, heat, numbing, skips,
//    Not for me, custom dishes; AC-02-07). This module never filters on safety by itself.
// 2. Meal roles: mains only; at Peckish also snacks and small plates, which are preferred (AC-02-05).
// 3. Score: taste fit (`tasteFit`, profile/fit.ts) + richness bias by hunger toward the edge of the user's
//    comfort band (AC-02-06) + Peckish role bonus − favourite-concept penalty + a small seeded jitter.
//    Cook at home additionally penalises dishes over the hunger level's time limit when `makeTimeMin` is known.
// 4. No repeats: dishes (and concepts) shown in the last refresh are used only when fewer than 6 fresh concepts
//    remain, and then only after every fresh dish (AC-02-04).
// 5. Taste of home: when the user has a home and an eligible home dish exists, the best one is placed first, so at
//    least one of the six is a home pick (AC-02-11); otherwise a note is returned and nothing is claimed (AC-02-12).
// 6. The other slots are filled alternately Cook, Eat, Cook, … with no concept twice across the six.
//
// Scores are engine numbers only; they are never shown to the user (PRD §6.3, §6.7).
import { TASTE_CONSTANTS } from "../config/taste-constants";
import { eligible, type EligibilityNote } from "../eligibility/eligibility";
import type { EngineConfig } from "../profile/config";
import { tasteFit } from "../profile/fit";
import type { ProfileSnapshot } from "../profile/types";
import type { Dish, MealRole, UserRules } from "../types";

export const HUNGER_LEVELS = ["peckish", "hungry", "starving"] as const;
export type Hunger = (typeof HUNGER_LEVELS)[number];

export type Segment = "cook" | "eat";

/** One of the user's homes: an ISO 3166 alpha-2 code and that place's catalog cuisine region (dim_place). */
export interface TodayHome {
  readonly countryCode: string;
  readonly cuisineRegion: string | null;
}

export interface RankTodayInput {
  /** Every catalog row the app loaded; custom dishes may be included (eligible() drops them). */
  readonly catalog: readonly Dish[];
  readonly rules: UserRules;
  /** The current taste profile; null falls back to a neutral fit (every dish 0.5) and a 0–1 comfort band. */
  readonly profile: ProfileSnapshot | null;
  readonly homes: readonly TodayHome[];
  /** Dish ids of the onboarding favourites; their concepts rank lower (02-today.md open question 4). */
  readonly favourites: readonly string[];
  readonly hunger: Hunger;
  /** Dish ids shown in the last refresh of the same local day; empty for the first picks of the day. */
  readonly previousPicks: readonly string[];
  readonly seed: number;
  readonly config: EngineConfig;
}

export interface TodayPick {
  readonly dish: Dish;
  readonly segment: Segment;
  /** Same country as a home, or the home's cuisine region under the region fallback; carries the "Taste of home" tag. */
  readonly isHomePick: boolean;
  /** Card notes from eligible(), e.g. "Ask for it without the meat." */
  readonly notes: readonly EligibilityNote[];
}

export type HomeStatus =
  /** The user set no home: no tag, marker or note (AC-02-13). */
  | "no_home"
  /** At least one pick is a Taste of home dish. */
  | "guaranteed"
  /** The user has a home, but no eligible home dish exists after rules are applied (AC-02-12). */
  | "no_eligible_home_dish";

export const NO_HOME_DISH_NOTE = "No dishes from home fit your rules right now.";

export interface TodayResult {
  readonly cook: readonly TodayPick[];
  readonly eat: readonly TodayPick[];
  /** Where the guaranteed Taste of home pick sits; null when no guarantee is claimed. */
  readonly homeSlot: { readonly segment: Segment; readonly index: number } | null;
  readonly home: { readonly status: HomeStatus; readonly note: string | null };
  /** False when fewer than 3 + 3 picks could be built (fewer than 6 eligible concepts). */
  readonly complete: boolean;
  /** Eligible dishes with an allowed meal role; 0 means the "Nothing fits all your rules" state (AC-02-30). */
  readonly nEligible: number;
  readonly engineVersion: string;
}

/**
 * Ranking constants. HEURISTIC starting points, like the profile constants; tune only on the development cohort
 * (AC-11-28). Changing one is an engine change: bump `engine_config.version`.
 */
export const TODAY_CONSTANTS = {
  picksPerSegment: 3,
  /** Weight of the richness bias: closeness of the dish's richness to the band edge the hunger level points at. */
  richnessBiasWeight: 0.3,
  /** At Peckish, snacks and small plates get this bonus; 1 ranks them above every main (taste fit is 0–1). */
  peckishSmallRoleBonus: 1,
  /** Cook at home time limits per hunger level, in minutes (AC-02-06). */
  cookTimeLimitMin: { peckish: 15, hungry: 45, starving: 25 } as Readonly<Record<Hunger, number>>,
  /** Cook at home penalty for a dish over the time limit; 1 ranks it below every dish within the limit. */
  overTimePenalty: 1,
  /**
   * Eat out ranks a dish that fits the Cook at home time limit this much lower, so quick dishes are left for
   * Cook at home when both segments would take them. Only applies when `makeTimeMin` is known.
   */
  eatOutQuickYield: 0.05,
  /** A favourite's concept ranks this much lower (allowed, but the first session mostly shows new dishes). */
  favouritePenalty: 0.3,
  /** Amplitude of the seeded jitter that varies picks between refreshes and breaks ties. */
  jitter: 0.02,
  /** Fit used when there is no profile or no weighted dimension. */
  neutralFit: 0.5,
  /** Fewer catalog dishes than this from a home country turns on the home's cuisine-region fallback (AC-02-11). */
  minHomeCountryDishes: TASTE_CONSTANTS.HOME_REGION_FALLBACK_MIN,
} as const;

export const ALLOWED_ROLES: Readonly<Record<Hunger, ReadonlySet<MealRole>>> = {
  peckish: new Set<MealRole>(["main", "snack", "small plate"]),
  hungry: new Set<MealRole>(["main"]),
  starving: new Set<MealRole>(["main"]),
};
const SMALL_ROLES: ReadonlySet<MealRole> = new Set<MealRole>(["snack", "small plate"]);

/** FNV-1a hash of seed + dish id, then one mulberry32 step: a stable 0–1 number per (seed, dish). */
function seededUnit(seed: number, key: string): number {
  let h = 0x811c9dc5 ^ (seed >>> 0);
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let t = (h + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

interface Candidate {
  readonly dish: Dish;
  readonly notes: readonly EligibilityNote[];
  readonly isHome: boolean;
  /** 0 = fresh, 1 = shown in the last refresh (used only when fresh concepts run out). */
  readonly tier: 0 | 1;
  readonly score: Readonly<Record<Segment, number>>;
}

function better(segment: Segment) {
  return (a: Candidate, b: Candidate) =>
    a.tier - b.tier || b.score[segment] - a.score[segment] || (a.dish.dishId < b.dish.dishId ? -1 : 1);
}

/** Home countries, plus the cuisine regions of homes whose country has too few catalog dishes. */
export function homeMatcher(homes: readonly TodayHome[], catalog: readonly Dish[]): (dish: Dish) => boolean {
  const countries = new Set(homes.map((h) => h.countryCode));
  const perCountry = new Map<string, number>();
  for (const d of catalog) {
    if (d.source === "catalog" && d.countryCode) perCountry.set(d.countryCode, (perCountry.get(d.countryCode) ?? 0) + 1);
  }
  const regions = new Set<string>();
  for (const h of homes) {
    if (h.cuisineRegion && (perCountry.get(h.countryCode) ?? 0) < TODAY_CONSTANTS.minHomeCountryDishes) {
      regions.add(h.cuisineRegion);
    }
  }
  return (d) => (d.countryCode !== null && countries.has(d.countryCode)) || regions.has(d.region);
}

export function rankToday(input: RankTodayInput): TodayResult {
  const { catalog, rules, profile, homes, hunger, seed, config } = input;
  const C = TODAY_CONSTANTS;
  const roles = ALLOWED_ROLES[hunger] ?? ALLOWED_ROLES.hungry;
  const isHomeDish = homeMatcher(homes, catalog);
  const favouriteIds = new Set(input.favourites);
  const favouriteConcepts = new Set(catalog.filter((d) => favouriteIds.has(d.dishId)).map((d) => d.conceptId));
  const previousIds = new Set(input.previousPicks);
  const previousConcepts = new Set(catalog.filter((d) => previousIds.has(d.dishId)).map((d) => d.conceptId));

  const band = profile?.dimensions.richness;
  const richnessTarget = hunger === "peckish" ? (band?.low ?? 0) : hunger === "starving" ? (band?.high ?? 1) : null;
  const timeLimit = C.cookTimeLimitMin[hunger];

  // 1–3: eligibility first, then roles, then scores.
  const scored: Omit<Candidate, "tier">[] = [];
  for (const dish of catalog) {
    const verdict = eligible(dish, rules);
    if (!verdict.ok || !roles.has(dish.mealRole)) continue;
    let s = profile ? (tasteFit(profile, dish.flavour, config) ?? C.neutralFit) : C.neutralFit;
    const richness = dish.flavour.richness;
    if (richnessTarget !== null && Number.isFinite(richness)) {
      s += C.richnessBiasWeight * (1 - Math.abs(richness - richnessTarget));
    }
    if (hunger === "peckish" && SMALL_ROLES.has(dish.mealRole)) s += C.peckishSmallRoleBonus;
    if (favouriteConcepts.has(dish.conceptId)) s -= C.favouritePenalty;
    s += C.jitter * seededUnit(seed, dish.dishId);

    const time = dish.makeTimeMin;
    const known = typeof time === "number" && Number.isFinite(time);
    const cook = known && time > timeLimit ? s - C.overTimePenalty : s;
    const eat = known && time <= timeLimit ? s - C.eatOutQuickYield : s;
    scored.push({ dish, notes: verdict.notes, isHome: homes.length > 0 && isHomeDish(dish), score: { cook, eat } });
  }

  // 4: repeats only when fewer than 6 fresh concepts remain.
  const wanted = 2 * C.picksPerSegment;
  const isRepeat = (d: Dish) => previousIds.has(d.dishId) || previousConcepts.has(d.conceptId);
  const freshConcepts = new Set(scored.filter((c) => !isRepeat(c.dish)).map((c) => c.dish.conceptId));
  const allowRepeats = freshConcepts.size < wanted;
  const all: Candidate[] = scored.map((c) => ({ ...c, tier: isRepeat(c.dish) ? 1 : 0 }));
  const pool = allowRepeats ? all : all.filter((c) => c.tier === 0);

  const chosen: Record<Segment, Candidate[]> = { cook: [], eat: [] };
  const usedConcepts = new Set<string>();
  const take = (segment: Segment, c: Candidate) => {
    chosen[segment].push(c);
    usedConcepts.add(c.dish.conceptId);
  };

  // 5: Taste of home first. A home dish from the last refresh is allowed when no fresh one exists:
  // the guarantee (AC-02-11) outranks the no-repeat rule.
  let home: TodayResult["home"] = { status: "no_home", note: null };
  let reserved: Candidate | null = null;
  if (homes.length > 0) {
    const homeFresh = pool.filter((c) => c.isHome);
    const homePool = homeFresh.length > 0 ? homeFresh : all.filter((c) => c.isHome);
    const best = (segment: Segment) => [...homePool].sort(better(segment))[0];
    const [bestCook, bestEat] = [best("cook"), best("eat")];
    if (bestCook && bestEat) {
      const segment: Segment = bestEat.score.eat > bestCook.score.cook ? "eat" : "cook";
      reserved = segment === "cook" ? bestCook : bestEat;
      take(segment, reserved);
      home = { status: "guaranteed", note: null };
    } else {
      home = { status: "no_eligible_home_dish", note: NO_HOME_DISH_NOTE };
    }
  }

  // 6: fill the rest, alternating segments, no concept twice.
  const ranked: Record<Segment, Candidate[]> = {
    cook: [...pool].sort(better("cook")),
    eat: [...pool].sort(better("eat")),
  };
  let turn: Segment = "cook";
  for (;;) {
    const open = (["cook", "eat"] as const).filter((s) => chosen[s].length < C.picksPerSegment);
    if (open.length === 0) break;
    if (!open.includes(turn)) turn = open[0];
    const next = ranked[turn].find((c) => !usedConcepts.has(c.dish.conceptId));
    if (!next) break;
    take(turn, next);
    turn = turn === "cook" ? "eat" : "cook";
  }

  const toPicks = (segment: Segment): TodayPick[] =>
    [...chosen[segment]]
      .sort(better(segment))
      .map((c) => ({ dish: c.dish, segment, isHomePick: c.isHome, notes: c.notes }));
  const cook = toPicks("cook");
  const eat = toPicks("eat");

  let homeSlot: TodayResult["homeSlot"] = null;
  if (reserved) {
    const segment: Segment = chosen.cook.includes(reserved) ? "cook" : "eat";
    const index = (segment === "cook" ? cook : eat).findIndex((p) => p.dish.dishId === reserved.dish.dishId);
    homeSlot = { segment, index };
  }

  return {
    cook,
    eat,
    homeSlot,
    home,
    complete: cook.length === C.picksPerSegment && eat.length === C.picksPerSegment,
    nEligible: scored.length,
    engineVersion: config.version,
  };
}
