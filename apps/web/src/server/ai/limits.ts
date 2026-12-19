import "server-only";

import { AI_LIMIT_GROUP, AI_RATE_LIMITS, type AiKind } from "./config";

/**
 * Per-user AI rate limits (feature 08, AC-08-02). runAiCall checks them after the cache (a hit costs nothing)
 * and before calling DeepSeek; over a limit the call returns `rate_limited` and the screen shows its fallback.
 * Counts come from the caller's own `ai_calls` rows only, so one user's use never limits another user.
 */

/** One earlier call that counts against the limits: not a cache hit and not itself refused as rate_limited. */
export type CountedCall = { kind: AiKind; createdAt: Date };

export interface AiUsageStore {
  /** The user's counted calls made at or after `since`. */
  countedCalls(userId: string, since: Date): Promise<CountedCall[]>;
}

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** True when one more call of `kind` now would break the per-minute limit or the kind's daily limit. */
export function isOverLimit(kind: AiKind, calls: CountedCall[], now: Date, limits = AI_RATE_LIMITS): boolean {
  const minuteAgo = now.getTime() - MINUTE_MS;
  const dayAgo = now.getTime() - DAY_MS;
  const lastMinute = calls.filter((c) => c.createdAt.getTime() > minuteAgo).length;
  if (lastMinute >= limits.perMinute) return true;

  const group = AI_LIMIT_GROUP[kind];
  if (!group) return false;
  const lastDay = calls.filter((c) => AI_LIMIT_GROUP[c.kind] === group && c.createdAt.getTime() > dayAgo).length;
  return lastDay >= limits.perDay[group];
}

/** Reads the user's last 24 hours of calls and decides. Throws when the store fails (the caller fails closed). */
export async function checkRateLimit(
  store: AiUsageStore,
  userId: string,
  kind: AiKind,
  now: Date,
): Promise<"ok" | "rate_limited"> {
  const calls = await store.countedCalls(userId, new Date(now.getTime() - DAY_MS));
  return isOverLimit(kind, calls, now) ? "rate_limited" : "ok";
}
