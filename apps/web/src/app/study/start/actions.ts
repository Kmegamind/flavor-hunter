"use server";

import type { StepNumber } from "@/features/onboarding/flow/answers";
import {
  backStudyStep,
  finishStudyOnboarding,
  saveStudyStep,
  type StudyStepResult,
} from "@/server/study/profile";
import { requestStudyId } from "@/server/study/inputs";
import { supabaseStudyProfileStore } from "@/server/study/rating-store";
import { createAdminClient } from "@/server/supabase/admin";

/**
 * The study onboarding's server actions (issue #78, AC-11-30): the rater is the participant behind the study cookie;
 * every read and write is for that one study id. Input is checked again in src/server/study/profile.ts.
 */

async function rater() {
  const studyId = await requestStudyId();
  return studyId ? { studyId, profiles: supabaseStudyProfileStore(createAdminClient()) } : null;
}

/** Continue on one step. The flow also sends the step's duration; the study does not log onboarding steps. */
export async function saveStudyOnboardingStep(input: unknown): Promise<StudyStepResult> {
  try {
    const r = await rater();
    if (!r) return { ok: false, errorCode: "save_failed" };
    return await saveStudyStep(r.profiles, r.studyId, input);
  } catch (err) {
    console.error("study answers were not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
}

export async function backStudyOnboardingStep(from: StepNumber): Promise<void> {
  const r = await rater();
  if (r) await backStudyStep(r.profiles, r.studyId, from);
}

export async function finishStudyOnboardingFlow(): Promise<{ ok: boolean }> {
  try {
    const r = await rater();
    return { ok: !!r && (await finishStudyOnboarding(r.profiles, r.studyId)) };
  } catch (err) {
    console.error("study onboarding was not finished:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}
