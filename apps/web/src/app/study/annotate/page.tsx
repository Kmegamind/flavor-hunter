import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { AnnotationFlow } from "@/features/study/annotation/annotation-flow";
import { pageTitle } from "@/lib/site";
import { loadAnnotationState } from "@/server/study/annotation";
import { appAnnotationDeps } from "@/server/study/annotation-store";
import { currentParticipant, STUDY_COOKIE } from "@/server/study/study";
import { appStudyStore } from "@/server/study/supabase-store";
import { PlaceholderCard } from "@/ui";

import { STUDY_PATHS, withAnnotate } from "../paths";
import { saveStudyAnnotation } from "./actions";

export const metadata: Metadata = { title: pageTitle("Annotation study") };

/** Annotation mode (issue #95, AC-11-34): the 40-dish study, one dish per page, resuming where the rater stopped. */
export default function StudyAnnotatePage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <Annotation />
    </Suspense>
  );
}

/**
 * Per request: the rater behind the study cookie (or the consent screen first), their next dish from the server, or
 * the questions first: the rater's own food rules decide which dishes they may see. Both keep the annotation link's
 * `next`, so they lead back here.
 */
async function Annotation() {
  const cookieValue = (await cookies()).get(STUDY_COOKIE)?.value; // per request: read before any database access
  const studyId = await currentParticipant(appStudyStore(), cookieValue);
  if (!studyId) redirect(withAnnotate(STUDY_PATHS.consent));
  const state = await loadAnnotationState(appAnnotationDeps(studyId), studyId);
  if (state.status === "onboarding") redirect(withAnnotate(STUDY_PATHS.start));
  return <AnnotationFlow initial={state} save={saveStudyAnnotation} />;
}
