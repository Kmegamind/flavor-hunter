/**
 * Issue #76, AC-08-02: per-user AI rate limits. Defaults: 60 reason batches, 20 recipes, 10 lookups per day and
 * 10 calls per minute overall; over the limit the call returns `rate_limited`, and other users are unaffected.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { AI_RATE_LIMITS, type AiKind } from "./config";
import { checkRateLimit, isOverLimit, type AiUsageStore, type CountedCall } from "./limits";
import { runAiCall, type AiCallLogEntry, type AiDeps, type AiRequest } from "./run";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const USER_A = "00000000-0000-4000-a000-00000000000a";
const USER_B = "00000000-0000-4000-a000-00000000000b";

/** `n` calls of `kind`, `ageMs` before NOW. */
function calls(n: number, kind: AiKind, ageMs: number): CountedCall[] {
  return Array.from({ length: n }, () => ({ kind, createdAt: new Date(NOW.getTime() - ageMs) }));
}

const HOUR = 60 * 60 * 1000;

describe("default limits (AC-08-02)", () => {
  it("are 60 reason batches, 20 recipes, 10 lookups per day and 10 calls per minute", () => {
    expect(AI_RATE_LIMITS).toEqual({ perMinute: 10, perDay: { reasons: 60, recipes: 20, lookups: 10 } });
  });
});

describe("isOverLimit", () => {
  it("allows a first call", () => {
    expect(isOverLimit("lookup", [], NOW)).toBe(false);
  });

  it.each([
    ["reasons", 60],
    ["lookup", 10],
  ] as const)("%s: allows call number %i of the day and refuses the next", (kind, limit) => {
    // Spread over the day so the per-minute limit is not what trips.
    const spread = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ kind, createdAt: new Date(NOW.getTime() - (i + 1) * 5 * 60_000) }));
    expect(isOverLimit(kind, spread(limit - 1), NOW)).toBe(false);
    expect(isOverLimit(kind, spread(limit), NOW)).toBe(true);
  });

  it("counts recipes and revised recipes together against the 20 recipes a day", () => {
    const history = [...calls(12, "recipe", 3 * HOUR), ...calls(8, "recipe_revise", 2 * HOUR)];
    expect(isOverLimit("recipe", history, NOW)).toBe(true);
    expect(isOverLimit("recipe_revise", history, NOW)).toBe(true);
    expect(isOverLimit("recipe", history.slice(1), NOW)).toBe(false);
  });

  it("keeps the daily groups apart: 10 lookups do not stop reasons", () => {
    const history = calls(10, "lookup", 3 * HOUR);
    expect(isOverLimit("lookup", history, NOW)).toBe(true);
    expect(isOverLimit("reasons", history, NOW)).toBe(false);
  });

  it("forgets calls older than a day (rolling 24 hours)", () => {
    expect(isOverLimit("lookup", calls(10, "lookup", 24 * HOUR + 1), NOW)).toBe(false);
    expect(isOverLimit("lookup", calls(10, "lookup", 24 * HOUR - 1000), NOW)).toBe(true);
  });

  it("refuses the 11th call of any kinds within one minute", () => {
    const burst = [...calls(5, "enrich", 10_000), ...calls(3, "reasons", 20_000), ...calls(2, "lookup", 30_000)];
    expect(isOverLimit("enrich", burst.slice(1), NOW)).toBe(false);
    expect(isOverLimit("enrich", burst, NOW)).toBe(true);
    expect(isOverLimit("recipe", burst, NOW)).toBe(true);
  });

  it("forgets the per-minute burst after a minute", () => {
    expect(isOverLimit("enrich", calls(10, "enrich", 60_001), NOW)).toBe(false);
  });

  it("has no daily limit for enrichment, only the per-minute one", () => {
    const manySlow = Array.from({ length: 200 }, (_, i) => ({
      kind: "enrich" as const,
      createdAt: new Date(NOW.getTime() - (i + 1) * 6 * 60_000),
    }));
    expect(isOverLimit("enrich", manySlow, NOW)).toBe(false);
  });
});

describe("checkRateLimit: per user only", () => {
  function store(byUser: Record<string, CountedCall[]>): AiUsageStore & { asked: { userId: string; since: Date }[] } {
    const asked: { userId: string; since: Date }[] = [];
    return {
      asked,
      async countedCalls(userId, since) {
        asked.push({ userId, since });
        return (byUser[userId] ?? []).filter((c) => c.createdAt >= since);
      },
    };
  }

  it("limits the user who used up the quota and not another user", async () => {
    const s = store({ [USER_A]: calls(10, "lookup", HOUR) });
    expect(await checkRateLimit(s, USER_A, "lookup", NOW)).toBe("rate_limited");
    expect(await checkRateLimit(s, USER_B, "lookup", NOW)).toBe("ok");
  });

  it("asks the store for the caller's own calls of the last 24 hours", async () => {
    const s = store({});
    await checkRateLimit(s, USER_B, "reasons", NOW);
    expect(s.asked).toEqual([{ userId: USER_B, since: new Date(NOW.getTime() - 24 * HOUR) }]);
  });
});

describe("runAiCall over the limit (AC-08-02)", () => {
  type Out = { text: string };
  const request: AiRequest<Out> = {
    kind: "lookup",
    instructions: "Identify the dish.",
    context: { favourites: ["oyakodon"] },
    schema: {
      type: "object",
      properties: { text: { type: "string", minLength: 1 } },
      required: ["text"],
      additionalProperties: false,
    },
    fallback: { text: "Try again later" },
  };

  function setup(history: Record<string, CountedCall[]>) {
    const logs: AiCallLogEntry[] = [];
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            model: "deepseek-flash",
            choices: [
              { index: 0, message: { role: "assistant", content: '{"text":"Oyakodon"}' }, finish_reason: "stop" },
            ],
          }),
          { status: 200 },
        ),
    );
    const deps = (userId: string): Partial<AiDeps> => ({
      getSession: async () => ({ userId, email: null, displayName: null }),
      log: async (entry) => {
        logs.push(entry);
      },
      usage: { countedCalls: async (id, since) => (history[id] ?? []).filter((c) => c.createdAt >= since) },
      cache: { read: async () => null, write: async () => {} },
      now: () => NOW,
      fetch: fetchMock,
      env: { DEEPSEEK_API_KEY: "sk-FAKEfakeFAKEfakeTEST0000000000" },
    });
    return { logs, fetchMock, deps };
  }

  it("returns rate_limited with the fallback, makes no call and logs the refusal", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logs, fetchMock, deps } = setup({ [USER_A]: calls(10, "lookup", HOUR) });
    const result = await runAiCall(request, deps(USER_A));
    expect(result).toEqual({ ok: false, outcome: "rate_limited", data: request.fallback });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({ userId: USER_A, kind: "lookup", outcome: "rate_limited", cached: false }),
    ]);
  });

  it("leaves another user unaffected", async () => {
    const { fetchMock, deps } = setup({ [USER_A]: calls(10, "lookup", HOUR) });
    const result = await runAiCall(request, deps(USER_B));
    expect(result).toEqual({ ok: true, outcome: "ok", data: { text: "Oyakodon" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("makes no call when the usage count cannot be read (fails closed)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fetchMock, deps } = setup({});
    const broken: Partial<AiDeps> = {
      ...deps(USER_A),
      usage: {
        countedCalls: async () => {
          throw new Error("database unavailable");
        },
      },
    };
    const result = await runAiCall(request, broken);
    expect(result).toEqual({ ok: false, outcome: "error", data: request.fallback });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
