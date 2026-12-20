// Test-only helpers for the offline evaluation (#99): a tiny study with neutral places (JP, NL, made-up XT).
// Imported only by *.test.ts files.
import { makeDish } from "../eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { flavour, priorRows } from "../profile/test-fixtures";
import type { Dish, FlavourDimension } from "../types";
import type { EvalData, StudyRater, StudyRating } from "./types";

export function evalDish(id: string, overrides: Parameters<typeof makeDish>[0] = {}): Dish {
  return makeDish({ dishId: id, conceptId: id.split("/")[0], countryCode: "JP", region: "Testland Region", ...overrides });
}

export function rater(studyId: string, overrides: Partial<StudyRater> = {}): StudyRater {
  return {
    studyId,
    consentOrder: 1,
    status: "completed",
    group: null,
    homes: ["JP"],
    favourites: [],
    rules: [],
    skipTerms: [],
    heat: "extra_hot",
    numbing: "bring_the_tingle",
    ...overrides,
  };
}

export function rated(studyId: string, dishId: string, rating: StudyRating["rating"], group: StudyRating["group"] = "random"): StudyRating {
  return { studyId, dishId, eaten: rating !== null, rating, wouldTry: null, group };
}

/** Flavour helper re-exported so tests build vectors in one place. */
export function vec(overrides: Partial<Record<FlavourDimension, number>> = {}, base = 0.5) {
  return flavour(overrides, base);
}

export function evalData(overrides: Partial<EvalData> = {}): EvalData {
  const dishes = overrides.dishes ?? new Map<string, Dish>();
  return {
    dishes,
    sitelinks: new Map(),
    regionPriors: priorRows("Testland Region", 0.3, 0.15),
    cuisineRegionByPlace: new Map([
      ["JP", "Testland Region"],
      ["NL", "Other Region"],
      ["XT", null],
    ]),
    engineConfig: DEFAULT_ENGINE_CONFIG,
    raters: [],
    ratings: [],
    ...overrides,
  };
}

export function byId(dishes: readonly Dish[]): Map<string, Dish> {
  return new Map(dishes.map((d) => [d.dishId, d]));
}
