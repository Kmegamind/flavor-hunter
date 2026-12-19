import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "../supabase/admin";
import type { AiCacheStore, CacheRef } from "./cache";
import type { AiKind } from "./config";
import type { AiUsageStore } from "./limits";
import type { PromptIdentity } from "./prompt";
import type { AiCallLogEntry } from "./run";

/**
 * Session check, call log, rate-limit counts and per-user cache on top of a Supabase client acting as the
 * signed-in user (row-level security applies). getUser() asks the Auth server to verify the session token instead
 * of trusting the cookie. The shared cache uses the secret-key client (see supabaseAiCache).
 */
export function supabaseAiDeps(client: SupabaseClient): {
  getSession: () => Promise<PromptIdentity | null>;
  log: (entry: AiCallLogEntry) => Promise<void>;
  usage: AiUsageStore;
  cache: AiCacheStore;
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

    usage: supabaseAiUsage(client),
    cache: supabaseAiCache(client, createAdminClient),
  };
}

/** The rate-limit counts (AC-08-02): the user's own `ai_calls` rows that were real calls (no cache hit, not refused). */
export function supabaseAiUsage(client: SupabaseClient): AiUsageStore {
  return {
    async countedCalls(userId, since) {
      const { data, error } = await client
        .from("ai_calls")
        .select("kind, created_at")
        .eq("user_id", userId)
        .eq("cached", false)
        .neq("outcome", "rate_limited")
        .gte("created_at", since.toISOString())
        .order("created_at", { ascending: false })
        // Far above any daily limit; the newest rows are the ones that matter.
        .limit(1000);
      if (error) throw new Error(`ai_calls read failed (${error.code ?? "unknown"})`);
      return (data ?? []).map((r) => ({ kind: r.kind as AiKind, createdAt: new Date(r.created_at as string) }));
    },
  };
}

/**
 * The cache tables (AC-08-06). Shared rows (`ai_cache`, no user id) are read and written only with the secret-key
 * client, created on first use: the table grants nothing to signed-in users, so nobody can plant a shared row.
 * Per-user rows (`ai_user_cache`) go through the user's own client and row-level security.
 */
export function supabaseAiCache(userClient: SupabaseClient, adminClient: () => SupabaseClient): AiCacheStore {
  let admin: SupabaseClient | undefined;
  const target = (ref: CacheRef) => {
    if (ref.userId === null) {
      admin ??= adminClient();
      return { client: admin, table: "ai_cache", match: { kind: ref.kind, key_hash: ref.keyHash } };
    }
    return {
      client: userClient,
      table: "ai_user_cache",
      match: { user_id: ref.userId, kind: ref.kind, key_hash: ref.keyHash },
    };
  };

  return {
    async read(ref, now) {
      const { client, table, match } = target(ref);
      const { data, error } = await client
        .from(table)
        .select("output, model")
        .match(match)
        .gt("expires_at", now.toISOString())
        .maybeSingle();
      if (error) throw new Error(`${table} read failed (${error.code ?? "unknown"})`);
      return data ? { output: data.output as unknown, model: data.model as string } : null;
    },

    async write(ref, value, expiresAt) {
      const { client, table, match } = target(ref);
      const { error } = await client.from(table).upsert(
        { ...match, model: value.model, output: value.output, created_at: new Date().toISOString(), expires_at: expiresAt.toISOString() },
        { onConflict: Object.keys(match).join(",") },
      );
      if (error) throw new Error(`${table} write failed (${error.code ?? "unknown"})`);
    },
  };
}
