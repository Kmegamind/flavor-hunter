import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { pageTitle } from "@/lib/site";
import { currentParticipant, STUDY_COOKIE } from "@/server/study/study";
import { appStudyStore } from "@/server/study/supabase-store";
import { ContentUnavailable, PlaceholderCard } from "@/ui";

import { STUDY_PATHS } from "../paths";

export const metadata: Metadata = { title: pageTitle("Rating study") };

/** The first screen after "I agree"; the study's questions (AC-11-30 to AC-11-32) arrive in later issues. */
export default function StudyStartPage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <Joined />
    </Suspense>
  );
}

/** Reads the study cookie per request; a browser without a current participant goes back to the consent screen. */
async function Joined() {
  const cookieValue = (await cookies()).get(STUDY_COOKIE)?.value; // per request: read before any database access
  const studyId = await currentParticipant(appStudyStore(), cookieValue);
  if (!studyId) redirect(STUDY_PATHS.consent);
  return (
    <ContentUnavailable
      icon="checkmark"
      title="You're in"
      message="Thanks for joining. The questions open here; you can leave and come back on this device."
    />
  );
}
