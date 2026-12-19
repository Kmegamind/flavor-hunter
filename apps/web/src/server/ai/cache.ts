import "server-only";

import { createHash } from "node:crypto";

import { AI_CACHE_SCOPE, AI_MODEL_ID, type AiKind } from "./config";

/**
 * AI result cache (feature 08, AC-08-06). A request that carries `cache.key` is answered from the cache when a
 * fresh row exists, without calling DeepSeek; a fresh `ok` result is stored for next time.
 *
 *   shared   lookup, enrich: results that do not depend on the user. Table `ai_cache`, no user id, written and
 *            read only by the server with the secret key (so no user can plant a row other users would see).
 *   user     reasons, recipe, recipe_revise: per user and dish (and adjustment set). Table `ai_user_cache`, a user
 *            table with owner-only row level security.
 *
 * Only a hash of the key is stored, never the key text (typed text, dish facts). Cached output is checked against
 * the request's JSON Schema again on every read, and callers apply the same checks to a cached result as to a
 * fresh one (banned terms, the user's rules for recipes), so a cached row is never trusted more than a new answer.
 */

export type CacheRef = {
  kind: AiKind;
  /** cacheKeyHash(...) of the request. */
  keyHash: string;
  /** The owner for a per-user kind; null for a shared kind. */
  userId: string | null;
};

export type CachedOutput = {
  output: unknown;
  /** The model id that produced the output (logged again on a hit). */
  model: string;
};

export interface AiCacheStore {
  /** The row for `ref` if it has not expired at `now`, else null. */
  read(ref: CacheRef, now: Date): Promise<CachedOutput | null>;
  /** Inserts or replaces the row for `ref`. */
  write(ref: CacheRef, value: CachedOutput, expiresAt: Date): Promise<void>;
}

/** JSON with object keys sorted at every level, so equal values give equal text. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The cache key: sha-256 over the kind, the pinned model id, the task instructions (so a prompt change starts a
 * new cache) and the caller's key. The user id is never part of it: per-user rows are kept apart by their user_id.
 */
export function cacheKeyHash(input: { kind: AiKind; instructions: string; key: unknown }): string {
  const text = stableJson({ kind: input.kind, model: AI_MODEL_ID, instructions: input.instructions, key: input.key });
  return createHash("sha256").update(text).digest("hex");
}

/** Where a kind's row lives: shared kinds carry no user id. */
export function cacheRef(kind: AiKind, userId: string, keyHash: string): CacheRef {
  return { kind, keyHash, userId: AI_CACHE_SCOPE[kind] === "shared" ? null : userId };
}
