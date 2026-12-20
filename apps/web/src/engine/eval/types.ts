// Types for the offline model evaluation (#99, AC-11-24; docs/research/model-evaluation-plan.md §2).
// The scorer reads one study export (study ids only, no names or emails) and writes per-dish scores for the
// harness in analysis/model_eval/ (#94).
import type { EngineConfig } from "../profile/config";
import type { RegionPriorRow } from "../profile/types";
import type { DietaryRule, Dish, HeatLevel, NumbingSetting } from "../types";

/** The rankers the harness requires, then the popular sensitivity variants (plan §9 item 3). */
export const RANKERS = ["full", "region_only", "popular", "popular_m1", "popular_m10"] as const;
export type Ranker = (typeof RANKERS)[number];

/** Pseudo-ratings of the popular ranker; development users may choose one of these (plan §2, §4). */
export const POPULAR_M_CHOICES = [1, 3, 10] as const;
export type PopularM = (typeof POPULAR_M_CHOICES)[number];
export const DEFAULT_POPULAR_M: PopularM = 3;

export const RATINGS = ["loved", "fine", "not_for_me"] as const;
export type Rating = (typeof RATINGS)[number];
export const WOULD_TRY = ["yes", "maybe", "no"] as const;
export type WouldTry = (typeof WOULD_TRY)[number];
/** The sample group a rated dish came from (study_profiles.sample, AC-11-31). */
export const SAMPLE_GROUPS = ["home", "known", "random"] as const;
export type SampleGroup = (typeof SAMPLE_GROUPS)[number];

/** One rater: study_participants + study_profiles. `status` "test" marks a test session (excluded, plan §3.1). */
export interface StudyRater {
  readonly studyId: string;
  /** 1-based order of consent (the block-of-3 split uses it, plan §3.2). */
  readonly consentOrder: number;
  readonly status: "completed" | "test";
  /** Development or evaluation group if assigned at consent; null lets the harness apply the seeded split. */
  readonly group: "dev" | "eval" | null;
  /** Home places, ISO 3166-1 alpha-2, in the rater's order. */
  readonly homes: readonly string[];
  readonly favourites: readonly string[];
  readonly rules: readonly DietaryRule[];
  readonly skipTerms: readonly string[];
  /** Null until answered; eligibility then reads the strictest setting (fails closed), as the study does. */
  readonly heat: HeatLevel | null;
  readonly numbing: NumbingSetting | null;
}

/** One study_ratings row. */
export interface StudyRating {
  readonly studyId: string;
  readonly dishId: string;
  readonly eaten: boolean;
  readonly rating: Rating | null;
  readonly wouldTry: WouldTry | null;
  readonly group: SampleGroup | null;
}

/** Everything the scorer needs, already parsed into engine types. */
export interface EvalData {
  readonly dishes: ReadonlyMap<string, Dish>;
  /** Wikidata language-edition count per dish id (popular tie-break); a missing dish counts as 0. */
  readonly sitelinks: ReadonlyMap<string, number>;
  readonly regionPriors: readonly RegionPriorRow[];
  /** places.cuisine_region per ISO code (null when the place has none). */
  readonly cuisineRegionByPlace: ReadonlyMap<string, string | null>;
  /** The frozen engine_config (plan §10). */
  readonly engineConfig: EngineConfig;
  readonly raters: readonly StudyRater[];
  readonly ratings: readonly StudyRating[];
}

/** One row of the scores CSV the harness reads: study_id, dish_id, ranker, score. Higher ranks first. */
export interface ScoreRow {
  readonly studyId: string;
  readonly dishId: string;
  readonly ranker: Ranker;
  readonly score: number;
}
