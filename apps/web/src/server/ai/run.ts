import "server-only";

import type { EnvSource } from "../../lib/supabase-browser";
import { cacheKeyHash, cacheRef, type AiCacheStore, type CachedOutput, type CacheRef } from "./cache";
import {
  AI_CACHE_TTL_MS,
  AI_MAX_TOKENS,
  AI_MODEL_ID,
  AI_TIMEOUT_MS,
  DEEPSEEK_API_KEY_VAR,
  type AiKind,
  type AiOutcome,
} from "./config";
import { AiCallError, requestJsonCompletion, type CompletionResult } from "./deepseek";
import { checkRateLimit, type AiUsageStore } from "./limits";
import { buildPrompt, type PromptContext, type PromptIdentity } from "./prompt";
import { matchesSchema, type OutputSchema } from "./schema";

/**
 * The one entry point every AI feature uses (feature 08: AC-08-01 to -06):
 *   session check → cache (AC-08-06, only for a request with `cache.key`) → per-user rate limit (AC-08-02) →
 *   prompt from allowed fields → DeepSeek call with the kind's time limit → JSON Schema check → cache write →
 *   `ai_calls` log row (no prompt text) → typed result.
 * It never throws: any failure returns the caller's fallback with an outcome code, and nothing else (no error
 * message, stack trace, prompt text or key) leaves this module.
 */

export type AiRequest<T> = {
  kind: AiKind;
  /** Fixed task instructions written in code (not user data). */
  instructions: string;
  /** Per-user data for the task; checked by buildPrompt (AC-08-04). */
  context: PromptContext;
  /** JSON Schema the output must match (AC-08-05). */
  schema: OutputSchema<T>;
  /** What the screen shows when the call fails (template reason, "Try again" state, ...). */
  fallback: T;
  /**
   * Opt in to the cache (AC-08-06): what identifies the result besides kind and instructions, e.g. the normalised
   * lookup text, or the dish id and adjustment set of a recipe. Never put the user id here: per-user kinds are
   * kept apart per user already (see ./cache.ts).
   */
  cache?: { key: unknown };
};

export type AiResult<T> =
  | { ok: true; outcome: "ok"; data: T }
  | { ok: false; outcome: Exclude<AiOutcome, "ok" | "banned_term"> | "unauthenticated"; data: T };

/** One `ai_calls` row (AC-08-03). Deliberately has no field for prompt or output text. */
export type AiCallLogEntry = {
  userId: string;
  kind: AiKind;
  outcome: AiOutcome;
  latencyMs: number;
  model: string;
  tokensIn: number | null;
  tokensOut: number | null;
  cached: boolean;
  /**
   * Extra `ai_call` event props (AC-08-29: enrich check counts; fixed codes and numbers only, never model text).
   * Never written to the `ai_calls` row.
   */
  eventProps?: Readonly<Record<string, unknown>>;
};

export type AiDeps = {
  /** The signed-in user, or null when signed out. */
  getSession: () => Promise<PromptIdentity | null>;
  /** Writes one `ai_calls` row. */
  log: (entry: AiCallLogEntry) => Promise<void>;
  /** The user's earlier calls, for the rate limits (AC-08-02). */
  usage: AiUsageStore;
  /** Shared and per-user result cache (AC-08-06). */
  cache: AiCacheStore;
  /** The current time (tests pass a fixed clock). */
  now: () => Date;
  /** HTTP layer (tests pass a mock; nothing in tests or CI reaches the real API). */
  fetch: typeof fetch;
  /** Where DEEPSEEK_API_KEY is read from, at call time. */
  env: EnvSource;
};

class AiTimeoutError extends Error {}

async function withTimeout<R>(ms: number, run: (signal: AbortSignal) => Promise<R>): Promise<R> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AiTimeoutError());
    }, ms);
  });
  try {
    // The race also covers an HTTP layer that ignores the abort signal.
    return await Promise.race([run(controller.signal), timeout]);
  } catch (err) {
    if (controller.signal.aborted) throw new AiTimeoutError();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveDeps(partial: Partial<AiDeps>): Promise<AiDeps> {
  let { getSession, log, usage, cache } = partial;
  if (!getSession || !log || !usage || !cache) {
    // Loaded on demand so this module does not pull in next/headers unless it needs the real session.
    const [{ createServerSupabaseClient }, { supabaseAiDeps }] = await Promise.all([
      import("../supabase/server"),
      import("./supabase-deps"),
    ]);
    const fromSupabase = supabaseAiDeps(await createServerSupabaseClient());
    getSession ??= fromSupabase.getSession;
    log ??= fromSupabase.log;
    usage ??= fromSupabase.usage;
    cache ??= fromSupabase.cache;
  }
  return {
    getSession,
    log,
    usage,
    cache,
    now: partial.now ?? (() => new Date()),
    fetch: partial.fetch ?? globalThis.fetch,
    env: partial.env ?? process.env,
  };
}

async function safeLog(deps: AiDeps, entry: AiCallLogEntry): Promise<void> {
  try {
    await deps.log(entry);
  } catch {
    // The call result matters more than its log row; report the failure without details.
    console.error(`ai_calls: could not write the log row (kind=${entry.kind}, outcome=${entry.outcome})`);
  }
}

/** A failing cache read is a miss: the call goes ahead. */
async function safeCacheRead(deps: AiDeps, ref: CacheRef): Promise<CachedOutput | null> {
  try {
    return await deps.cache.read(ref, deps.now());
  } catch {
    console.error(`ai_cache: read failed (kind=${ref.kind})`);
    return null;
  }
}

/** A failing cache write loses only the saving, never the answer. */
async function safeCacheWrite(deps: AiDeps, ref: CacheRef, value: CachedOutput): Promise<void> {
  try {
    const expiresAt = new Date(deps.now().getTime() + AI_CACHE_TTL_MS[ref.kind]);
    await deps.cache.write(ref, value, expiresAt);
  } catch {
    console.error(`ai_cache: write failed (kind=${ref.kind})`);
  }
}

export async function runAiCall<T>(request: AiRequest<T>, partialDeps: Partial<AiDeps> = {}): Promise<AiResult<T>> {
  const fallback = (outcome: Exclude<AiResult<T>["outcome"], "ok">): AiResult<T> => ({
    ok: false,
    outcome,
    data: request.fallback,
  });

  let deps: AiDeps;
  let identity: PromptIdentity | null;
  try {
    deps = await resolveDeps(partialDeps);
    identity = await deps.getSession();
  } catch {
    identity = null;
  }
  if (!identity) return fallback("unauthenticated");
  const userId = identity.userId;
  const logEntry = (entry: Omit<AiCallLogEntry, "userId" | "kind">) =>
    safeLog(deps, { userId, kind: request.kind, ...entry });

  // Cache first (AC-08-06): a hit costs nothing, so it is served even when the user is over a rate limit.
  let ref: CacheRef | null = null;
  if (request.cache) {
    const keyHash = cacheKeyHash({ kind: request.kind, instructions: request.instructions, key: request.cache.key });
    ref = cacheRef(request.kind, userId, keyHash);
    const hitStarted = Date.now();
    const hit = await safeCacheRead(deps!, ref);
    // Checked again on read: a row that no longer matches the schema is a miss, never partial output.
    if (hit && matchesSchema(request.schema, hit.output)) {
      await logEntry({
        outcome: "ok",
        latencyMs: Math.max(0, Date.now() - hitStarted),
        model: hit.model,
        tokensIn: null,
        tokensOut: null,
        cached: true,
      });
      return { ok: true, outcome: "ok", data: hit.output };
    }
  }

  // Per-user rate limit (AC-08-02): counted from this user's own calls only.
  let limit: "ok" | "rate_limited";
  try {
    limit = await checkRateLimit(deps!.usage, userId, request.kind, deps!.now());
  } catch {
    // Fail closed: without a count there is no call (the cost cap matters more than one answer).
    console.warn(`ai_call refused: kind=${request.kind} usage count unavailable`);
    return fallback("error");
  }
  if (limit === "rate_limited") {
    await logEntry({
      outcome: "rate_limited",
      latencyMs: 0,
      model: AI_MODEL_ID,
      tokensIn: null,
      tokensOut: null,
      cached: false,
    });
    console.warn(`ai_call refused: kind=${request.kind} outcome=rate_limited`);
    return fallback("rate_limited");
  }

  const started = Date.now();
  let outcome: Exclude<AiOutcome, "banned_term" | "rate_limited">;
  let completion: CompletionResult | undefined;
  let data: T | undefined;
  try {
    const messages = buildPrompt(request, identity);
    const apiKey = deps!.env[DEEPSEEK_API_KEY_VAR]?.trim();
    if (!apiKey) throw new AiCallError("error", "API key not configured");

    completion = await withTimeout(AI_TIMEOUT_MS[request.kind], (signal) =>
      requestJsonCompletion({
        apiKey,
        messages,
        maxTokens: AI_MAX_TOKENS[request.kind],
        signal,
        fetch: deps.fetch,
      }),
    );
    if (matchesSchema(request.schema, completion.output)) {
      data = completion.output;
      outcome = "ok";
    } else {
      outcome = "invalid";
    }
  } catch (err) {
    if (err instanceof AiTimeoutError) outcome = "timeout";
    else if (err instanceof AiCallError) outcome = err.outcome;
    else outcome = "error";
  }
  const latencyMs = Math.max(0, Date.now() - started);
  const model = completion?.model ?? AI_MODEL_ID;

  if (outcome === "ok" && ref) await safeCacheWrite(deps!, ref, { output: data, model });

  await logEntry({
    outcome,
    latencyMs,
    model,
    tokensIn: completion?.tokensIn ?? null,
    tokensOut: completion?.tokensOut ?? null,
    cached: false,
  });

  if (outcome === "ok") return { ok: true, outcome: "ok", data: data as T };
  console.warn(`ai_call failed: kind=${request.kind} outcome=${outcome}`);
  return fallback(outcome);
}
