/**
 * Issue #76, AC-08-06: results that do not depend on the user (enrichment, lookup by normalised text) are cached
 * and shared across users; user-specific results (reasons, recipes) are cached per user and dish (and adjustment
 * set). A cache hit skips the DeepSeek call. Nothing here reaches DeepSeek: the HTTP layer is a mock.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { cacheKeyHash, cacheRef, type AiCacheStore, type CacheRef, type CachedOutput } from "./cache";
import { AI_CACHE_SCOPE, AI_CACHE_TTL_MS, AI_KINDS, type AiKind } from "./config";
import { runAiCall, type AiCallLogEntry, type AiDeps, type AiRequest } from "./run";

const USER_A = "00000000-0000-4000-a000-00000000000a";
const USER_B = "00000000-0000-4000-a000-00000000000b";
const NOW = new Date("2026-12-19T12:00:00.000Z");

describe("cacheKeyHash", () => {
  const base = { kind: "lookup" as AiKind, instructions: "Identify the dish.", key: { text: "oyakodon", homes: ["JP"] } };

  it("is a sha-256 hex digest, stable for the same input", () => {
    const h = cacheKeyHash(base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheKeyHash({ ...base })).toBe(h);
  });

  it("does not depend on the order of object keys", () => {
    expect(cacheKeyHash({ ...base, key: { homes: ["JP"], text: "oyakodon" } })).toBe(cacheKeyHash(base));
  });

  it.each([
    ["the kind", { ...base, kind: "enrich" as AiKind }],
    ["the instructions (prompt version)", { ...base, instructions: "Identify the dish. v2" }],
    ["the key", { ...base, key: { text: "katsudon", homes: ["JP"] } }],
    ["the order of a list in the key", { ...base, key: { text: "oyakodon", homes: ["NL", "JP"] } }],
  ])("changes with %s", (_label, other) => {
    expect(cacheKeyHash(other)).not.toBe(cacheKeyHash(base));
  });

  it("does not contain the key text (only its hash is stored)", () => {
    expect(cacheKeyHash(base).includes("oyakodon")).toBe(false);
  });
});

describe("cache scope by kind (AC-08-06)", () => {
  it("shares lookup and enrichment across users, and keeps reasons and recipes per user", () => {
    expect(AI_CACHE_SCOPE).toEqual({
      lookup: "shared",
      enrich: "shared",
      reasons: "user",
      recipe: "user",
      recipe_revise: "user",
    });
  });

  it("a shared ref carries no user id; a per-user ref carries the caller's", () => {
    expect(cacheRef("lookup", USER_A, "h")).toEqual({ kind: "lookup", keyHash: "h", userId: null });
    expect(cacheRef("enrich", USER_A, "h")).toEqual({ kind: "enrich", keyHash: "h", userId: null });
    expect(cacheRef("reasons", USER_A, "h")).toEqual({ kind: "reasons", keyHash: "h", userId: USER_A });
    expect(cacheRef("recipe_revise", USER_B, "h")).toEqual({ kind: "recipe_revise", keyHash: "h", userId: USER_B });
  });

  it("has a positive time to live for every kind", () => {
    for (const kind of AI_KINDS) expect(AI_CACHE_TTL_MS[kind]).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------------------------------------ runAiCall

type Out = { text: string };
const schema: AiRequest<Out>["schema"] = {
  type: "object",
  properties: { text: { type: "string", minLength: 1 } },
  required: ["text"],
  additionalProperties: false,
};

function request(kind: AiKind, key: unknown): AiRequest<Out> {
  return {
    kind,
    instructions: `Task for ${kind}.`,
    context: { dishes: [{ name: "Oyakodon" }] },
    schema,
    fallback: { text: "Template." },
    cache: { key },
  };
}

function completion(content: string) {
  return new Response(
    JSON.stringify({
      model: "deepseek-flash",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** An in-memory cache store with the same contract as the Supabase one. */
function memoryStore(): AiCacheStore & { rows: Map<string, { value: CachedOutput; expiresAt: Date }> } {
  const rows = new Map<string, { value: CachedOutput; expiresAt: Date }>();
  const id = (ref: CacheRef) => `${ref.userId ?? "shared"}|${ref.kind}|${ref.keyHash}`;
  return {
    rows,
    async read(ref, now) {
      const row = rows.get(id(ref));
      return row && row.expiresAt > now ? row.value : null;
    },
    async write(ref, value, expiresAt) {
      rows.set(id(ref), { value, expiresAt });
    },
  };
}

let logs: AiCallLogEntry[];
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let store: ReturnType<typeof memoryStore>;
let clock: Date;

function depsFor(userId: string, over: Partial<AiDeps> = {}): Partial<AiDeps> {
  return {
    getSession: async () => ({ userId, email: null, displayName: null }),
    log: async (entry) => {
      logs.push(entry);
    },
    usage: { countedCalls: async () => [] },
    cache: store,
    now: () => clock,
    fetch: fetchMock,
    env: { DEEPSEEK_API_KEY: "sk-FAKEfakeFAKEfakeTEST0000000000" },
    ...over,
  };
}

beforeEach(() => {
  logs = [];
  store = memoryStore();
  clock = NOW;
  fetchMock = vi.fn<typeof fetch>();
  fetchMock.mockImplementation(async () => completion('{"text":"From the model."}'));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("runAiCall with a cache key", () => {
  it("stores a fresh result and serves the second call from the cache without calling the SDK", async () => {
    const first = await runAiCall(request("reasons", { dishId: "EA-JP-044/ref" }), depsFor(USER_A));
    const second = await runAiCall(request("reasons", { dishId: "EA-JP-044/ref" }), depsFor(USER_A));

    expect(first).toEqual({ ok: true, outcome: "ok", data: { text: "From the model." } });
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logs.map((l) => [l.outcome, l.cached])).toEqual([
      ["ok", false],
      ["ok", true],
    ]);
    expect(logs[1]).toMatchObject({ kind: "reasons", model: "deepseek-flash", tokensIn: null, tokensOut: null });
  });

  it("shares a lookup result across users (AC-08-06)", async () => {
    await runAiCall(request("lookup", { text: "oyakodon" }), depsFor(USER_A));
    const forB = await runAiCall(request("lookup", { text: "oyakodon" }), depsFor(USER_B));
    expect(forB).toMatchObject({ ok: true, data: { text: "From the model." } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([...store.rows.keys()].every((k) => k.startsWith("shared|"))).toBe(true);
    expect(logs[1]).toMatchObject({ userId: USER_B, cached: true });
  });

  it("does not share a reason across users (AC-08-06)", async () => {
    await runAiCall(request("reasons", { dishId: "EA-JP-044/ref" }), depsFor(USER_A));
    await runAiCall(request("reasons", { dishId: "EA-JP-044/ref" }), depsFor(USER_B));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect([...store.rows.keys()].sort()).toEqual([
      expect.stringMatching(new RegExp(`^${USER_A}\\|reasons\\|`)),
      expect.stringMatching(new RegExp(`^${USER_B}\\|reasons\\|`)),
    ]);
  });

  it("keeps recipes for different adjustment sets apart", async () => {
    await runAiCall(request("recipe", { dishId: "d1", adjustments: [] }), depsFor(USER_A));
    await runAiCall(request("recipe", { dishId: "d1", adjustments: ["quicker"] }), depsFor(USER_A));
    await runAiCall(request("recipe", { dishId: "d1", adjustments: ["quicker"] }), depsFor(USER_A));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stores the row with the kind's time to live and calls again once it expired", async () => {
    await runAiCall(request("lookup", { text: "oyakodon" }), depsFor(USER_A));
    const [row] = [...store.rows.values()];
    expect(row.expiresAt.getTime() - NOW.getTime()).toBe(AI_CACHE_TTL_MS.lookup);

    clock = new Date(NOW.getTime() + AI_CACHE_TTL_MS.lookup + 1);
    await runAiCall(request("lookup", { text: "oyakodon" }), depsFor(USER_A));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("never caches a failed call", async () => {
    fetchMock.mockImplementation(async () => completion('{"wrong":"shape"}'));
    const result = await runAiCall(request("lookup", { text: "oyakodon" }), depsFor(USER_A));
    expect(result).toMatchObject({ ok: false, outcome: "invalid" });
    expect(store.rows.size).toBe(0);
  });

  it("treats a cached row that no longer matches the schema as a miss and calls the SDK", async () => {
    await runAiCall(request("reasons", { dishId: "d1" }), depsFor(USER_A));
    for (const row of store.rows.values()) row.value = { output: { text: "" }, model: "deepseek-flash" };
    const result = await runAiCall(request("reasons", { dishId: "d1" }), depsFor(USER_A));
    expect(result).toEqual({ ok: true, outcome: "ok", data: { text: "From the model." } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("calls the SDK when reading the cache fails, and still answers when writing it fails", async () => {
    const broken: AiCacheStore = {
      read: async () => {
        throw new Error("cache down");
      },
      write: async () => {
        throw new Error("cache down");
      },
    };
    const result = await runAiCall(request("lookup", { text: "oyakodon" }), depsFor(USER_A, { cache: broken }));
    expect(result).toEqual({ ok: true, outcome: "ok", data: { text: "From the model." } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serves a cache hit even when the user is over the rate limit (a hit costs nothing)", async () => {
    await runAiCall(request("lookup", { text: "oyakodon" }), depsFor(USER_A));
    const overLimit = Array.from({ length: 10 }, () => ({ kind: "lookup" as const, createdAt: NOW }));
    const result = await runAiCall(
      request("lookup", { text: "oyakodon" }),
      depsFor(USER_B, { usage: { countedCalls: async () => overLimit } }),
    );
    expect(result).toMatchObject({ ok: true, outcome: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not touch the cache when the request has no cache key", async () => {
    const noKey: AiRequest<Out> = { ...request("lookup", { text: "oyakodon" }), cache: undefined };
    await runAiCall(noKey, depsFor(USER_A));
    await runAiCall(noKey, depsFor(USER_A));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.rows.size).toBe(0);
  });
});
