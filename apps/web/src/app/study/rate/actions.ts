"use server";

import type { RatingAnswer, RatingFlowState } from "@/features/study/rating/rating-flow";
import { requestStudyId } from "@/server/study/inputs";
import { saveStudyRating } from "@/server/study/rating";
import { appRatingDeps } from "@/server/study/rating-store";

/**
 * One tap on the rating screen (issue #78, AC-11-32): saved for the rater behind the study cookie, then the next
 * state. The answer is checked again in src/server/study/rating.ts (it comes from the browser).
 */
export async function rateStudyDish(answer: RatingAnswer): Promise<{ ok: true; state: RatingFlowState } | { ok: false }> {
  try {
    const studyId = await requestStudyId();
    if (!studyId) return { ok: false };
    const state = await saveStudyRating(appRatingDeps(studyId), studyId, answer);
    if (state.status === "onboarding") return { ok: false };
    return { ok: true, state };
  } catch (err) {
    console.error("study rating was not saved:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}
