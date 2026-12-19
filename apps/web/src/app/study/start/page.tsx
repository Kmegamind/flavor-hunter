import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { RulesCoverageProvider } from "@/features/rules/coverage-context";
import { StudyOnboarding } from "@/features/study/onboarding/study-onboarding";
import { pageTitle } from "@/lib/site";
import { getIncompleteCoverageRules } from "@/server/rules/coverage";
import { loadStudyOnboarding } from "@/server/study/profile";
import { supabaseStudyProfileStore } from "@/server/study/rating-store";
import { currentParticipant, STUDY_COOKIE } from "@/server/study/study";
import { appStudyStore } from "@/server/study/supabase-store";
import { createAdminClient } from "@/server/supabase/admin";
import { PlaceholderCard } from "@/ui";

import { afterQuestionsPath, NEXT_PARAM, STUDY_PATHS } from "../paths";
import { backStudyOnboardingStep, finishStudyOnboardingFlow, saveStudyOnboardingStep } from "./actions";

export const metadata: Metadata = { title: pageTitle("Rating study") };

/**
 * The first screens after "I agree": the onboarding questions (AC-11-30), then the rating step, or annotation when
 * the rater came from the annotation link (`?next=annotate`, issue #95).
 */
export default function StudyStartPage({ searchParams }: PageProps<"/study/start">) {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <Joined searchParams={searchParams} />
    </Suspense>
  );
}

const ACTIONS = { save: saveStudyOnboardingStep, back: backStudyOnboardingStep, finish: finishStudyOnboardingFlow };

/**
 * Reads the study cookie per request; a browser without a current participant goes back to the consent screen.
 * The questions resume at the saved step with the saved answers; once answered, the rating step opens.
 */
async function Joined({ searchParams }: Pick<PageProps<"/study/start">, "searchParams">) {
  const cookieValue = (await cookies()).get(STUDY_COOKIE)?.value; // per request: read before any database access
  const nextPath = afterQuestionsPath((await searchParams)[NEXT_PARAM]);
  const studyId = await currentParticipant(appStudyStore(), cookieValue);
  if (!studyId) redirect(STUDY_PATHS.consent);
  const [state, incompleteRules] = await Promise.all([
    loadStudyOnboarding(supabaseStudyProfileStore(createAdminClient()), studyId),
    getIncompleteCoverageRules(),
  ]);
  if (state.done) redirect(nextPath);

  return (
    <div data-bottom-bar className="flex flex-1 flex-col">
      <RulesCoverageProvider incomplete={incompleteRules}>
        <StudyOnboarding
          initialStep={state.step}
          initialAnswers={state.answers}
          actions={ACTIONS}
          ratePath={nextPath}
        />
      </RulesCoverageProvider>
    </div>
  );
}
