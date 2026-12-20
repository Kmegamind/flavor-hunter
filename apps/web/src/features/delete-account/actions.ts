"use server";

import { deleteAccount, type DeleteAccountResult } from "../../server/account/delete-account";
import { supabaseDeleteAccountDeps } from "../../server/account/supabase-deps";
import { sessionUserId } from "../../server/my-taste/supabase-deps";
import { createAdminClient } from "../../server/supabase/admin";
import { createServerSupabaseClient } from "../../server/supabase/server";

/**
 * Delete account (issue 106, AC-09-14, AC-09-15). The user id comes from the verified session, never from the
 * browser; only then does the secret-key client delete that one account.
 */
export async function deleteAccountAction(): Promise<DeleteAccountResult> {
  try {
    const supabase = await createServerSupabaseClient();
    const userId = await sessionUserId(supabase);
    if (!userId) return { ok: false, errorCode: "delete_failed" };
    const admin = createAdminClient();
    return await deleteAccount(supabaseDeleteAccountDeps(admin, supabase), userId);
  } catch (err) {
    console.error("ALERT account deletion could not start:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "delete_failed" };
  }
}
