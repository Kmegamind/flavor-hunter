// Offline scoring for the model evaluation (#99, AC-11-24; docs/research/model-evaluation-plan.md §2).
// Pure: no I/O, no clock, no randomness. scripts/eval-score.ts reads the export and writes the CSVs.
//
// For every rater (test sessions excluded) and every dish they rated, three rankers give a score; higher ranks first:
//   full         the per-dish taste score rankToday (#44) orders candidates by: tasteFit on the profile buildProfile()
//                builds from home region prior + heat + the 3 favourites (+ in-app signals: raters have none), minus
//                rankToday's favourite-concept penalty. Slot rules, hunger bias and jitter are not applied (plan §2).
//   region_only  the same score function and constants with favourites and signals removed (prior + heat only).
//   popular      leave-one-user-out Loved share smoothed toward the global mean, (loved + m p) / (eaten + m), over the
//                raters other than this one; ties broken by Wikidata language-edition count, higher first. The score
//                written is the dense rank of (share, language editions), so the tie-break is part of the order and
//                only exact ties are left for the harness's tie-aware NDCG. Variants with m = 1 and m = 10 are
//                written as popular_m1 / popular_m10 for sensitivity analysis 3 (plan §9).
//
// Eligibility is decided ONCE per rater and dish with the shared `eligible()` (feature 07), before any ranker runs,
// and every ranker scores exactly that list. The rating tool only ever showed eligible dishes (AC-11-31), so a rated
// dish that fails now (or is missing from the catalog) stops the run instead of being dropped (plan §2).
import { eligible } from "../eligibility/eligibility";
import { tasteFit } from "../profile/fit";
import { buildProfile } from "../profile/profile";
import type { ProfileSnapshot } from "../profile/types";
import { TODAY_CONSTANTS } from "../today/rank-today";
import type { Dish, FlavourVector, UserRules } from "../types";
import {
  DEFAULT_POPULAR_M,
  POPULAR_M_CHOICES,
  type EvalData,
  type PopularM,
  type Ranker,
  type SampleGroup,
  type ScoreRow,
  type StudyRater,
  type StudyRating,
} from "./types";

export class EvalInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvalInputError";
  }
}

/** The rater's rules exactly as the rating study applies them (src/server/study/profile.ts studyRules). */
export function raterRules(r: StudyRater): UserRules {
  return {
    dietary: [...r.rules],
    heat: r.heat ?? "not_spicy",
    numbing: r.numbing ?? "no_numbing",
    skipTerms: [...r.skipTerms],
    notForMe: [],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Popular

interface Counts {
  eaten: number;
  loved: number;
}

/** Eaten-and-rated counts per dish and per rater over the counted raters, so leave-one-out is a subtraction. */
class PopularIndex {
  private readonly total: Counts = { eaten: 0, loved: 0 };
  private readonly byDish = new Map<string, Counts>();
  private readonly byRater = new Map<string, Counts>();
  private readonly own = new Map<string, Counts>();

  constructor(ratings: readonly StudyRating[], counted: ReadonlySet<string>) {
    const bump = (map: Map<string, Counts>, key: string, loved: boolean) => {
      const c = map.get(key) ?? { eaten: 0, loved: 0 };
      c.eaten += 1;
      if (loved) c.loved += 1;
      map.set(key, c);
    };
    for (const r of ratings) {
      if (!counted.has(r.studyId) || !r.eaten || r.rating === null) continue;
      const loved = r.rating === "loved";
      this.total.eaten += 1;
      if (loved) this.total.loved += 1;
      bump(this.byDish, r.dishId, loved);
      bump(this.byRater, r.studyId, loved);
      bump(this.own, `${r.studyId}\u0000${r.dishId}`, loved);
    }
  }

  share(studyId: string, dishId: string, m: number): number {
    const zero = { eaten: 0, loved: 0 };
    const me = this.byRater.get(studyId) ?? zero;
    const eatenOthers = this.total.eaten - me.eaten;
    // No other rater answered anything (the one-rater owner pilot): p = 0, so every dish ties at 0.
    const p = eatenOthers > 0 ? (this.total.loved - me.loved) / eatenOthers : 0;
    const dish = this.byDish.get(dishId) ?? zero;
    const mine = this.own.get(`${studyId}\u0000${dishId}`) ?? zero;
    return (dish.loved - mine.loved + m * p) / (dish.eaten - mine.eaten + m);
  }
}

function countedRaters(data: EvalData): Set<string> {
  return new Set(data.raters.filter((r) => r.status !== "test").map((r) => r.studyId));
}

/** The popular ranker's smoothed Loved share for one rater and dish (before the language-edition tie-break). */
export function popularShare(data: EvalData, studyId: string, dishId: string, m: number): number {
  return new PopularIndex(data.ratings, countedRaters(data)).share(studyId, dishId, m);
}

const SHARE_EPSILON = 1e-12;

/** Dense rank (1 = lowest) of (share, language editions): equal keys share a rank, so only exact ties remain. */
function popularRanks(
  index: PopularIndex,
  studyId: string,
  dishIds: readonly string[],
  m: number,
  sitelinks: ReadonlyMap<string, number>,
): Map<string, number> {
  const keyed = dishIds.map((id) => ({ id, share: index.share(studyId, id, m), links: sitelinks.get(id) ?? 0 }));
  keyed.sort((a, b) => (Math.abs(a.share - b.share) > SHARE_EPSILON ? a.share - b.share : a.links - b.links));
  const out = new Map<string, number>();
  let rank = 0;
  let prev: (typeof keyed)[number] | null = null;
  for (const k of keyed) {
    if (prev === null || Math.abs(k.share - prev.share) > SHARE_EPSILON || k.links !== prev.links) rank += 1;
    out.set(k.id, rank);
    prev = k;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Full and region-only

function homeRegions(data: EvalData, r: StudyRater): string[] {
  const regions = r.homes
    .map((code) => data.cuisineRegionByPlace.get(code))
    .filter((x): x is string => typeof x === "string" && x !== "");
  return [...new Set(regions)];
}

function raterProfile(data: EvalData, r: StudyRater, withFavourites: boolean): ProfileSnapshot {
  const favourites = withFavourites ? r.favourites : [];
  const flavours = new Map<string, FlavourVector>();
  for (const id of favourites) {
    const d = data.dishes.get(id);
    if (d) flavours.set(id, d.flavour);
  }
  return buildProfile(
    {
      homeRegions: homeRegions(data, r),
      regionPriors: data.regionPriors,
      heat: raterRules(r).heat,
      favourites,
      signals: [],
      flavours,
    },
    data.engineConfig,
  );
}

function engineScores(data: EvalData, r: StudyRater, dishes: readonly Dish[], withFavourites: boolean): Map<string, number> {
  const profile = raterProfile(data, r, withFavourites);
  const favouriteConcepts = new Set(
    (withFavourites ? r.favourites : []).flatMap((id) => {
      const d = data.dishes.get(id);
      return d ? [d.conceptId] : [];
    }),
  );
  const out = new Map<string, number>();
  for (const dish of dishes) {
    let s = tasteFit(profile, dish.flavour, data.engineConfig) ?? TODAY_CONSTANTS.neutralFit;
    if (favouriteConcepts.has(dish.conceptId)) s -= TODAY_CONSTANTS.favouritePenalty;
    out.set(dish.dishId, s);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The run

export interface ParticipantRow {
  readonly study_id: string;
  readonly consent_order: number;
  readonly status: "completed" | "test";
  /** "" when not assigned at consent (the harness then applies the seeded split). */
  readonly group: "dev" | "eval" | "";
}

export interface RatingRow {
  readonly study_id: string;
  readonly dish_id: string;
  readonly answer: "loved" | "fine" | "not_for_me" | "not_eaten";
  readonly would_try: "yes" | "maybe" | "no" | "";
  readonly stratum: "home" | "widely_known" | "random" | "";
  /** Always true: a rated dish that fails eligibility stops the run before anything is written. */
  readonly eligible: true;
}

export interface ScoreStudyResult {
  readonly scores: readonly ScoreRow[];
  readonly participants: readonly ParticipantRow[];
  readonly ratings: readonly RatingRow[];
  readonly summary: {
    readonly raters: number;
    readonly testSessions: number;
    readonly scoredRaters: number;
    readonly ratedDishes: number;
    readonly popularM: PopularM;
    readonly engineVersion: string;
  };
}

const STRATUM: Readonly<Record<SampleGroup, RatingRow["stratum"]>> = {
  home: "home",
  known: "widely_known",
  random: "random",
};

export interface ScoreStudyOptions {
  /** The popular ranker's pseudo-ratings, chosen on development users from {1, 3, 10} (plan §4). */
  readonly popularM?: PopularM;
}

export function scoreStudy(data: EvalData, options: ScoreStudyOptions = {}): ScoreStudyResult {
  const popularM = options.popularM ?? DEFAULT_POPULAR_M;
  if (!POPULAR_M_CHOICES.includes(popularM)) throw new EvalInputError(`popular m must be one of 1, 3, 10`);

  const raterById = new Map<string, StudyRater>();
  for (const r of data.raters) {
    if (raterById.has(r.studyId)) throw new EvalInputError(`duplicate rater ${r.studyId}`);
    raterById.set(r.studyId, r);
  }
  const ratingsByRater = new Map<string, StudyRating[]>();
  const seen = new Set<string>();
  for (const x of data.ratings) {
    if (!raterById.has(x.studyId)) throw new EvalInputError(`rating for ${x.dishId} by ${x.studyId}, who is not a rater`);
    const key = `${x.studyId}\u0000${x.dishId}`;
    if (seen.has(key)) throw new EvalInputError(`duplicate rating ${x.studyId} / ${x.dishId}`);
    seen.add(key);
    const list = ratingsByRater.get(x.studyId) ?? [];
    list.push(x);
    ratingsByRater.set(x.studyId, list);
  }

  const scored = [...data.raters]
    .filter((r) => r.status !== "test")
    .sort((a, b) => a.consentOrder - b.consentOrder || (a.studyId < b.studyId ? -1 : 1));

  // 1. Eligibility, once, for every rater and rated dish: the single list every ranker gets.
  const eligibleByRater = new Map<string, Dish[]>();
  const failures: string[] = [];
  for (const r of scored) {
    const rules = raterRules(r);
    const list: Dish[] = [];
    for (const x of ratingsByRater.get(r.studyId) ?? []) {
      const dish = data.dishes.get(x.dishId);
      if (!dish) failures.push(`${r.studyId} / ${x.dishId}: not in the catalog`);
      else if (!eligible(dish, rules).ok) failures.push(`${r.studyId} / ${x.dishId}: fails the rater's rules`);
      else list.push(dish);
    }
    eligibleByRater.set(r.studyId, list);
  }
  if (failures.length > 0) {
    throw new EvalInputError(
      `${failures.length} rated dishes fail the shared eligibility check; stopping (plan §2): ${failures.slice(0, 5).join("; ")}`,
    );
  }

  // 2. Every ranker scores exactly that list.
  const index = new PopularIndex(data.ratings, countedRaters(data));
  const scores: ScoreRow[] = [];
  for (const r of scored) {
    const dishes = eligibleByRater.get(r.studyId) ?? [];
    const ids = dishes.map((d) => d.dishId);
    const byRanker: [Ranker, Map<string, number>][] = [
      ["full", engineScores(data, r, dishes, true)],
      ["region_only", engineScores(data, r, dishes, false)],
      ["popular", popularRanks(index, r.studyId, ids, popularM, data.sitelinks)],
      ["popular_m1", popularRanks(index, r.studyId, ids, 1, data.sitelinks)],
      ["popular_m10", popularRanks(index, r.studyId, ids, 10, data.sitelinks)],
    ];
    for (const id of ids) {
      for (const [ranker, map] of byRanker) scores.push({ studyId: r.studyId, dishId: id, ranker, score: map.get(id)! });
    }
  }

  const participants: ParticipantRow[] = [...data.raters]
    .sort((a, b) => a.consentOrder - b.consentOrder || (a.studyId < b.studyId ? -1 : 1))
    .map((r) => ({ study_id: r.studyId, consent_order: r.consentOrder, status: r.status, group: r.group ?? "" }));
  const ratings: RatingRow[] = scored.flatMap((r) =>
    (ratingsByRater.get(r.studyId) ?? []).map((x) => ({
      study_id: x.studyId,
      dish_id: x.dishId,
      answer: x.eaten && x.rating !== null ? x.rating : "not_eaten",
      would_try: !x.eaten && x.wouldTry !== null ? x.wouldTry : "",
      stratum: x.group ? STRATUM[x.group] : "",
      eligible: true as const,
    })),
  );

  return {
    scores,
    participants,
    ratings,
    summary: {
      raters: data.raters.length,
      testSessions: data.raters.length - scored.length,
      scoredRaters: scored.length,
      ratedDishes: ratings.length,
      popularM,
      engineVersion: data.engineConfig.version,
    },
  };
}
