import "server-only";

import {
  DEFAULT_ANSWERS,
  STEP_COUNT,
  clampStep,
  normalizeDisplayName,
  wasSkipped,
  type FavouriteAnswer,
  type OnboardingAnswers,
  type StepInput,
  type StepNumber,
} from "../../features/onboarding/flow/answers";
import {
  DIETARY_RULES,
  HEAT_LEVELS,
  NUMBING_SETTINGS,
  type DietaryRule,
  type HeatLevel,
  type NumbingSetting,
} from "../../engine/types";
import { type EventStore, logEvent } from "../events/log-event";
import { type HeatSetting, OnboardingInputError, type StoredHeat } from "../repos/onboarding";

/**
 * The onboarding flow on the server (issue #54, feature 01): where the user resumes (AC-01-03), saving one step at a
 * time, Back (AC-01-02), the completion guard (AC-01-04) and the flow's events. `profiles.onboarding_step` is the
 * step the user is on; `profiles.onboarding_completed_at` set means onboarding never shows again (until Start over).
 * The stores are passed in, so this logic is tested without a database (flow.test.ts); the Supabase versions are in
 * supabase-store.ts.
 */

export interface OnboardingProfile {
  readonly displayName: string | null;
  readonly step: number;
  readonly completedAt: string | null;
}

/** The onboarding tables, as the signed-in user sees them (row level security limits every call to their rows). */
export interface OnboardingStore {
  readProfile(userId: string): Promise<OnboardingProfile | null>;
  setStep(userId: string, step: StepNumber): Promise<void>;
  setDisplayName(userId: string, name: string | null): Promise<void>;
  complete(userId: string): Promise<void>;
  getHomes(userId: string): Promise<string[]>;
  saveHomes(userId: string, homes: readonly string[]): Promise<void>;
  getFavourites(userId: string): Promise<FavouriteAnswer[]>;
  saveFavourites(userId: string, favourites: readonly FavouriteAnswer[]): Promise<void>;
  getRules(userId: string): Promise<DietaryRule[]>;
  saveRules(userId: string, rules: readonly DietaryRule[]): Promise<void>;
  getSkipTerms(userId: string): Promise<string[]>;
  saveSkipTerms(userId: string, terms: readonly string[]): Promise<string[]>;
  getHeat(userId: string): Promise<StoredHeat | null>;
  saveHeat(userId: string, setting: HeatSetting): Promise<void>;
}

/** The event store, plus the newest of the user's events with one of `names` (null when there is none). */
export interface OnboardingEventStore extends EventStore {
  latestNamed(userId: string, names: readonly string[]): Promise<string | null>;
}

// ---------------------------------------------------------------------------------------------------------------
// Input from the browser

/** Longest first name; matches the `profiles.display_name` check. */
export const MAX_DISPLAY_NAME = 80;

function bad(message: string): never {
  throw new OnboardingInputError(message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) bad(`${what} must be a list of text`);
  return [...value];
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    bad(`unknown ${what}: ${JSON.stringify(value)}`);
  }
  return value as T;
}

function favourite(value: unknown): FavouriteAnswer {
  if (isObject(value) && typeof value.dishId === "string") return { dishId: value.dishId };
  if (isObject(value) && typeof value.customDishId === "string") return { customDishId: value.customDishId };
  return bad("a favourite needs a dishId or a customDishId");
}

/**
 * Checks a step's input from the browser and returns it in its exact shape. Values are checked further by the
 * repository (place codes, dish ids, skip terms). Throws OnboardingInputError.
 */
export function parseStepInput(raw: unknown): StepInput {
  if (!isObject(raw)) bad("step input must be an object");
  switch (raw.step) {
    case 1: {
      if (raw.displayName !== null && typeof raw.displayName !== "string") bad("the first name must be text");
      const displayName = raw.displayName === null ? null : normalizeDisplayName(raw.displayName as string);
      if (displayName !== null && displayName.length > MAX_DISPLAY_NAME) bad("the first name is too long");
      return { step: 1, displayName, homes: stringList(raw.homes, "homes") };
    }
    case 2: {
      if (!Array.isArray(raw.favourites)) bad("favourites must be a list");
      if (raw.favourites.length > 3) bad("at most 3 favourites (AC-01-15)");
      return { step: 2, favourites: raw.favourites.map(favourite) };
    }
    case 3:
      return {
        step: 3,
        rules: stringList(raw.rules, "rules").map((r) => oneOf<DietaryRule>(r, DIETARY_RULES, "rule")),
        skipTerms: stringList(raw.skipTerms, "skip terms"),
      };
    case 4:
      return {
        step: 4,
        heat: oneOf<HeatLevel>(raw.heat, HEAT_LEVELS, "heat level"),
        numbing: oneOf<NumbingSetting>(raw.numbing, NUMBING_SETTINGS, "numbing setting"),
      };
    default:
      return bad(`unknown step: ${JSON.stringify(raw.step)}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Resume (AC-01-03) and the completion guard (AC-01-04)

export interface OnboardingState {
  /** True once onboarding is finished: the onboarding screen sends the user to Today. */
  readonly completed: boolean;
  /** The step to show (1-4). */
  readonly step: StepNumber;
  /** Every saved answer; unanswered steps keep the defaults. */
  readonly answers: OnboardingAnswers;
}

export async function loadOnboarding(store: OnboardingStore, userId: string): Promise<OnboardingState> {
  const [profile, homes, favourites, rules, skipTerms, heat] = await Promise.all([
    store.readProfile(userId),
    store.getHomes(userId),
    store.getFavourites(userId),
    store.getRules(userId),
    store.getSkipTerms(userId),
    store.getHeat(userId),
  ]);
  return {
    completed: profile?.completedAt != null,
    step: clampStep(profile?.step ?? 1),
    answers: {
      displayName: profile?.displayName ?? DEFAULT_ANSWERS.displayName,
      homes,
      favourites,
      rules,
      skipTerms,
      // No heat row yet: the step-4 defaults (the eligibility function reads a missing row as the strictest).
      heat: heat?.heat ?? DEFAULT_ANSWERS.heat,
      numbing: heat?.numbing ?? DEFAULT_ANSWERS.numbing,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Saving a step, Back, finishing

/** `error_code` of onboarding_failed. */
export type OnboardingErrorCode = "invalid_input" | "save_failed" | "already_completed";

export type SaveStepResult = { ok: true; step: StepNumber } | { ok: false; errorCode: OnboardingErrorCode };

/** Logs an event; a lost event never fails the user's action. */
async function tryLog(events: EventStore, userId: string, eventName: string, props: Record<string, unknown>) {
  try {
    await logEvent(events, { userId, eventName, props });
  } catch (err) {
    console.error(`onboarding event ${eventName} was not recorded:`, err instanceof Error ? err.message : err);
  }
}

/** Milliseconds the step was on screen, as a whole non-negative number (0 when the browser sent nonsense). */
function durationMs(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** The step a raw input claims, for onboarding_failed (null when it names none). */
function claimedStep(raw: unknown): StepNumber | null {
  const step = isObject(raw) ? raw.step : null;
  return step === 1 || step === 2 || step === 3 || step === 4 ? step : null;
}

async function saveAnswers(store: OnboardingStore, userId: string, input: StepInput): Promise<void> {
  switch (input.step) {
    case 1:
      await store.saveHomes(userId, input.homes);
      await store.setDisplayName(userId, input.displayName);
      return;
    case 2:
      await store.saveFavourites(userId, input.favourites);
      return;
    case 3:
      await store.saveRules(userId, input.rules);
      await store.saveSkipTerms(userId, input.skipTerms);
      return;
    case 4:
      await store.saveHeat(userId, { heat: input.heat, numbing: input.numbing });
      return;
  }
}

/**
 * Continue on a step: check and save that step's answers, move the user to the next step (step 4 stays on 4; the
 * finish comes next) and log onboarding_step_completed. On failure nothing moves, onboarding_failed is logged and
 * the browser keeps the answers to try again.
 */
export async function saveStep(
  store: OnboardingStore,
  events: EventStore,
  userId: string,
  raw: unknown,
  duration: unknown,
): Promise<SaveStepResult> {
  const fail = async (errorCode: OnboardingErrorCode): Promise<SaveStepResult> => {
    await tryLog(events, userId, "onboarding_failed", { step: claimedStep(raw), error_code: errorCode });
    return { ok: false, errorCode };
  };

  let input: StepInput;
  try {
    input = parseStepInput(raw);
  } catch (err) {
    if (err instanceof OnboardingInputError) return fail("invalid_input");
    throw err;
  }

  try {
    const profile = await store.readProfile(userId);
    if (profile?.completedAt) return fail("already_completed");
    await saveAnswers(store, userId, input);
    const next = Math.min(input.step + 1, STEP_COUNT) as StepNumber;
    await store.setStep(userId, next);
    await tryLog(events, userId, "onboarding_step_completed", {
      step: input.step,
      duration_ms: durationMs(duration),
      skipped: wasSkipped(input),
    });
    return { ok: true, step: next };
  } catch (err) {
    if (err instanceof OnboardingInputError) return fail("invalid_input");
    console.error(`onboarding step ${input.step} was not saved:`, err instanceof Error ? err.message : err);
    return fail("save_failed");
  }
}

/** Back from step `from`: the user is now on the step before it (never below 1), so a reload resumes there. */
export async function goBack(store: OnboardingStore, userId: string, from: number): Promise<StepNumber> {
  const step = clampStep(from - 1);
  await store.setStep(userId, step);
  return step;
}

/**
 * Marks onboarding finished (AC-01-04). Issue #62 builds the profile and the reveal around this; until then the
 * flow calls it after step 4 is saved and lands on Today.
 */
export async function finishOnboarding(store: OnboardingStore, userId: string): Promise<void> {
  await store.complete(userId);
}

/**
 * Logs onboarding_started once per onboarding: when the user has no onboarding_started since their last
 * onboarding_completed (Start over begins a new one). Reloads and other devices do not log it again. Never throws.
 */
export async function recordOnboardingStarted(events: OnboardingEventStore, userId: string): Promise<boolean> {
  try {
    const latest = await events.latestNamed(userId, ["onboarding_started", "onboarding_completed"]);
    if (latest === "onboarding_started") return false;
    await logEvent(events, { userId, eventName: "onboarding_started", props: {} });
    return true;
  } catch (err) {
    console.error("onboarding_started was not recorded:", err instanceof Error ? err.message : err);
    return false;
  }
}
