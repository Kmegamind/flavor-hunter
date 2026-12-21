import "server-only";

import {
  BAND_BY_KEY,
  BAND_RANK_DIMENSIONS,
  BAND_RANK_METHOD,
  deriveScore,
  nextDimension,
  type BandKey,
} from "../../features/study/annotation/band-rank";
import type { AnnotationSetEntry } from "../../features/study/annotation/annotation-set";
import { annotationOrder } from "../../features/study/annotation/order";
import {
  NOTE_MAX_LENGTH,
  RUBRIC_VERSION,
  SERVING_TEMPERATURE_KEY,
  SERVING_TEMPERATURES,
  SURE_LEVELS,
  type SureLevel,
} from "../../features/study/annotation/rubric";
import { STUDY_SET } from "../../features/study/annotation/study-set";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { PlaceIndex } from "../places/places";
import { placeHitOf, type PlaceHit } from "../search/places";
import type { StudyProfileStore } from "./profile";

/**
 * Band-and-rank annotation (owner decision 2026-12-20, feature 11, AC-11-34). The rater first marks which study
 * dishes they have NOT eaten (once), then answers one dimension per screen, in BAND_RANK_DIMENSIONS order, over the
 * dishes they have eaten: bands, then the order inside the bands (features/study/annotation/band-rank.ts). Each
 * dimension is saved whole: the raw answers, "how sure" (1-3) and an optional note (once per dimension), the derived score (deriveScore, computed here again, never trusted from
 * the browser), the method and the rubric version. The session resumes at the first unfinished dimension.
 *
 * Safety (07): the dishes shown are the study set intersected with getEligibleDishes(studyId, "study"), the one
 * entry point every surface uses, with the rater's own study rules; a rater who has not answered the questions has
 * no rules yet and goes back to them. Order: the rater's seeded shuffle (features/study/annotation/order.ts).
 * Catalog (LLM) values never leave the server: the screen state carries only the fields of BandRankDishView.
 */

/** One study_band_rank_answers row. serving_temperature has a category and no band or score. */
export interface StoredBandAnswer {
  readonly dishId: string;
  readonly band: BandKey | null;
  readonly position: number | null;
  readonly bandSize: number | null;
  readonly category: number | null;
  readonly score: number | null;
}

export interface BandRankStore {
  /** The rater's eaten / not eaten answers (study_band_rank_dishes); empty before the first screen is answered. */
  listDishes(studyId: string): Promise<{ dishId: string; eaten: boolean }[]>;
  saveDishes(studyId: string, rows: readonly { dishId: string; eaten: boolean }[], method: string): Promise<void>;
  /** The dimensions the rater has finished (study_band_rank_dimensions). */
  listDoneDimensions(studyId: string): Promise<string[]>;
  /** Replaces the rater's answers for one dimension, then marks it finished with how sure and the note. */
  saveDimension(studyId: string, saved: SavedDimension): Promise<void>;
}

/** One finished dimension: its answers, and how sure and the note, asked once per dimension. */
export interface SavedDimension {
  readonly dimension: string;
  readonly answers: readonly StoredBandAnswer[];
  /** Null only when no dish was judged (every dish "can't judge"). */
  readonly sure: SureLevel | null;
  readonly note: string | null;
  readonly method: string;
  readonly rubricVersion: string;
}

export interface BandRankDeps {
  readonly profiles: StudyProfileStore;
  readonly store: BandRankStore;
  /** studyEligibilityDeps(studyId, ...) from ./eligibility-deps.ts. */
  readonly eligibility: EligibilityDeps;
  places(): Promise<PlaceIndex>;
  /** The study dishes; STUDY_SET by default. */
  readonly set?: readonly AnnotationSetEntry[];
}

/** Everything the screens show about a dish. Never add a catalog value here. */
export interface BandRankDishView {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly place: PlaceHit | null;
  readonly description: string;
}

export type BandRankState =
  | { readonly status: "onboarding" }
  | { readonly status: "eaten"; readonly dishes: readonly BandRankDishView[] }
  | {
      readonly status: "dimension";
      /** 1-based position of the dimension in BAND_RANK_DIMENSIONS. */
      readonly index: number;
      readonly total: number;
      readonly dimension: string;
      readonly dishes: readonly BandRankDishView[];
    }
  | { readonly status: "done"; readonly eaten: number };

/** A dimension's answers from the browser; the score is derived on the server. */
export interface DimensionInput {
  readonly dimension: string;
  readonly answers: readonly Omit<StoredBandAnswer, "score">[];
  readonly sure: SureLevel | null;
  readonly note: string | null;
}

function bad(message: string): never {
  throw new Error(`invalid annotation: ${message}`);
}

const isInt = (x: unknown, lo: number, hi: number): x is number =>
  typeof x === "number" && Number.isInteger(x) && x >= lo && x <= hi;
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const nullish = (x: unknown) => x === undefined || x === null;

/** Checks one dimension's answers from the browser and returns them in their exact shape. Throws on anything else. */
export function parseDimensionInput(raw: unknown): DimensionInput {
  if (!isObject(raw)) bad("not an object");
  const dimension = raw.dimension;
  if (typeof dimension !== "string" || !BAND_RANK_DIMENSIONS.includes(dimension)) bad("unknown dimension");
  if (!Array.isArray(raw.answers)) bad("answers must be a list");
  const seen = new Set<string>();
  const answers: Omit<StoredBandAnswer, "score">[] = [];
  for (const a of raw.answers as unknown[]) {
    if (!isObject(a) || typeof a.dishId !== "string" || a.dishId.length < 1 || a.dishId.length > 100) bad("no dish id");
    if (seen.has(a.dishId)) bad("a dish is answered twice");
    seen.add(a.dishId);
    if (dimension === SERVING_TEMPERATURE_KEY) {
      if (!nullish(a.band) || !nullish(a.position) || !nullish(a.bandSize)) bad("serving temperature has no bands");
      if (!isInt(a.category, 0, SERVING_TEMPERATURES.length - 1)) bad("unknown serving temperature");
      answers.push({ dishId: a.dishId, band: null, position: null, bandSize: null, category: a.category });
      continue;
    }
    if (!nullish(a.category)) bad("only serving temperature has categories");
    const band = BAND_BY_KEY.get(a.band as BandKey);
    if (!band) bad("unknown band");
    const position = nullish(a.position) ? null : a.position;
    const bandSize = nullish(a.bandSize) ? null : a.bandSize;
    if (band.ordered ? !isInt(position, 0, 99) || !isInt(bandSize, 1, 100) : position !== null || bandSize !== null) {
      bad(`${band.key} needs ${band.ordered ? "a position and band size" : "no position"}`);
    }
    answers.push({
      dishId: a.dishId,
      band: band.key,
      position: position as number | null,
      bandSize: bandSize as number | null,
      category: null,
    });
  }
  // How sure, once per dimension: required as soon as one dish is judged. An empty note is no note.
  const sure = raw.sure ?? null;
  if (sure !== null && !SURE_LEVELS.some((s) => s.value === sure)) bad("how sure must be 1, 2 or 3");
  if (sure === null && answers.length > 0) bad("how sure is missing");
  const note = raw.note ?? null;
  if (note !== null && typeof note !== "string") bad("the note must be text");
  if (typeof note === "string" && note.length > NOTE_MAX_LENGTH) bad("the note is too long");
  const trimmed = typeof note === "string" ? note.trim() : "";
  // Inside each ordered band (strict order, no ties): band size = the dishes in it, positions exactly 0 .. n - 1.
  for (const band of BAND_BY_KEY.values()) {
    if (!band.ordered) continue;
    const inBand = answers.filter((a) => a.band === band.key);
    const positions = inBand.map((a) => a.position).sort((x, y) => x! - y!);
    if (inBand.some((a) => a.bandSize !== inBand.length) || positions.some((p, i) => p !== i)) {
      bad(`the order in ${band.key} is not 1 to ${inBand.length}`);
    }
  }
  return { dimension, answers, sure: sure as SureLevel | null, note: trimmed.length > 0 ? trimmed : null };
}

/** The study dishes this rater may see, in their order; null before the questions are answered. */
async function visibleDishes(deps: BandRankDeps, studyId: string) {
  const profile = await deps.profiles.read(studyId);
  if (!profile?.onboardingDoneAt) return null;
  const eligible = await getEligibleDishes(studyId, "study", deps.eligibility);
  const set = deps.set ?? STUDY_SET;
  const description = new Map(set.map((e) => [e.dishId, e.description]));
  const ids = annotationOrder(
    studyId,
    set.filter((e) => eligible.dishById.has(e.dishId)).map((e) => e.dishId),
  );
  return ids.map((id) => ({ dish: eligible.dishById.get(id)!.dish, description: description.get(id)! }));
}

type Visible = NonNullable<Awaited<ReturnType<typeof visibleDishes>>>;

async function views(deps: BandRankDeps, visible: Visible): Promise<BandRankDishView[]> {
  const places = await deps.places();
  return visible.map(({ dish, description }) => {
    const place = dish.countryCode ? places.byCode.get(dish.countryCode) : undefined;
    return {
      dishId: dish.dishId,
      name: dish.canonicalName,
      variantLabel: dish.variantLabel,
      place: place ? placeHitOf(place) : null,
      description,
    };
  });
}

/** The shown dishes the rater has eaten, in their order; null before the eaten screen is answered. */
async function eatenDishes(deps: BandRankDeps, studyId: string, visible: Visible): Promise<Visible | null> {
  const rows = await deps.store.listDishes(studyId);
  if (rows.length === 0) return null;
  const eaten = new Set(rows.filter((r) => r.eaten).map((r) => r.dishId));
  return visible.filter((v) => eaten.has(v.dish.dishId));
}

/** Where the rater is: the questions, the eaten screen, the first unfinished dimension, or done. */
export async function loadBandRankState(deps: BandRankDeps, studyId: string): Promise<BandRankState> {
  const visible = await visibleDishes(deps, studyId);
  if (!visible) return { status: "onboarding" };
  const eaten = await eatenDishes(deps, studyId, visible);
  if (!eaten) return { status: "eaten", dishes: await views(deps, visible) };
  if (eaten.length === 0) return { status: "done", eaten: 0 };
  const next = nextDimension(await deps.store.listDoneDimensions(studyId));
  if (!next) return { status: "done", eaten: eaten.length };
  return {
    status: "dimension",
    index: BAND_RANK_DIMENSIONS.indexOf(next) + 1,
    total: BAND_RANK_DIMENSIONS.length,
    dimension: next,
    dishes: await views(deps, eaten),
  };
}

/** The eaten screen: every shown dish is saved as eaten unless listed in `notEaten`. Answered once. */
export async function saveBandRankEaten(deps: BandRankDeps, studyId: string, raw: unknown): Promise<BandRankState> {
  if (!isObject(raw) || !Array.isArray(raw.notEaten) || raw.notEaten.some((id) => typeof id !== "string")) {
    bad("notEaten must be a list of dish ids");
  }
  const notEaten = new Set(raw.notEaten as string[]);
  const visible = await visibleDishes(deps, studyId);
  if (!visible) bad("the questions are not answered");
  const shown = new Set(visible.map((v) => v.dish.dishId));
  if ([...notEaten].some((id) => !shown.has(id))) bad("a dish is not shown to this rater");
  if ((await deps.store.listDishes(studyId)).length === 0) {
    await deps.store.saveDishes(
      studyId,
      visible.map((v) => ({ dishId: v.dish.dishId, eaten: !notEaten.has(v.dish.dishId) })),
      BAND_RANK_METHOD,
    );
  }
  return loadBandRankState(deps, studyId);
}

/** "Save and continue" on one dimension: its answers replace any earlier ones, then the next state. */
export async function saveBandRankDimension(deps: BandRankDeps, studyId: string, raw: unknown): Promise<BandRankState> {
  const input = parseDimensionInput(raw);
  const visible = await visibleDishes(deps, studyId);
  if (!visible) bad("the questions are not answered");
  const eaten = await eatenDishes(deps, studyId, visible);
  if (!eaten) bad("the eaten screen is not answered");
  const allowed = new Set(eaten.map((v) => v.dish.dishId));
  if (input.answers.some((a) => !allowed.has(a.dishId))) bad("a dish is not eaten or not shown to this rater");
  const answers: StoredBandAnswer[] = input.answers.map((a) => ({
    ...a,
    score: a.band === null ? null : deriveScore(a.band, a.position, a.bandSize),
  }));
  await deps.store.saveDimension(studyId, {
    dimension: input.dimension,
    answers,
    sure: input.sure,
    note: input.note,
    method: BAND_RANK_METHOD,
    rubricVersion: RUBRIC_VERSION,
  });
  return loadBandRankState(deps, studyId);
}
