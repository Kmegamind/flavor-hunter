"use server";

import type { StepNumber } from "./answers";
import type { RevealData } from "../reveal/reveal-data";
import { createServerSupabaseClient } from "../../../server/supabase/server";
import { buildMyTaste, completeOnboarding } from "../../../server/onboarding/finish";
import { goBack, saveStep, type SaveStepResult } from "../../../server/onboarding/flow";
import { TASTE_CONSTANTS as K } from "../../../engine/config/taste-constants";
import { supabaseTasteProfileDeps } from "../../../server/my-taste/supabase-deps";
import { loadTasteProfile } from "../../../server/my-taste/taste-profile";
import { loadSwipeView } from "../../../server/swipe/load-view";
import type { SwipeView } from "../../swipe/stack/types";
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

/**
 * "Build my taste", after step 4 is saved: build the first profile and return the reveal (AC-01-21, AC-01-22) and the
 * onboarding stack of step 5 (AC-01-24), built by the Swipe service from getEligibleDishes like every Swipe batch.
 * The stack is `rules_empty` or `out_of_cards` when nothing is eligible (the reveal shows at once) and `unavailable`
 * when it failed to load (the flow shows Try again, which calls loadOnboardingStackAction).
 */
export async function buildMyTasteAction(): Promise<{ ok: true; reveal: RevealData; stack: SwipeView } | { ok: false }> {
  try {
    const session = await signedIn();
    if (!session) return { ok: false };
    const result = await buildMyTaste(
      {
        ...supabaseFinishDeps(session.supabase, session.userId),
        // The reveal's tags are the Taste profile's (AC-01-21, AC-12-19), the same reader My Taste uses.
        tasteTags: (userId) => tasteTagNames(session.supabase, userId),
      },
      session.userId,
    );
    if (!result.ok) return { ok: false };
    return { ok: true, reveal: result.reveal, stack: await onboardingStack(session.supabase) };
  } catch (err) {
    console.error("the profile was not built:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}

/** The Taste profile tag names (AC-12-19), the same reader My Taste uses, at most TAG_MAX_SHOWN. */
async function tasteTagNames(
  client: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  userId: string,
): Promise<string[]> {
  const { tags } = await loadTasteProfile(supabaseTasteProfileDeps(client), userId);
  return tags.slice(0, K.TAG_MAX_SHOWN).map((t) => t.name);
}

/**
 * The reveal's tags after step 5's Done is applied (AC-01-21): read then, so the step-5 answers count. Throws when it
 * fails; the reveal then shows no Taste profile section.
 */
export async function revealTagsAction(): Promise<readonly string[]> {
  const session = await signedIn();
  if (!session) throw new Error("not signed in");
  return tasteTagNames(session.supabase, session.userId);
}

/** The step-5 stack; `unavailable` when it cannot load. */
async function onboardingStack(client: Awaited<ReturnType<typeof createServerSupabaseClient>>): Promise<SwipeView> {
  try {
    return await loadSwipeView(client);
  } catch (err) {
    console.error("the onboarding stack did not load:", err instanceof Error ? err.message : err);
    return { kind: "unavailable" };
  }
}

/** Try again after the step-5 stack failed to load (coordinator default 2026-12-27). */
export async function loadOnboardingStackAction(): Promise<SwipeView> {
  const session = await signedIn().catch(() => null);
  if (!session) return { kind: "unavailable" };
  return onboardingStack(session.supabase);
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
