import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { AI_MODEL_ID, AI_TIMEOUT_MS, DEEPSEEK_BASE_URL } from "./config";
import { runAiCall, type AiCallLogEntry, type AiDeps, type AiRequest } from "./run";

// A fake key with a recognisable shape. Assertions below check it never leaves the HTTP request header.
const FAKE_KEY = "sk-FAKEfakeFAKEfakeTEST0000000000";
const USER_ID = "00000000-0000-4000-a000-00000000000a";
const EMAIL = "someone@flavor-hunter.test";
const SECRET_PROMPT_FACT = "Hand-pulled noodles from Lanzhou";

type Reason = { reason: string };

const request: AiRequest<Reason> = {
  kind: "reasons",
  instructions: "Write one reason for the dish.",
  context: { dishes: [{ name: "Lamian", description: SECRET_PROMPT_FACT }], hungerLevel: "Hungry" },
  schema: {
    type: "object",
    properties: { reason: { type: "string", minLength: 1 } },
    required: ["reason"],
    additionalProperties: false,
  },
  fallback: { reason: "Template reason." },
};

/** A DeepSeek chat-completions response body. */
function completion(content: string | null, extra: Record<string, unknown> = {}) {
  return {
    id: "cmpl-test",
    model: "deepseek-flash",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
    ...extra,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let logs: AiCallLogEntry[];
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function deps(overrides: Partial<AiDeps> = {}): Partial<AiDeps> {
  return {
    getSession: async () => ({ userId: USER_ID, email: EMAIL, displayName: "Mei Lin" }),
    log: async (entry) => {
      logs.push(entry);
    },
    // No earlier calls and no cache: rate limits and the cache are tested in limits.test.ts and cache.test.ts.
    usage: { countedCalls: async () => [] },
    cache: { read: async () => null, write: async () => {} },
    fetch: fetchMock,
    env: { DEEPSEEK_API_KEY: FAKE_KEY },
    ...overrides,
  };
}

/** Everything that leaves runAiCall except the outgoing HTTP request: result, log rows, console output. */
function everythingVisible(result: unknown, consoleSpies: ReturnType<typeof vi.spyOn>[]): string {
  return JSON.stringify([result, logs, consoleSpies.map((s) => s.mock.calls)]);
}

let consoleSpies: ReturnType<typeof vi.spyOn>[];

beforeEach(() => {
  logs = [];
  fetchMock = vi.fn<typeof fetch>();
  consoleSpies = [
    vi.spyOn(console, "error").mockImplementation(() => {}),
    vi.spyOn(console, "warn").mockImplementation(() => {}),
    vi.spyOn(console, "log").mockImplementation(() => {}),
  ];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("config", () => {
  it("pins the DeepSeek model id and base URL", () => {
    expect(AI_MODEL_ID).toBe("deepseek-flash");
    expect(DEEPSEEK_BASE_URL).toBe("https://api.deepseek.com");
  });

  it("sets the per-kind timeouts from AC-08-03", () => {
    expect(AI_TIMEOUT_MS).toEqual({
      reasons: 8_000,
      enrich: 10_000,
      lookup: 15_000,
      recipe: 30_000,
      recipe_revise: 30_000,
    });
  });
});

describe("runAiCall: session check (AC-08-01)", () => {
  it("makes no call and returns the fallback when nobody is signed in", async () => {
    const result = await runAiCall(request, deps({ getSession: async () => null }));
    expect(result).toEqual({ ok: false, outcome: "unauthenticated", data: request.fallback });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it("treats a failing session check as signed out: no call, fallback", async () => {
    const result = await runAiCall(
      request,
      deps({
        getSession: async () => {
          throw new Error("auth service down");
        },
      }),
    );
    expect(result).toEqual({ ok: false, outcome: "unauthenticated", data: request.fallback });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("runAiCall: the request to DeepSeek", () => {
  it("posts a JSON-mode, non-thinking chat completion with the pinned model and a bearer key", async () => {
    fetchMock.mockResolvedValue(jsonResponse(completion('{"reason":"Silky noodles."}')));
    await runAiCall(request, deps());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.deepseek.com/chat/completions");
    expect(init?.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization") === `Bearer ${FAKE_KEY}`).toBe(true);
    expect(headers.get("content-type")).toBe("application/json");
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: "deepseek-flash",
      response_format: { type: "json_object" },
      thinking: { type: "disabled" },
      stream: false,
    });
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
  });

  it("never puts the user's id or email in the request body (AC-08-04)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(completion('{"reason":"Silky noodles."}')));
    await runAiCall(request, deps());
    const body = String(fetchMock.mock.calls[0][1]?.body);
    expect(body).not.toContain(USER_ID);
    expect(body).not.toContain(EMAIL);
  });
});

describe("runAiCall: success", () => {
  it("returns schema-valid output and logs kind, latency, outcome, model and tokens", async () => {
    fetchMock.mockResolvedValue(jsonResponse(completion('{"reason":"Silky noodles."}')));
    const result = await runAiCall(request, deps());

    expect(result).toEqual({ ok: true, outcome: "ok", data: { reason: "Silky noodles." } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      userId: USER_ID,
      kind: "reasons",
      outcome: "ok",
      model: "deepseek-flash",
      tokensIn: 120,
      tokensOut: 30,
      cached: false,
    });
    expect(logs[0].latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("logs the model id DeepSeek reports when it differs from the alias", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(completion('{"reason":"Silky noodles."}', { model: "deepseek-flash-1214" })),
    );
    await runAiCall(request, deps());
    expect(logs[0].model).toBe("deepseek-flash-1214");
  });
});

describe("runAiCall: timeouts (AC-08-03)", () => {
  /** A fetch that only settles when its abort signal fires, like a real slow request. */
  function hangingFetch(): typeof fetch {
    return (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      });
  }

  it.each(Object.entries(AI_TIMEOUT_MS))(
    "%s: falls back and logs timeout after its own limit",
    async (kind, limitMs) => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(hangingFetch());
      let settled = false;
      const pending = runAiCall({ ...request, kind: kind as AiRequest<Reason>["kind"] }, deps()).then((r) => {
        settled = true;
        return r;
      });

      await vi.advanceTimersByTimeAsync(limitMs - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;

      expect(result).toEqual({ ok: false, outcome: "timeout", data: request.fallback });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ kind, outcome: "timeout", model: "deepseek-flash" });
      expect(logs[0].latencyMs).toBe(limitMs);
    },
  );

  it("times out even if the HTTP layer ignores the abort signal", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const pending = runAiCall(request, deps());
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS.reasons);
    expect(await pending).toMatchObject({ ok: false, outcome: "timeout" });
  });

  it("counts a timeout while reading the response body as a timeout", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (_url, init) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () =>
            controller.error(new DOMException("The operation was aborted.", "AbortError")),
          );
        },
      });
      return new Response(body, { status: 200 });
    });
    const pending = runAiCall(request, deps());
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS.reasons);
    expect(await pending).toMatchObject({ ok: false, outcome: "timeout" });
  });
});

describe("runAiCall: output validation (AC-08-05)", () => {
  it.each([
    ["content that is not JSON", completion("Silky noodles, you will love them.")],
    ["truncated JSON", completion('{"reason":"Silky noo')],
    ["JSON that breaks the schema (wrong field)", completion('{"text":"Silky noodles."}')],
    ["JSON that breaks the schema (extra field)", completion('{"reason":"Silky.","score":0.9}')],
    ["JSON that breaks the schema (empty string)", completion('{"reason":""}')],
    ["a JSON array instead of an object", completion('[{"reason":"Silky."}]')],
    ["empty content", completion("")],
    ["null content", completion(null)],
    ["no choices", { model: "deepseek-flash", choices: [] }],
    [
      "output cut off at max_tokens",
      {
        ...completion('{"reason":"Silky noodles."}'),
        choices: [
          { index: 0, message: { role: "assistant", content: '{"reason":"Silky noodles."}' }, finish_reason: "length" },
        ],
      },
    ],
  ])("treats %s as invalid: fallback, never partial text", async (_label, body) => {
    fetchMock.mockResolvedValue(jsonResponse(body));
    const result = await runAiCall(request, deps());
    expect(result).toEqual({ ok: false, outcome: "invalid", data: request.fallback });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ outcome: "invalid", kind: "reasons" });
  });

  it("treats a response body that is not JSON at all as invalid", async () => {
    fetchMock.mockResolvedValue(new Response("<html>oops</html>", { status: 200 }));
    const result = await runAiCall(request, deps());
    expect(result).toMatchObject({ ok: false, outcome: "invalid" });
  });
});

describe("runAiCall: errors (AC-08-03)", () => {
  it.each([
    ["HTTP 500", () => Promise.resolve(jsonResponse({ error: { message: "server error" } }, 500))],
    ["HTTP 401", () => Promise.resolve(jsonResponse({ error: { message: "Authentication Fails" } }, 401))],
    ["HTTP 429", () => Promise.resolve(jsonResponse({ error: { message: "Rate limit" } }, 429))],
    ["a network failure", () => Promise.reject(new TypeError("fetch failed"))],
  ])("falls back and logs error on %s", async (_label, impl) => {
    fetchMock.mockImplementation(impl);
    const result = await runAiCall(request, deps());
    expect(result).toEqual({ ok: false, outcome: "error", data: request.fallback });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ outcome: "error", kind: "reasons", model: "deepseek-flash" });
  });

  it("falls back, logs error and makes no call when DEEPSEEK_API_KEY is missing", async () => {
    const result = await runAiCall(request, deps({ env: {} }));
    expect(result).toEqual({ ok: false, outcome: "error", data: request.fallback });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logs[0]).toMatchObject({ outcome: "error" });
  });

  it("falls back, logs error and makes no call when the prompt holds personal data", async () => {
    const leaky = { ...request, context: { favourites: [EMAIL] } };
    const result = await runAiCall(leaky, deps());
    expect(result).toEqual({ ok: false, outcome: "error", data: request.fallback });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logs[0]).toMatchObject({ outcome: "error" });
  });

  it("still returns the fallback when writing the call log fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const result = await runAiCall(
      request,
      deps({
        log: async () => {
          throw new Error("database unavailable");
        },
      }),
    );
    expect(result).toEqual({ ok: false, outcome: "error", data: request.fallback });
  });

  it("still returns the output when writing the call log fails", async () => {
    fetchMock.mockResolvedValue(jsonResponse(completion('{"reason":"Silky noodles."}')));
    const result = await runAiCall(
      request,
      deps({
        log: async () => {
          throw new Error("database unavailable");
        },
      }),
    );
    expect(result).toMatchObject({ ok: true, outcome: "ok" });
  });
});

describe("runAiCall: nothing sensitive leaves the server module", () => {
  const failures: [string, () => Promise<Response>][] = [
    [
      "an error with a stack trace",
      () => {
        const err = new Error(`boom with ${FAKE_KEY} inside`);
        err.stack = `Error: boom\n    at secretFunction (/srv/app/server/ai/run.ts:1:1)`;
        return Promise.reject(err);
      },
    ],
    [
      "a provider error body that echoes the key and the prompt",
      () =>
        Promise.resolve(
          jsonResponse({ error: { message: `bad key ${FAKE_KEY} for prompt ${SECRET_PROMPT_FACT}` } }, 400),
        ),
    ],
    [
      "model output that echoes the prompt but breaks the schema",
      () => Promise.resolve(jsonResponse(completion(JSON.stringify({ echo: SECRET_PROMPT_FACT })))),
    ],
  ];

  it.each(failures)(
    "no stack trace, key or prompt text in the result, the log or the console after %s",
    async (_label, impl) => {
      fetchMock.mockImplementation(impl);
      const result = await runAiCall(request, deps());
      expect(result.ok).toBe(false);

      const visible = everythingVisible(result, consoleSpies);
      // Booleans, not toContain: a failing toContain would print the key in the test output.
      expect(visible.includes(FAKE_KEY), "key leaked").toBe(false);
      expect(visible.includes(SECRET_PROMPT_FACT), "prompt text leaked").toBe(false);
      expect(visible.includes("secretFunction"), "stack trace leaked").toBe(false);
      expect(visible.includes("    at "), "stack trace leaked").toBe(false);
    },
  );

  it("the result has only ok, outcome and data", async () => {
    fetchMock.mockRejectedValue(new Error("boom"));
    const result = await runAiCall(request, deps());
    expect(Object.keys(result).sort()).toEqual(["data", "ok", "outcome"]);
  });
});
