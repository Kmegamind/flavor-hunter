"use server";

import { supabaseEventStore } from "../../server/events/supabase-store";
import { supabaseOnboardingStore } from "../../server/onboarding/supabase-store";
import { saveMyRules, type SaveMyRulesResult } from "../../server/rules/my-rules";
import { createServerSupabaseClient } from "../../server/supabase/server";

/**
 * Saves one My rules change (issue #89, AC-05-14) as the signed-in user, so row level security keeps the writes to
 * their own rule rows; the input comes from the browser and is checked again in src/server/rules/my-rules.ts.
 */
export async function saveMyRulesAction(input: unknown): Promise<SaveMyRulesResult> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data } = await supabase.auth.getClaims();
    const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
    if (!userId) return { ok: false, errorCode: "save_failed" };
    return await saveMyRules(supabaseOnboardingStore(supabase), supabaseEventStore(supabase), userId, input);
  } catch (err) {
    console.error("my rules were not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
}
