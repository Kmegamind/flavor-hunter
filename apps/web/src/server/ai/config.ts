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

/** Upper bound on generated tokens per kind; output cut off at this limit counts as invalid. */
export const AI_MAX_TOKENS: Record<AiKind, number> = {
  reasons: 1_000,
  enrich: 1_500,
  lookup: 1_000,
  recipe: 3_000,
  recipe_revise: 3_000,
};
