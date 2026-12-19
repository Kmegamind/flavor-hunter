import "server-only";

import {
  DEFAULT_ANSWERS,
  clampStep,
  type OnboardingAnswers,
  type StepNumber,
} from "../../features/onboarding/flow/answers";
import type { DietaryRule, HeatLevel, NumbingSetting, UserRules } from "../../engine/types";
import { parseStepInput } from "../onboarding/flow";
import { heatFromRow, normalizeSkipTerm, OnboardingInputError } from "../repos/onboarding";
import type { SampleEntry } from "./sample";

/**
 * The rater's onboarding answers in the rating study (issue #78, feature 11, AC-11-30). Raters answer the same four
 * questions with the same components as onboarding 01 (home, 3 favourites, rules, heat), so the models get exactly
 * the input a real user gives. Each step saves on its own and the study resumes at the same step, as onboarding
 * does; the answers live in `study_profiles` (fh:study), never in the user tables.
 *
 * Differences from 01, both from the consent screen and the study having no account: no first name is stored, and a
 * favourite must be a catalog dish (no AI lookup, which would keep a custom dish for an account).
 */

export interface StudyProfile {
  /** When the rater tapped "I agree" (study_participants.consent_at); study_completed.duration_ms counts from it. */
  readonly consentAt: string;
  readonly onboardingStep: number;
  readonly homes: readonly string[];
  readonly favourites: readonly string[];
  readonly rules: readonly DietaryRule[];
  readonly skipTerms: readonly string[];
  readonly heat: HeatLevel | null;
  readonly numbing: NumbingSetting | null;
  readonly onboardingDoneAt: string | null;
  /** The rating sample in the order shown, and its seed (AC-11-31); null until the rating step first opens. */
  readonly sample: readonly SampleEntry[] | null;
  readonly sampleSeed: number | null;
  readonly completedAt: string | null;
}

export type StudyProfilePatch = Partial<Omit<StudyProfile, "consentAt" | "completedAt">>;

/** `study_profiles`, always for the one study id from the rater's cookie (service role on the server). */
export interface StudyProfileStore {
  /** The rater's profile, or null when they have saved nothing yet. */
  read(studyId: string): Promise<StudyProfile | null>;
  /** Creates the row if needed and sets the given fields. */
  save(studyId: string, patch: StudyProfilePatch): Promise<void>;
  /** Sets completed_at if it was not set; true only for the call that set it (study_completed is logged once). */
  markCompleted(studyId: string): Promise<boolean>;
}

export interface StudyOnboardingState {
  /** True once the four questions are answered: the rating step is next. */
  readonly done: boolean;
  readonly step: StepNumber;
  readonly answers: OnboardingAnswers;
}

export type StudyStepResult =
  | { ok: true; step: StepNumber }
  | { ok: false; errorCode: "invalid_input" | "save_failed" | "already_completed" };

const PLACE_CODE = /^[A-Z]{2}$/;

/** Where the rater resumes, with every saved answer (unanswered steps keep the onboarding defaults). */
export async function loadStudyOnboarding(store: StudyProfileStore, studyId: string): Promise<StudyOnboardingState> {
  const p = await store.read(studyId);
  if (!p) return { done: false, step: 1, answers: DEFAULT_ANSWERS };
  return {
    done: p.onboardingDoneAt !== null,
    step: clampStep(p.onboardingStep),
    answers: {
      ...DEFAULT_ANSWERS,
      homes: [...p.homes],
      favourites: p.favourites.map((dishId) => ({ dishId })),
      rules: [...p.rules],
      skipTerms: [...p.skipTerms],
      heat: p.heat ?? DEFAULT_ANSWERS.heat,
      numbing: p.numbing ?? DEFAULT_ANSWERS.numbing,
    },
  };
}

/** The patch one step's input saves; throws OnboardingInputError for input the study does not accept. */
function patchFor(raw: unknown): StudyProfilePatch {
  const input = parseStepInput(raw);
  switch (input.step) {
    case 1:
      // No first name: the study collects none.
      for (const code of input.homes) if (!PLACE_CODE.test(code)) throw new OnboardingInputError("bad place code");
      return { homes: [...new Set(input.homes)].slice(0, 10) };
    case 2:
      return {
        favourites: input.favourites.map((f) => {
          if (!("dishId" in f)) throw new OnboardingInputError("a study favourite must be a catalog dish");
          return f.dishId;
        }),
      };
    case 3:
      return { rules: [...new Set(input.rules)], skipTerms: [...new Set(input.skipTerms.map(normalizeSkipTerm))] };
    case 4:
      return { heat: input.heat, numbing: input.numbing };
  }
}

/** Continue on one step: save its answers and return the step to show next (the last step stays at 4). */
export async function saveStudyStep(store: StudyProfileStore, studyId: string, raw: unknown): Promise<StudyStepResult> {
  let patch: StudyProfilePatch;
  let step: StepNumber;
  try {
    patch = patchFor(raw);
    step = (raw as { step: StepNumber }).step;
  } catch (err) {
    if (err instanceof OnboardingInputError) return { ok: false, errorCode: "invalid_input" };
    throw err;
  }
  const current = await store.read(studyId);
  if (current?.onboardingDoneAt) return { ok: false, errorCode: "already_completed" };
  const next = clampStep(step + 1);
  await store.save(studyId, { ...patch, onboardingStep: next });
  return { ok: true, step: next };
}

/** Back from step `from`: only moves the resume point. */
export async function backStudyStep(store: StudyProfileStore, studyId: string, from: number): Promise<void> {
  if (from !== 2 && from !== 3 && from !== 4) return;
  const current = await store.read(studyId);
  if (!current || current.onboardingDoneAt) return;
  await store.save(studyId, { onboardingStep: (from - 1) as StepNumber });
}

/** After the heat step: onboarding is done and the rating step opens. False when the heat step was never saved. */
export async function finishStudyOnboarding(store: StudyProfileStore, studyId: string): Promise<boolean> {
  const current = await store.read(studyId);
  if (!current || current.heat === null || current.numbing === null) return false;
  if (!current.onboardingDoneAt) await store.save(studyId, { onboardingDoneAt: new Date().toISOString() });
  return true;
}

/**
 * The rater's rules for the eligibility entry point: dietary rules, skip terms and heat as answered. No heat answer
 * reads as the strictest heat and numbing (fails closed, as getUserRules does). Raters have no Not for me signals.
 */
export function studyRules(profile: StudyProfile): UserRules {
  const strictest = heatFromRow(null);
  return {
    dietary: [...profile.rules],
    heat: profile.heat ?? strictest.heat,
    numbing: profile.numbing ?? strictest.numbing,
    skipTerms: [...profile.skipTerms],
    notForMe: [],
  };
}
