import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { saveMyRulesAction } from "@/features/my-rules/actions";
import { MyRulesScreen } from "@/features/my-rules/my-rules-screen";
import { RulesCoverageProvider } from "@/features/rules/coverage-context";
import { pageTitle } from "@/lib/site";
import { supabaseOnboardingStore } from "@/server/onboarding/supabase-store";
import { loadMyRules } from "@/server/rules/my-rules";
import { getIncompleteCoverageRules } from "@/server/rules/coverage";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("My rules") };

/**
 * My rules (issue #89, feature 05 AC-05-14 to AC-05-16; DESIGN 6.9), pushed from the My rules row on My Taste and
 * from every "Review my rules" link (MY_RULES_HREF). The saved rules and the rules whose catalog coverage is still
 * incomplete (for the AC-01-19 footnote) are read per request; the screen saves each change itself.
 */
export default function MyRulesPage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <SavedRules />
    </Suspense>
  );
}

async function SavedRules() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.auth.getClaims();
  const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  if (!userId) redirect("/welcome");

  const [settings, incompleteRules] = await Promise.all([
    loadMyRules(supabaseOnboardingStore(supabase), userId),
    getIncompleteCoverageRules(),
  ]);
  return (
    <RulesCoverageProvider incomplete={incompleteRules}>
      <MyRulesScreen initial={settings} save={saveMyRulesAction} />
    </RulesCoverageProvider>
  );
}
