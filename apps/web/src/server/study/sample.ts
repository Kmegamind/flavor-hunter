import "server-only";

import { randomInt } from "node:crypto";

import type { Dish } from "../../engine/types";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";

/**
 * The rating study's dish sample (issue #78, feature 11, AC-11-31): about 30 main dishes shown one at a time,
 * 10 from the rater's home region, 10 widely known and 10 random. Every dish is eligible under the rater's own rules
 * (the one entry point, getEligibleDishes, never a filter of its own), none is one of their favourites, and the order
 * comes from a seeded shuffle whose seed is stored with the sample.
 *
 *   home    dishes of the rater's home places; when those have fewer than 10, topped up from the home places'
 *           wider catalog region (the `region` of their dishes)
 *   known   10 drawn from the KNOWN_POOL_SIZE most widely known remaining dishes, by Wikidata language-edition count
 *           (the same measure that breaks ties in the popular baseline, AC-11-24)
 *   random  the rest, drawn from every remaining dish, so the sample still reaches 30 when a group runs short
 */

export const SAMPLE_GROUP_SIZE = 10;
export const SAMPLE_SIZE = 3 * SAMPLE_GROUP_SIZE;
/** How many of the most widely known dishes the 10 widely known ones are drawn from. */
export const KNOWN_POOL_SIZE = 50;

export const SAMPLE_GROUPS = ["home", "known", "random"] as const;
export type SampleGroup = (typeof SAMPLE_GROUPS)[number];

export interface SampleEntry {
  readonly dishId: string;
  readonly group: SampleGroup;
}

export interface SampleInput {
  /** The rater's eligible dishes (from getEligibleDishes). */
  readonly eligible: readonly Pick<Dish, "dishId" | "countryCode" | "region" | "mealRole">[];
  /** Home places, ISO 3166-1 alpha-2. */
  readonly homes: readonly string[];
  /** Favourite dish ids: never sampled. */
  readonly favourites: readonly string[];
  /** Wikidata language-edition count per dish id; a dish without one is not "widely known". */
  readonly knownness: ReadonlyMap<string, number>;
  readonly seed: number;
}

/** mulberry32: a small, fast PRNG; the same seed always gives the same sequence. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates with `rand`; returns a new array. */
function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A new random seed for a rater's sample (31 bits, so it fits any integer column). */
export function newSampleSeed(): number {
  return randomInt(1, 2 ** 31);
}

/** The sample for one rater (pure: the same input gives the same sample). */
export function sampleStudyDishes(input: SampleInput): SampleEntry[] {
  const rand = seededRandom(input.seed);
  const favourites = new Set(input.favourites);
  const homes = new Set(input.homes);
  const seen = new Set<string>();
  const pool = input.eligible.filter((d) => {
    if (d.mealRole !== "main" || favourites.has(d.dishId) || seen.has(d.dishId)) return false;
    seen.add(d.dishId);
    return true;
  });
  const taken = new Set<string>();
  const take = (entries: readonly (typeof pool)[number][], n: number, group: SampleGroup): SampleEntry[] => {
    const out: SampleEntry[] = [];
    for (const d of entries) {
      if (out.length >= n) break;
      if (taken.has(d.dishId)) continue;
      taken.add(d.dishId);
      out.push({ dishId: d.dishId, group });
    }
    return out;
  };

  // Home: the home places first, then their wider region.
  const atHome = (d: (typeof pool)[number]) => d.countryCode !== null && homes.has(d.countryCode);
  const homeRegions = new Set(input.eligible.filter(atHome).map((d) => d.region));
  const home = take(
    [...shuffle(pool.filter(atHome), rand), ...shuffle(pool.filter((d) => !atHome(d) && homeRegions.has(d.region)), rand)],
    homes.size > 0 ? SAMPLE_GROUP_SIZE : 0,
    "home",
  );

  // Widely known: drawn from the most widely known of what is left.
  const knownPool = pool
    .filter((d) => !taken.has(d.dishId) && (input.knownness.get(d.dishId) ?? 0) > 0)
    .sort((a, b) => input.knownness.get(b.dishId)! - input.knownness.get(a.dishId)! || a.dishId.localeCompare(b.dishId))
    .slice(0, KNOWN_POOL_SIZE);
  const known = take(shuffle(knownPool, rand), SAMPLE_GROUP_SIZE, "known");

  // Random: everything else, filling any shortfall so the sample reaches SAMPLE_SIZE where the catalog allows.
  const random = take(shuffle(pool, rand), SAMPLE_SIZE - home.length - known.length, "random");

  return shuffle([...home, ...known, ...random], rand);
}

/** What the sample needs from the rater's onboarding answers. */
export interface SampleAnswers {
  readonly homes: readonly string[];
  readonly favourites: readonly string[];
}

/**
 * Draws a rater's sample from their eligible dishes: getEligibleDishes(studyId, "study") with `deps` that read the
 * rater's study rules (./eligibility-deps.ts). Returns the sample and the seed to store with it.
 */
export async function drawStudySample(
  studyId: string,
  answers: SampleAnswers,
  deps: EligibilityDeps,
  knownness: ReadonlyMap<string, number>,
  seed: number = newSampleSeed(),
): Promise<{ sample: SampleEntry[]; seed: number; engineVersion: string }> {
  const eligible = await getEligibleDishes(studyId, "study", deps);
  const sample = sampleStudyDishes({
    eligible: eligible.dishes.map((d) => d.dish),
    homes: answers.homes,
    favourites: answers.favourites,
    knownness,
    seed,
  });
  return { sample, seed, engineVersion: eligible.engineVersion };
}
