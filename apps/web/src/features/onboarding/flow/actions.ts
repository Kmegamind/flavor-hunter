"use server";

import type { StepNumber } from "./answers";
import { createServerSupabaseClient } from "../../../server/supabase/server";
import { finishOnboarding, goBack, saveStep, type SaveStepResult } from "../../../server/onboarding/flow";
import { supabaseOnboardingEvents, supabaseOnboardingStore } from "../../../server/onboarding/supabase-store";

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

/** After step 4: mark onboarding finished (AC-01-04). Issue #62 adds the profile build and the reveal. */
export async function finishOnboardingFlow(): Promise<{ ok: boolean }> {
  try {
    const session = await signedIn();
    if (!session) return { ok: false };
    await finishOnboarding(supabaseOnboardingStore(session.supabase), session.userId);
    return { ok: true };
  } catch (err) {
    console.error("onboarding was not finished:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}
