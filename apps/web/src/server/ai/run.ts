import "server-only";

import type { EnvSource } from "../../lib/supabase-browser";
import { AI_MAX_TOKENS, AI_MODEL_ID, AI_TIMEOUT_MS, DEEPSEEK_API_KEY_VAR, type AiKind, type AiOutcome } from "./config";
import { AiCallError, requestJsonCompletion, type CompletionResult } from "./deepseek";
import { buildPrompt, type PromptContext, type PromptIdentity } from "./prompt";
import { matchesSchema, type OutputSchema } from "./schema";

/**
 * The one entry point every AI feature uses (feature 08: AC-08-01, -03, -04, -05):
 *   session check → prompt from allowed fields → DeepSeek call with the kind's time limit → JSON Schema check →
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
};

export type AiResult<T> =
  | { ok: true; outcome: "ok"; data: T }
  | { ok: false; outcome: Exclude<AiOutcome, "ok" | "banned_term" | "rate_limited"> | "unauthenticated"; data: T };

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
};

export type AiDeps = {
  /** The signed-in user, or null when signed out. */
  getSession: () => Promise<PromptIdentity | null>;
  /** Writes one `ai_calls` row. */
  log: (entry: AiCallLogEntry) => Promise<void>;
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
  let { getSession, log } = partial;
  if (!getSession || !log) {
    // Loaded on demand so this module does not pull in next/headers unless it needs the real session.
    const [{ createServerSupabaseClient }, { supabaseAiDeps }] = await Promise.all([
      import("../supabase/server"),
      import("./supabase-deps"),
    ]);
    const fromSupabase = supabaseAiDeps(await createServerSupabaseClient());
    getSession ??= fromSupabase.getSession;
    log ??= fromSupabase.log;
  }
  return {
    getSession,
    log,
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

  await safeLog(deps!, {
    userId: identity.userId,
    kind: request.kind,
    outcome,
    latencyMs: Math.max(0, Date.now() - started),
    model: completion?.model ?? AI_MODEL_ID,
    tokensIn: completion?.tokensIn ?? null,
    tokensOut: completion?.tokensOut ?? null,
    cached: false,
  });

  if (outcome === "ok") return { ok: true, outcome: "ok", data: data as T };
  console.warn(`ai_call failed: kind=${request.kind} outcome=${outcome}`);
  return fallback(outcome);
}
