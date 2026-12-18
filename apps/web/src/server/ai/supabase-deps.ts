import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { PromptIdentity } from "./prompt";
import type { AiCallLogEntry } from "./run";

/**
 * Session check and call log on top of a Supabase client acting as the signed-in user (row-level security
 * applies). getUser() asks the Auth server to verify the session token instead of trusting the cookie.
 */
export function supabaseAiDeps(client: SupabaseClient): {
  getSession: () => Promise<PromptIdentity | null>;
  log: (entry: AiCallLogEntry) => Promise<void>;
} {
  return {
    async getSession() {
      const { data, error } = await client.auth.getUser();
      if (error || !data.user) return null;
      // The display name is read only so the prompt builder can make sure it never appears in a prompt.
      const { data: profile } = await client
        .from("profiles")
        .select("display_name")
        .eq("user_id", data.user.id)
        .maybeSingle();
      return {
        userId: data.user.id,
        email: data.user.email ?? null,
        displayName: (profile?.display_name as string | null | undefined) ?? null,
      };
    },

    async log(entry) {
      const { error } = await client.from("ai_calls").insert({
        user_id: entry.userId,
        kind: entry.kind,
        outcome: entry.outcome,
        latency_ms: entry.latencyMs,
        model: entry.model,
        tokens_in: entry.tokensIn,
        tokens_out: entry.tokensOut,
        cached: entry.cached,
      });
      if (error) throw new Error(`ai_calls insert failed (${error.code ?? "unknown"})`);
    },
  };
}
