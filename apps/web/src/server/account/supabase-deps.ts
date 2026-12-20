import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import type { DeleteAccountDeps, DeletionOutcome } from "./delete-account";
import type { StartOverDeps } from "./start-over";

/**
 * Start over on the signed-in user's own client: public.start_over() reads the user from the session (auth.uid()),
 * so a caller can only ever reset themselves.
 */
export function supabaseStartOverDeps(client: SupabaseClient): StartOverDeps {
  const events = supabaseEventStore(client);
  return {
    async reset() {
      const { data, error } = await client.rpc("start_over");
      if (error) throw new Error(`start_over failed: ${error.message}`);
      return typeof data === "number" ? data : 0;
    },
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}

const OUTCOMES: readonly DeletionOutcome[] = ["deleted", "failed", "not_found"];

/**
 * Delete account: the deletion runs with the secret key (`admin`, only the server holds it; the caller has already
 * read the user id from the verified session), and sign-out clears the cookies through the user's own client.
 */
export function supabaseDeleteAccountDeps(admin: SupabaseClient, userClient: SupabaseClient): DeleteAccountDeps {
  return {
    async runDeletion(userId) {
      const { data, error } = await admin.rpc("delete_account", { p_user_id: userId });
      if (error) throw new Error(`delete_account failed: ${error.message}`);
      if (!OUTCOMES.includes(data as DeletionOutcome)) throw new Error(`delete_account returned ${String(data)}`);
      return data as DeletionOutcome;
    },
    async retryPending() {
      const { data, error } = await admin.rpc("retry_account_deletions");
      if (error) throw new Error(`retry_account_deletions failed: ${error.message}`);
      const failed = (Array.isArray(data) ? data : []).filter((r: { outcome?: string }) => r.outcome === "failed");
      if (failed.length > 0) throw new Error(`${failed.length} unfinished deletion(s) failed again`);
    },
    async signOut() {
      // The server already ended every session of this account; this clears the cookies in this browser.
      await userClient.auth.signOut({ scope: "local" });
    },
  };
}
