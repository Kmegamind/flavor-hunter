import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { BandRankFlow } from "@/features/study/annotation/band-rank-flow";
import { pageTitle } from "@/lib/site";
import { loadBandRankState } from "@/server/study/band-rank";
import { appBandRankDeps } from "@/server/study/band-rank-store";
import { currentParticipant, STUDY_COOKIE } from "@/server/study/study";
import { appStudyStore } from "@/server/study/supabase-store";
import { PlaceholderCard } from "@/ui";

import { STUDY_PATHS, withAnnotate } from "../paths";
import { saveStudyDimension, saveStudyEaten } from "./actions";

export const metadata: Metadata = { title: pageTitle("Annotation study") };

/**
 * Annotation mode (AC-11-34; band-and-rank method, owner decision 2026-12-20): the eaten screen once, then one
 * dimension per page over the eaten study dishes, resuming at the first unfinished dimension.
 */
export default function StudyAnnotatePage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <Annotation />
    </Suspense>
  );
}

/**
 * Per request: the rater behind the study cookie (or the consent screen first), their next screen from the server, or
 * the questions first: the rater's own food rules decide which dishes they may see. Both keep the annotation link's
 * `next`, so they lead back here.
 */
async function Annotation() {
  const cookieValue = (await cookies()).get(STUDY_COOKIE)?.value; // per request: read before any database access
  const studyId = await currentParticipant(appStudyStore(), cookieValue);
  if (!studyId) redirect(withAnnotate(STUDY_PATHS.consent));
  const state = await loadBandRankState(appBandRankDeps(studyId), studyId);
  if (state.status === "onboarding") redirect(withAnnotate(STUDY_PATHS.start));
  return <BandRankFlow initial={state} saveEaten={saveStudyEaten} saveDimension={saveStudyDimension} />;
}
