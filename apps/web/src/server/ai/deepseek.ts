import "server-only";

import { AI_MODEL_ID, DEEPSEEK_BASE_URL } from "./config";
import type { ChatMessage } from "./prompt";

/**
 * Minimal DeepSeek chat-completions client (OpenAI-compatible API, plain fetch: no SDK dependency). JSON mode,
 * non-thinking, no streaming, the same settings the #21 study checked against DeepSeek's docs on 2026-12-18.
 *
 * Errors carry a category and, for HTTP errors, the status code only: never the key, the request, the response
 * body or the provider's message (which may echo either).
 */

export type CompletionResult = {
  /** Parsed JSON object the model produced (not yet checked against the output schema). */
  output: unknown;
  /** Model id the API reports; falls back to the pinned id. */
  model: string;
  tokensIn: number | null;
  tokensOut: number | null;
};

/** `invalid`: the response or the model output cannot be used. `error`: the request failed. */
export class AiCallError extends Error {
  constructor(
    readonly outcome: "invalid" | "error",
    readonly detail: string,
  ) {
    super(`DeepSeek call failed: ${outcome} (${detail})`);
    this.name = "AiCallError";
  }
}

type ChatCompletion = {
  model?: unknown;
  choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
};

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

export async function requestJsonCompletion(args: {
  apiKey: string;
  messages: ChatMessage[];
  maxTokens: number;
  signal: AbortSignal;
  fetch: typeof fetch;
}): Promise<CompletionResult> {
  const response = await args.fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${args.apiKey}` },
    body: JSON.stringify({
      model: AI_MODEL_ID,
      messages: args.messages,
      response_format: { type: "json_object" },
      thinking: { type: "disabled" },
      max_tokens: args.maxTokens,
      stream: false,
    }),
    signal: args.signal,
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new AiCallError("error", `HTTP ${response.status}`);
  }

  const text = await response.text();
  let body: ChatCompletion;
  try {
    body = JSON.parse(text) as ChatCompletion;
  } catch {
    throw new AiCallError("invalid", "response body is not JSON");
  }

  const choice = Array.isArray(body?.choices) ? body.choices[0] : undefined;
  if (!choice) throw new AiCallError("invalid", "no choices");
  // "length" = cut off at max_tokens; anything other than "stop" means the output is not complete.
  if (choice.finish_reason !== "stop") throw new AiCallError("invalid", "output not complete");
  const content = choice.message?.content;
  if (typeof content !== "string" || content.trim() === "") throw new AiCallError("invalid", "empty output");

  let output: unknown;
  try {
    output = JSON.parse(content);
  } catch {
    throw new AiCallError("invalid", "output is not JSON");
  }

  return {
    output,
    model: typeof body.model === "string" && body.model.trim() !== "" ? body.model : AI_MODEL_ID,
    tokensIn: count(body.usage?.prompt_tokens),
    tokensOut: count(body.usage?.completion_tokens),
  };
}
