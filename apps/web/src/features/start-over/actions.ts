"use server";

import { startOver, type StartOverResult } from "../../server/account/start-over";
import { supabaseStartOverDeps } from "../../server/account/supabase-deps";
import { sessionUserId } from "../../server/my-taste/supabase-deps";
import { createServerSupabaseClient } from "../../server/supabase/server";

/** Start over (issue 105, AC-09-12), as the signed-in user: row level security and auth.uid() keep it to them. */
export async function startOverAction(): Promise<StartOverResult> {
  try {
    const supabase = await createServerSupabaseClient();
    const userId = await sessionUserId(supabase);
    if (!userId) return { ok: false, errorCode: "start_over_failed" };
    return await startOver(supabaseStartOverDeps(supabase), userId);
  } catch (err) {
    console.error("start over failed:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "start_over_failed" };
  }
}
