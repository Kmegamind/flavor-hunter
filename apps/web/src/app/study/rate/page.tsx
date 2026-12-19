import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { RatingFlow } from "@/features/study/rating/rating-flow";
import { pageTitle } from "@/lib/site";
import { loadRatingState } from "@/server/study/rating";
import { appRatingDeps } from "@/server/study/rating-store";
import { currentParticipant, STUDY_COOKIE } from "@/server/study/study";
import { appStudyStore } from "@/server/study/supabase-store";
import { PlaceholderCard } from "@/ui";

import { STUDY_PATHS } from "../paths";
import { rateStudyDish } from "./actions";

export const metadata: Metadata = { title: pageTitle("Rating study") };

/** The rating step (AC-11-31, AC-11-32): about 30 dishes one at a time, resuming where the rater stopped. */
export default function StudyRatePage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <Rating />
    </Suspense>
  );
}

/**
 * Per request: the rater behind the study cookie (or back to the consent screen), their next dish from the server
 * (the sample is drawn on the first visit), or back to the questions if they are not answered yet.
 */
async function Rating() {
  const cookieValue = (await cookies()).get(STUDY_COOKIE)?.value; // per request: read before any database access
  const studyId = await currentParticipant(appStudyStore(), cookieValue);
  if (!studyId) redirect(STUDY_PATHS.consent);
  const state = await loadRatingState(appRatingDeps(studyId), studyId);
  if (state.status === "onboarding") redirect(STUDY_PATHS.start);
  return <RatingFlow initial={state} save={rateStudyDish} />;
}
