"use server";

import type { AnnotationAnswer, AnnotationFlowState } from "@/features/study/annotation/annotation-flow";
import { saveAnnotation } from "@/server/study/annotation";
import { appAnnotationDeps } from "@/server/study/annotation-store";
import { requestStudyId } from "@/server/study/inputs";

/**
 * One dish of annotation mode (issue #95, AC-11-34): saved for the rater behind the study cookie, then the next
 * state. The answer is checked again in src/server/study/annotation.ts (it comes from the browser).
 */
export async function saveStudyAnnotation(
  answer: AnnotationAnswer,
): Promise<{ ok: true; state: AnnotationFlowState } | { ok: false }> {
  try {
    const studyId = await requestStudyId();
    if (!studyId) return { ok: false };
    const state = await saveAnnotation(appAnnotationDeps(studyId), studyId, answer);
    if (state.status === "onboarding") return { ok: false };
    return { ok: true, state };
  } catch (err) {
    console.error("study annotation was not saved:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}
