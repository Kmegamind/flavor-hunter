"use server";

import type { StepNumber } from "./answers";
import type { RevealData } from "../reveal/reveal-data";
import { createServerSupabaseClient } from "../../../server/supabase/server";
import { buildMyTaste, completeOnboarding } from "../../../server/onboarding/finish";
import { goBack, saveStep, type SaveStepResult } from "../../../server/onboarding/flow";
import {
  supabaseFinishDeps,
  supabaseOnboardingEvents,
  supabaseOnboardingStore,
} from "../../../server/onboarding/supabase-store";

/**
 * The onboarding flow's server actions (issue #54). Each acts as the signed-in user, so row level security keeps
 * every read and write to their own rows; the input is checked again in flow.ts (it comes from the browser).
 */

async function signedIn() {
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.auth.getClaims();
  const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  return userId ? { supabase, userId } : null;
}

/** Continue: save one step's answers (AC-01-03). */
export async function saveOnboardingStep(input: unknown, durationMs: unknown): Promise<SaveStepResult> {
  try {
    const session = await signedIn();
    if (!session) return { ok: false, errorCode: "save_failed" };
    return await saveStep(
      supabaseOnboardingStore(session.supabase),
      supabaseOnboardingEvents(session.supabase),
      session.userId,
      input,
      durationMs,
    );
  } catch (err) {
    console.error("onboarding step was not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
}

/** Back (AC-01-02): remember the previous step for resume. */
export async function backOnboardingStep(from: StepNumber): Promise<void> {
  if (from !== 2 && from !== 3 && from !== 4) return;
  const session = await signedIn();
  if (!session) return;
  await goBack(supabaseOnboardingStore(session.supabase), session.userId, from);
}

/** "Build my taste", after step 4 is saved: build the first profile and return the reveal (AC-01-21, AC-01-22). */
export async function buildMyTasteAction(): Promise<{ ok: true; reveal: RevealData } | { ok: false }> {
  try {
    const session = await signedIn();
    if (!session) return { ok: false };
    const result = await buildMyTaste(supabaseFinishDeps(session.supabase, session.userId), session.userId);
    return result.ok ? result : { ok: false };
  } catch (err) {
    console.error("the profile was not built:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}

/** "Show my picks": mark onboarding finished and log onboarding_completed (AC-01-04, AC-01-23). */
export async function completeOnboardingAction(): Promise<{ ok: boolean }> {
  try {
    const session = await signedIn();
    if (!session) return { ok: false };
    return await completeOnboarding(supabaseFinishDeps(session.supabase, session.userId), session.userId);
  } catch (err) {
    console.error("onboarding was not finished:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}
