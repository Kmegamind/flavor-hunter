"use server";

import { type SaveDisplayNameResult, saveDisplayName, signOut, type SignOutResult } from "../../server/settings/settings";
import { supabaseSettingsDeps } from "../../server/settings/supabase-deps";
import { createServerSupabaseClient } from "../../server/supabase/server";

/**
 * Settings server actions (issue #92), run as the signed-in user so row level security keeps every write to their
 * own rows. The input comes from the browser and is checked again in src/server/settings/settings.ts.
 */
async function signedIn() {
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.auth.getClaims();
  const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  return { supabase, userId };
}

export async function saveDisplayNameAction(input: unknown): Promise<SaveDisplayNameResult> {
  try {
    const { supabase, userId } = await signedIn();
    if (!userId) return { ok: false, errorCode: "save_failed" };
    return await saveDisplayName(supabaseSettingsDeps(supabase), userId, input);
  } catch (err) {
    console.error("the display name was not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
}

export async function signOutAction(): Promise<SignOutResult> {
  try {
    const { supabase, userId } = await signedIn();
    if (!userId) return { ok: true }; // already signed out
    return await signOut(supabaseSettingsDeps(supabase), userId);
  } catch (err) {
    console.error("sign-out failed:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "sign_out_failed" };
  }
}
