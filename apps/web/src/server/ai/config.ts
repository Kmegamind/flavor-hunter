import "server-only";

/**
 * AI configuration (feature 08). The model id is pinned here and recorded with every call (docs/decisions.md,
 * 2026-12-17: DeepSeek). `deepseek-flash` is the id the #21 self-consistency study used
 * (docs/research/2026-12-18-llm-self-consistency.md); it is an alias DeepSeek may move to a newer model, so the
 * call log stores the model id the API returns.
 */
export const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
export const AI_MODEL_ID = "deepseek-flash";

/** Server-only environment variable holding the DeepSeek key. Never prefix with NEXT_PUBLIC_. */
export const DEEPSEEK_API_KEY_VAR = "DEEPSEEK_API_KEY";

/** The AI call kinds, as logged in `ai_calls.kind` and the `ai_call` event. */
export const AI_KINDS = ["lookup", "reasons", "recipe", "recipe_revise", "enrich"] as const;
export type AiKind = (typeof AI_KINDS)[number];

/**
 * Outcomes logged in `ai_calls.outcome`. This module produces ok / invalid / timeout / error; the feature code
 * built on it adds banned_term (AC-08-12) and rate_limited (AC-08-02).
 */
export const AI_OUTCOMES = ["ok", "invalid", "banned_term", "timeout", "error", "rate_limited"] as const;
export type AiOutcome = (typeof AI_OUTCOMES)[number];

/** Per-kind time limits (AC-08-03). A revised recipe gets the same limit as a recipe. */
export const AI_TIMEOUT_MS: Record<AiKind, number> = {
  reasons: 8_000,
  enrich: 10_000,
  lookup: 15_000,
  recipe: 30_000,
  recipe_revise: 30_000,
};

/**
 * Per-user rate limits (AC-08-02; feature 08 open question 1: guesses for a friends-only v1, reviewed after the
 * first week of `ai_call` logs). "Per day" is a rolling 24 hours. Only calls that reached (or tried to reach) the
 * API count: cache hits and refused calls do not (see ./limits.ts).
 */
export const AI_RATE_LIMITS = {
  /** Calls of any kind in the last minute. */
  perMinute: 10,
  /** Calls per daily group in the last 24 hours. */
  perDay: { reasons: 60, recipes: 20, lookups: 10 },
} as const;

export type AiLimitGroup = keyof typeof AI_RATE_LIMITS.perDay;

/** Which daily limit a kind counts against. Enrichment has only the per-minute limit. */
export const AI_LIMIT_GROUP: Record<AiKind, AiLimitGroup | null> = {
  reasons: "reasons",
  recipe: "recipes",
  recipe_revise: "recipes",
  lookup: "lookups",
  enrich: null,
};

/**
 * Cache scope per kind (AC-08-06): results that do not depend on the user are shared across users (`ai_cache`,
 * no user id); reasons and recipes are cached per user (`ai_user_cache`).
 */
export const AI_CACHE_SCOPE: Record<AiKind, "shared" | "user"> = {
  lookup: "shared",
  enrich: "shared",
  reasons: "user",
  recipe: "user",
  recipe_revise: "user",
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long a cached result is served. Reasons are short-lived because they cite the user's recent history;
 * lookups and enrichment describe the dish itself and change only with the prompt (which changes the key).
 */
export const AI_CACHE_TTL_MS: Record<AiKind, number> = {
  reasons: 1 * DAY_MS,
  recipe: 30 * DAY_MS,
  recipe_revise: 30 * DAY_MS,
  lookup: 30 * DAY_MS,
  enrich: 90 * DAY_MS,
};

/** Upper bound on generated tokens per kind; output cut off at this limit counts as invalid. */
export const AI_MAX_TOKENS: Record<AiKind, number> = {
  reasons: 1_000,
  enrich: 1_500,
  lookup: 1_000,
  recipe: 3_000,
  recipe_revise: 3_000,
};
