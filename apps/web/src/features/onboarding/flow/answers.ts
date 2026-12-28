import {
  type DietaryRule,
  type HeatLevel,
  type NumbingSetting,
} from "../../../engine/types";

/**
 * The onboarding answers (feature 01) as the flow holds them in the browser, and what each step sends to the server.
 * Each step saves on its own (AC-01-03), so a step's input carries that step's answers only. Shared by the flow
 * (client) and src/server/onboarding/ (which checks the input again: it comes from the browser).
 */

/** The input steps (1-4); each saves its answers. */
export const STEP_COUNT = 4;
export type StepNumber = 1 | 2 | 3 | 4;
/**
 * The steps onboarding shows on its progress bar: the four input steps and step 5, the card stack (AC-01-01 revised
 * 2026-12-23, AC-01-24; DESIGN 6.2). The rating study has no step 5 and shows STEP_COUNT (AC-11-30).
 */
export const SHOWN_STEP_COUNT = STEP_COUNT + 1;

/** A favourite is a catalog dish or one of the user's own looked-up dishes (08). */
export type FavouriteAnswer = { readonly dishId: string } | { readonly customDishId: string };

export interface OnboardingAnswers {
  /** Step 1: first name, "" when none (AC-01-08). */
  readonly displayName: string;
  /** Step 1: home places, ISO 3166-1 alpha-2, in the user's order (AC-01-07). */
  readonly homes: readonly string[];
  /** Step 2: up to three favourites (AC-01-15). */
  readonly favourites: readonly FavouriteAnswer[];
  /** Step 3: exactly the selected rules (AC-01-18). */
  readonly rules: readonly DietaryRule[];
  /** Step 3: typed ingredients to skip (AC-01-17). */
  readonly skipTerms: readonly string[];
  /** Step 4 (AC-01-20). */
  readonly heat: HeatLevel;
  readonly numbing: NumbingSetting;
}

/** A new user's answers: nothing chosen, heat Medium and numbing A little preselected (AC-01-20). */
export const DEFAULT_ANSWERS: OnboardingAnswers = {
  displayName: "",
  homes: [],
  favourites: [],
  rules: [],
  skipTerms: [],
  heat: "medium",
  numbing: "a_little",
};

export type StepInput =
  | { readonly step: 1; readonly displayName: string | null; readonly homes: readonly string[] }
  | { readonly step: 2; readonly favourites: readonly FavouriteAnswer[] }
  | { readonly step: 3; readonly rules: readonly DietaryRule[]; readonly skipTerms: readonly string[] }
  | { readonly step: 4; readonly heat: HeatLevel; readonly numbing: NumbingSetting };

/** The first name as stored: trimmed, and no name at all when empty (AC-01-08). */
export function normalizeDisplayName(name: string): string | null {
  const trimmed = name.trim();
  return trimmed === "" ? null : trimmed;
}

/** What step `step` saves: its own answers and nothing else. */
export function stepInput(step: StepNumber, answers: OnboardingAnswers): StepInput {
  switch (step) {
    case 1:
      return { step, displayName: normalizeDisplayName(answers.displayName), homes: [...answers.homes] };
    case 2:
      return { step, favourites: [...answers.favourites] };
    case 3:
      return { step, rules: [...answers.rules], skipTerms: [...answers.skipTerms] };
    case 4:
      return { step, heat: answers.heat, numbing: answers.numbing };
  }
}

/** `skipped` of onboarding_step_completed: only step 1 can be skipped ("Skip for now" without a home, AC-01-09). */
export function wasSkipped(input: StepInput): boolean {
  return input.step === 1 && input.homes.length === 0;
}

/** A stored step read back as 1-4 (anything else is step 1, or step 4 when past the end). */
export function clampStep(step: number): StepNumber {
  if (!Number.isFinite(step) || step < 1) return 1;
  return Math.min(Math.floor(step), STEP_COUNT) as StepNumber;
}
