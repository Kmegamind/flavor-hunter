import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { OnboardingScreen } from "@/features/onboarding/flow/onboarding-screen";
import { RulesCoverageProvider } from "@/features/rules/coverage-context";
import { pageTitle } from "@/lib/site";
import { TODAY_PATH } from "@/server/auth/route-after-sign-in";
import { loadOnboarding, recordOnboardingStarted } from "@/server/onboarding/flow";
import { supabaseOnboardingEvents, supabaseOnboardingStore } from "@/server/onboarding/supabase-store";
import { getIncompleteCoverageRules } from "@/server/rules/coverage";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Welcome") };

/** Onboarding (feature 01, issue #54); the user's saved progress is read per request, behind a placeholder. */
export default function OnboardingPage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <SavedOnboarding />
    </Suspense>
  );
}

/**
 * Reads the signed-in user's saved progress on every request, so the flow resumes at the same step with the answers
 * kept on any device (AC-01-03); a user who finished onboarding goes to Today and never sees it again (AC-01-04).
 * Logs onboarding_started once per onboarding. Also reads which rules still have incomplete catalog coverage, for
 * the step-3 footnote (AC-01-19).
 */
async function SavedOnboarding() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.auth.getClaims();
  const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  if (!userId) redirect("/welcome");

  const state = await loadOnboarding(supabaseOnboardingStore(supabase), userId);
  if (state.completed) redirect(TODAY_PATH);
  const [incompleteRules] = await Promise.all([
    getIncompleteCoverageRules(),
    recordOnboardingStarted(supabaseOnboardingEvents(supabase), userId),
  ]);

  return (
    <RulesCoverageProvider incomplete={incompleteRules}>
      <OnboardingScreen initialStep={state.step} initialAnswers={state.answers} />
    </RulesCoverageProvider>
  );
}
