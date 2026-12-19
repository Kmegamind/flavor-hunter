import { loadMyRules } from "../../server/rules/my-rules";
import { supabaseOnboardingStore } from "../../server/onboarding/supabase-store";
import { createServerSupabaseClient } from "../../server/supabase/server";
import { summarizeRules } from "./summary";
import { MyRulesSummaryRowView } from "./summary-row-view";

/**
 * The My rules summary row for the My Taste page (issue #89, AC-05-13). A server component with no props: it reads
 * the signed-in user's rules per request and renders the row; My Taste (issue #87) only places it. When the rules
 * cannot be read the row still shows and still pushes My rules, without a summary it cannot vouch for.
 */
export async function MyRulesSummaryRow() {
  let summary = "";
  try {
    const supabase = await createServerSupabaseClient();
    const { data } = await supabase.auth.getClaims();
    const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
    if (userId) summary = summarizeRules(await loadMyRules(supabaseOnboardingStore(supabase), userId));
  } catch (err) {
    console.error("the My rules summary could not be read:", err instanceof Error ? err.message : err);
  }
  return <MyRulesSummaryRowView summary={summary} />;
}
