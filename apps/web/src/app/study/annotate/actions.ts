"use server";

import type { BandRankFlowState, DimensionAnswer } from "@/features/study/annotation/band-rank-flow";
import { saveBandRankDimension, saveBandRankEaten, type BandRankState } from "@/server/study/band-rank";
import { appBandRankDeps } from "@/server/study/band-rank-store";
import { requestStudyId } from "@/server/study/inputs";

/**
 * Band-and-rank annotation (owner decision 2026-12-20, AC-11-34): the eaten screen and each dimension are saved for
 * the rater behind the study cookie, then the next state. Answers are checked again in src/server/study/band-rank.ts
 * (they come from the browser).
 */
type Result = { ok: true; state: BandRankFlowState } | { ok: false };

async function run(save: (studyId: string) => Promise<BandRankState>): Promise<Result> {
  try {
    const studyId = await requestStudyId();
    if (!studyId) return { ok: false };
    const state = await save(studyId);
    if (state.status === "onboarding") return { ok: false };
    return { ok: true, state };
  } catch (err) {
    console.error("study annotation was not saved:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}

export async function saveStudyEaten(notEaten: string[]): Promise<Result> {
  return run((studyId) => saveBandRankEaten(appBandRankDeps(studyId), studyId, { notEaten }));
}

export async function saveStudyDimension(answer: DimensionAnswer): Promise<Result> {
  return run((studyId) => saveBandRankDimension(appBandRankDeps(studyId), studyId, answer));
}
