import "server-only";

import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "../eligibility/service";
import { logEvent, type EventStore, type LogEventDeps } from "../events/log-event";
import type { PlaceIndex } from "../places/places";
import { placeHitOf, type PlaceHit } from "../search/places";
import type { StudyProfile, StudyProfileStore } from "./profile";
import { newSampleSeed, sampleStudyDishes, type SampleEntry } from "./sample";

/**
 * The rating step of the study (issue #78, feature 11, AC-11-31 and AC-11-32). The rater sees their sample one dish
 * at a time and answers "Loved it / It was fine / Not for me" if they have eaten it, or "Haven't had it" and then
 * "Would you try it? Yes / Maybe / No". Every tap is saved at once (study_ratings), progress is "{n} of {total}" and
 * the next visit resumes at the first dish without a complete answer, including a pending "Would you try it?".
 *
 * Safety (07): the sample is drawn from getEligibleDishes, and every state is checked against it again, so a sampled
 * dish whose labels changed since (a catalog relabel) is never shown; it simply drops out of the count.
 * Events: `study_rating` for each complete answer, `study_completed` once after the last dish (feature 11).
 */

export const STUDY_RATINGS = ["loved", "fine", "not_for_me"] as const;
export type StudyRating = (typeof STUDY_RATINGS)[number];
export const WOULD_TRY = ["yes", "maybe", "no"] as const;
export type WouldTry = (typeof WOULD_TRY)[number];

/** One row of study_ratings: eaten with a rating, or not eaten with a would-try answer (null until answered). */
export interface StudyRatingRow {
  readonly dishId: string;
  readonly eaten: boolean;
  readonly rating: StudyRating | null;
  readonly wouldTry: WouldTry | null;
}

export interface StudyRatingStore {
  list(studyId: string): Promise<StudyRatingRow[]>;
  /** Insert or replace the rater's answer for one dish. */
  upsert(studyId: string, row: StudyRatingRow): Promise<void>;
}

export interface RatingDeps {
  readonly profiles: StudyProfileStore;
  readonly ratings: StudyRatingStore;
  /** studyEligibilityDeps(studyId, ...) from ./eligibility-deps.ts. */
  readonly eligibility: EligibilityDeps;
  /** Wikidata language-edition count per dish id ("widely known"). */
  knownness(): Promise<ReadonlyMap<string, number>>;
  places(): Promise<PlaceIndex>;
  /** The rater's study events. */
  readonly events: EventStore;
  readonly now?: () => Date;
  /** The seed for a new sample; a random one by default. */
  readonly seed?: () => number;
  readonly eventDeps?: LogEventDeps;
}

/** What the rating screen shows for a dish: the shared English name, the variant and the place. */
export interface StudyDishView {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly place: PlaceHit | null;
}

export type RatingState =
  /** The onboarding questions come first. */
  | { readonly status: "onboarding" }
  | {
      readonly status: "rating";
      /** n in "{n} of {total}": the dish being shown. */
      readonly position: number;
      readonly total: number;
      readonly dish: StudyDishView;
      /** True after "Haven't had it": the screen asks "Would you try it?". */
      readonly haveNotHad: boolean;
    }
  | { readonly status: "done"; readonly total: number };

export type RatingInput =
  | { readonly dishId: string; readonly eaten: true; readonly rating: StudyRating }
  | { readonly dishId: string; readonly eaten: false; readonly wouldTry: WouldTry | null };

const complete = (r: StudyRatingRow | undefined) => !!r && (r.eaten ? r.rating !== null : r.wouldTry !== null);

function bad(message: string): never {
  throw new Error(`invalid study rating: ${message}`);
}

/** Checks a rating from the browser and returns it in its exact shape. Throws on anything else. */
export function parseRatingInput(raw: unknown): RatingInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) bad("not an object");
  const r = raw as Record<string, unknown>;
  if (typeof r.dishId !== "string" || r.dishId.length < 1 || r.dishId.length > 100) bad("no dish id");
  if (r.eaten === true) {
    if (!(STUDY_RATINGS as readonly unknown[]).includes(r.rating)) bad("unknown rating");
    if (r.wouldTry !== undefined && r.wouldTry !== null) bad("an eaten dish has no would-try answer");
    return { dishId: r.dishId, eaten: true, rating: r.rating as StudyRating };
  }
  if (r.eaten === false) {
    if (r.rating !== undefined && r.rating !== null) bad("a dish not eaten has no rating");
    if (r.wouldTry !== null && !(WOULD_TRY as readonly unknown[]).includes(r.wouldTry)) bad("unknown would-try answer");
    return { dishId: r.dishId, eaten: false, wouldTry: r.wouldTry as WouldTry | null };
  }
  return bad("eaten must be true or false");
}

/** The rater's sample, drawn (and stored with its seed) on the first visit to the rating step. */
async function ensureSample(
  deps: RatingDeps,
  studyId: string,
  profile: StudyProfile,
  eligible: EligibleDishes,
): Promise<readonly SampleEntry[]> {
  if (profile.sample) return profile.sample;
  const seed = deps.seed?.() ?? newSampleSeed();
  const sample = sampleStudyDishes({
    eligible: eligible.dishes.map((d) => d.dish),
    homes: profile.homes,
    favourites: profile.favourites,
    knownness: await deps.knownness(),
    seed,
  });
  await deps.profiles.save(studyId, { sample, sampleSeed: seed });
  return sample;
}

/** Where the rater is: the onboarding questions, the next dish to rate, or done. */
export async function loadRatingState(deps: RatingDeps, studyId: string): Promise<RatingState> {
  const profile = await deps.profiles.read(studyId);
  if (!profile?.onboardingDoneAt) return { status: "onboarding" };

  const eligible = await getEligibleDishes(studyId, "study", deps.eligibility);
  const sample = await ensureSample(deps, studyId, profile, eligible);
  // Shown only while still eligible (07): a relabelled dish drops out.
  const visible = sample.filter((e) => eligible.dishById.has(e.dishId));
  const answers = new Map((await deps.ratings.list(studyId)).map((r) => [r.dishId, r]));
  const answered = visible.filter((e) => complete(answers.get(e.dishId))).length;
  const next = visible.find((e) => !complete(answers.get(e.dishId)));

  if (!next) {
    if (visible.length > 0 && (await deps.profiles.markCompleted(studyId))) {
      const now = deps.now?.() ?? new Date();
      await logEvent(
        deps.events,
        {
          userId: studyId,
          eventName: "study_completed",
          props: {
            study_id: studyId,
            n_rated: answered,
            duration_ms: Math.max(0, now.getTime() - new Date(profile.consentAt).getTime()),
          },
        },
        deps.eventDeps,
      );
    }
    return { status: "done", total: visible.length };
  }

  const dish = eligible.dishById.get(next.dishId)!.dish;
  const places = await deps.places();
  const place = dish.countryCode ? places.byCode.get(dish.countryCode) : undefined;
  return {
    status: "rating",
    position: answered + 1,
    total: visible.length,
    dish: {
      dishId: dish.dishId,
      name: dish.canonicalName,
      variantLabel: dish.variantLabel,
      place: place ? placeHitOf(place) : null,
    },
    haveNotHad: answers.get(next.dishId)?.eaten === false,
  };
}

/** One tap on the rating screen: save it (AC-11-32), log study_rating when the answer is complete, and move on. */
export async function saveStudyRating(deps: RatingDeps, studyId: string, raw: unknown): Promise<RatingState> {
  const input = parseRatingInput(raw);
  const profile = await deps.profiles.read(studyId);
  if (!profile?.sample?.some((e) => e.dishId === input.dishId)) bad("the dish is not in the rater's sample");

  const row: StudyRatingRow = input.eaten
    ? { dishId: input.dishId, eaten: true, rating: input.rating, wouldTry: null }
    : { dishId: input.dishId, eaten: false, rating: null, wouldTry: input.wouldTry };
  await deps.ratings.upsert(studyId, row);
  if (complete(row)) {
    await logEvent(
      deps.events,
      {
        userId: studyId,
        eventName: "study_rating",
        props: { study_id: studyId, dish_id: row.dishId, eaten: row.eaten, rating: row.rating, would_try: row.wouldTry },
      },
      deps.eventDeps,
    );
  }
  return loadRatingState(deps, studyId);
}
