import "server-only";

import { ANNOTATION_SET, type AnnotationSetEntry } from "../../features/study/annotation/annotation-set";
import { annotationOrder } from "../../features/study/annotation/order";
import {
  ANNOTATION_DIMENSIONS,
  NOTE_MAX_LENGTH,
  RUBRIC_VERSION,
  SERVING_TEMPERATURE_KEY,
  SERVING_TEMPERATURES,
  SURE_LEVELS,
  type SureLevel,
} from "../../features/study/annotation/rubric";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { PlaceIndex } from "../places/places";
import { placeHitOf, type PlaceHit } from "../search/places";
import type { StudyProfileStore } from "./profile";

/**
 * Annotation mode of the study (issue #95, feature 11, AC-11-34): the 40-dish human annotation study. The rater sees
 * one dish at a time, with the shared English name, the variant, the place and a neutral one-line description, then
 * rates every flavour and texture dimension 0-10 (a dimension left unset is "can't judge" and saves no row), picks a
 * serving temperature from 5 categories, says how sure they are (1-3) and may leave a note. "I haven't eaten this"
 * saves the dish with no values (the study wants raters who have eaten the dish, AC-11-21).
 *
 * Safety (07): the dishes shown are the annotation set intersected with getEligibleDishes(studyId, "study"), the one
 * entry point every surface uses, with the rater's own study rules; a rater who has not answered the questions has
 * no rules yet and goes back to them. Order: the rater's own seeded shuffle (features/study/annotation/order.ts).
 * Catalog (LLM) values never leave the server: the screen state carries only the fields of AnnotationDishView.
 */

export interface AnnotationDishRow {
  readonly dishId: string;
  /** False for "I haven't eaten this": no values, no how sure, no note. */
  readonly eaten: boolean;
  readonly sure: SureLevel | null;
  readonly note: string | null;
}

/** One study_annotations row: a 0-10 value, or the serving temperature category index (0-4). */
export interface AnnotationValue {
  readonly dimension: string;
  readonly value: number;
}

export interface StudyAnnotationStore {
  /** The dishes this rater has saved (study_annotation_dishes). */
  listDishes(studyId: string): Promise<AnnotationDishRow[]>;
  /** Replaces the rater's answer for one dish: its values first, then the dish row that marks it saved. */
  saveDish(studyId: string, row: AnnotationDishRow, values: readonly AnnotationValue[], rubricVersion: string): Promise<void>;
}

export interface AnnotationDeps {
  readonly profiles: StudyProfileStore;
  readonly annotations: StudyAnnotationStore;
  /** studyEligibilityDeps(studyId, ...) from ./eligibility-deps.ts. */
  readonly eligibility: EligibilityDeps;
  places(): Promise<PlaceIndex>;
  /** The annotation dishes; ANNOTATION_SET by default. */
  readonly set?: readonly AnnotationSetEntry[];
}

/** Everything the annotation screen shows about a dish. Never add a catalog value here. */
export interface AnnotationDishView {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly place: PlaceHit | null;
  readonly description: string;
}

export type AnnotationState =
  | { readonly status: "onboarding" }
  | { readonly status: "annotating"; readonly position: number; readonly total: number; readonly dish: AnnotationDishView }
  | { readonly status: "done"; readonly total: number };

export type AnnotationInput =
  | { readonly dishId: string; readonly eaten: false }
  | {
      readonly dishId: string;
      readonly eaten: true;
      /** Dimension key -> integer 0-10; a missing dimension is "can't judge". */
      readonly values: Readonly<Record<string, number>>;
      /** SERVING_TEMPERATURES index, or null when not judged. */
      readonly servingTemperature: number | null;
      readonly sure: SureLevel;
      readonly note: string | null;
    };

function bad(message: string): never {
  throw new Error(`invalid annotation: ${message}`);
}

const DIMENSION_KEYS: ReadonlySet<string> = new Set(ANNOTATION_DIMENSIONS.map((d) => d.key));
const isInt = (x: unknown, lo: number, hi: number): x is number =>
  typeof x === "number" && Number.isInteger(x) && x >= lo && x <= hi;

/** Checks an annotation from the browser and returns it in its exact shape. Throws on anything else. */
export function parseAnnotationInput(raw: unknown): AnnotationInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) bad("not an object");
  const r = raw as Record<string, unknown>;
  if (typeof r.dishId !== "string" || r.dishId.length < 1 || r.dishId.length > 100) bad("no dish id");
  if (r.eaten === false) {
    for (const key of ["values", "servingTemperature", "sure", "note"]) {
      if (r[key] !== undefined && r[key] !== null) bad("a dish not eaten has no answers");
    }
    return { dishId: r.dishId, eaten: false };
  }
  if (r.eaten !== true) bad("eaten must be true or false");

  if (typeof r.values !== "object" || r.values === null || Array.isArray(r.values)) bad("values must be an object");
  const values: Record<string, number> = {};
  for (const [key, value] of Object.entries(r.values as Record<string, unknown>)) {
    if (!DIMENSION_KEYS.has(key)) bad(`unknown dimension ${key}`);
    if (!isInt(value, 0, 10)) bad(`${key} must be a whole number from 0 to 10`);
    values[key] = value;
  }
  const temp = r.servingTemperature ?? null;
  if (temp !== null && !isInt(temp, 0, SERVING_TEMPERATURES.length - 1)) bad("unknown serving temperature");
  if (!SURE_LEVELS.some((s) => s.value === r.sure)) bad("how sure must be 1, 2 or 3");
  const note = r.note ?? null;
  if (note !== null && typeof note !== "string") bad("the note must be text");
  if (typeof note === "string" && note.length > NOTE_MAX_LENGTH) bad("the note is too long");
  const trimmed = typeof note === "string" ? note.trim() : "";
  return {
    dishId: r.dishId,
    eaten: true,
    values,
    servingTemperature: temp as number | null,
    sure: r.sure as SureLevel,
    note: trimmed.length > 0 ? trimmed : null,
  };
}

/** The annotation dishes this rater may see, in their order; null before the questions are answered. */
async function visibleDishes(deps: AnnotationDeps, studyId: string) {
  const profile = await deps.profiles.read(studyId);
  if (!profile?.onboardingDoneAt) return null;
  const eligible = await getEligibleDishes(studyId, "study", deps.eligibility);
  const set = deps.set ?? ANNOTATION_SET;
  const description = new Map(set.map((e) => [e.dishId, e.description]));
  const ids = annotationOrder(
    studyId,
    set.filter((e) => eligible.dishById.has(e.dishId)).map((e) => e.dishId),
  );
  return ids.map((id) => ({ dish: eligible.dishById.get(id)!.dish, description: description.get(id)! }));
}

/** Where the rater is: the questions first, the next dish to annotate, or done. */
export async function loadAnnotationState(deps: AnnotationDeps, studyId: string): Promise<AnnotationState> {
  const visible = await visibleDishes(deps, studyId);
  if (!visible) return { status: "onboarding" };
  const saved = new Set((await deps.annotations.listDishes(studyId)).map((r) => r.dishId));
  const done = visible.filter((v) => saved.has(v.dish.dishId)).length;
  const next = visible.find((v) => !saved.has(v.dish.dishId));
  if (!next) return { status: "done", total: visible.length };

  const places = await deps.places();
  const place = next.dish.countryCode ? places.byCode.get(next.dish.countryCode) : undefined;
  return {
    status: "annotating",
    position: done + 1,
    total: visible.length,
    dish: {
      dishId: next.dish.dishId,
      name: next.dish.canonicalName,
      variantLabel: next.dish.variantLabel,
      place: place ? placeHitOf(place) : null,
      description: next.description,
    },
  };
}

/** "Save and continue" or "I haven't eaten this" on one dish: saved, then the next state. */
export async function saveAnnotation(deps: AnnotationDeps, studyId: string, raw: unknown): Promise<AnnotationState> {
  const input = parseAnnotationInput(raw);
  const visible = await visibleDishes(deps, studyId);
  if (!visible?.some((v) => v.dish.dishId === input.dishId)) bad("the dish is not shown to this rater");

  if (input.eaten) {
    const values: AnnotationValue[] = ANNOTATION_DIMENSIONS.filter((d) => input.values[d.key] !== undefined).map(
      (d) => ({ dimension: d.key, value: input.values[d.key] }),
    );
    if (input.servingTemperature !== null) {
      values.push({ dimension: SERVING_TEMPERATURE_KEY, value: input.servingTemperature });
    }
    await deps.annotations.saveDish(
      studyId,
      { dishId: input.dishId, eaten: true, sure: input.sure, note: input.note },
      values,
      RUBRIC_VERSION,
    );
  } else {
    await deps.annotations.saveDish(studyId, { dishId: input.dishId, eaten: false, sure: null, note: null }, [], RUBRIC_VERSION);
  }
  return loadAnnotationState(deps, studyId);
}
