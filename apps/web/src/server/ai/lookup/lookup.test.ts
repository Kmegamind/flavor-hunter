/**
 * Issue #53: POST /api/lookup, the AI dish lookup for favourites (AC-08-07, AC-08-08, AC-08-09, AC-07-20).
 * The AI call is mocked: nothing here reaches DeepSeek.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { FLAVOUR_DIMENSIONS } from "../../../engine/types";
import type { AiCallLogEntry, AiRequest, AiResult } from "../run";
import { matchesSchema } from "../schema";
import { placeIndex } from "../../places/places";
import type { CustomDish, CustomDishInput } from "../../repos/onboarding";
import { buildDishIndex } from "../../search/dishes";
import {
  LOOKUP_SCHEMA,
  MAX_CANDIDATES,
  MAX_LOOKUP_TEXT,
  lookupResponse,
  withAiCallEvent,
  type LookupDeps,
  type LookupOutput,
  type LlmDish,
} from "./lookup";

const USER = "00000000-0000-4000-a000-00000000000a";
const CUSTOM_ID = "11111111-1111-4111-8111-111111111111";

const PLACES = placeIndex([{ iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] }]);
const DISHES = buildDishIndex(
  [{ dish_id: "EA-JP-001", canonical_name: "Ramen", variant_label: null, country_code: "JP" }],
  [],
);

const flavour = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d, i) => [d, (i % 5) / 5])) as LlmDish["flavour"];

const LLM_DISH: LlmDish = {
  name: "Oyakodon",
  native_name: "\u89aa\u5b50\u4e3c" /* oyakodon, escaped: committed text is English-only */,
  native_language: "ja",
  country_code: "JP",
  description: "Soy-braised minced pork belly spooned over rice.",
  ingredients: {
    base: [{ ingredient: "Soy sauce", prominence: 0.6, drives: ["salty", "umami"], optional: false }],
    body: [{ ingredient: "pork belly", prominence: 0.9, drives: ["richness"], optional: false }],
    accent: [{ ingredient: "pickled radish", prominence: 0.2, drives: ["sour_ferment"], optional: true }],
  },
  flavour,
};

const found: LookupOutput = { status: "found", dish: LLM_DISH, candidates: [] };

function candidate(n: number) {
  return { name: `Candidate ${n}`, native_name: null, country_code: "JP", description: `Dish number ${n}.` };
}

let ai: ReturnType<typeof vi.fn<LookupDeps["ai"]>>;
let saved: CustomDishInput[];
let events: { name: string; props: Record<string, unknown> }[];

function aiReturns(data: LookupOutput): void {
  ai.mockResolvedValue({ ok: true, outcome: "ok", data });
}

function deps(over: Partial<LookupDeps> = {}): LookupDeps {
  return {
    userId: async () => USER,
    homes: async () => ["JP"],
    dishIndex: async () => DISHES,
    places: async () => PLACES,
    ai,
    saveCustomDish: async (_userId, input) => {
      saved.push(input);
      return { ...input, id: CUSTOM_ID, source: "llm_lookup", createdAt: "2026-12-18T10:00:00.000Z" } as CustomDish;
    },
    logEvent: async (_userId, name, props) => {
      events.push({ name, props });
    },
    ...over,
  };
}

const post = (body: unknown) =>
  new Request("http://localhost/api/lookup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

beforeEach(() => {
  ai = vi.fn<LookupDeps["ai"]>();
  saved = [];
  events = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("request checks", () => {
  it("refuses a signed-out caller without calling the AI", async () => {
    const res = await lookupResponse(post({ text: "oyakodon" }), deps({ userId: async () => null }));
    expect(res.status).toBe(401);
    expect(ai).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "{"],
    ["no text", {}],
    ["text not a string", { text: 3 }],
    ["text too short", { text: " a " }],
    ["text too long", { text: "x".repeat(MAX_LOOKUP_TEXT + 1) }],
    ["a pick without a name", { text: "rice", pick: { countryCode: "JP" } }],
    ["a pick with a bad country code", { text: "rice", pick: { name: "Oyakodon", countryCode: "Japan" } }],
  ])("answers 400 for %s", async (_label, body) => {
    const res = await lookupResponse(post(body), deps());
    expect(res.status).toBe(400);
    expect(ai).not.toHaveBeenCalled();
  });
});

describe("catalog first (AC-08-07)", () => {
  it("a confident catalog match skips the LLM and stores nothing", async () => {
    const res = await lookupResponse(post({ text: "ramen" }), deps());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      outcome: "catalog",
      results: [
        {
          dishId: "EA-JP-001",
          name: "Ramen",
          variantLabel: null,
          place: { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
          tier: "exact",
        },
      ],
    });
    expect(ai).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it("a type-ahead (partial) match is not confident, so the LLM is asked", async () => {
    aiReturns({ status: "not_found", dish: null, candidates: [] });
    await lookupResponse(post({ text: "rame" }), deps());
    expect(ai).toHaveBeenCalledOnce();
  });
});

describe("found (AC-08-08)", () => {
  it("asks the LLM with only the typed text and the user's homes, as a lookup call", async () => {
    aiReturns(found);
    await lookupResponse(post({ text: "  oyakodon  " }), deps());
    const request = ai.mock.calls[0][0] as AiRequest<LookupOutput>;
    expect(request.kind).toBe("lookup");
    expect(request.context).toEqual({ favourites: ["oyakodon"], homePlaces: ["JP"] });
    expect(JSON.stringify(request.context)).not.toContain(USER);
    expect(request.schema).toBe(LOOKUP_SCHEMA);
  });

  it("stores a user-only provisional dish with the 17-dim estimate and ingredients by tier", async () => {
    aiReturns(found);
    const res = await lookupResponse(post({ text: "oyakodon" }), deps());
    expect(saved).toHaveLength(1);
    const input = saved[0];
    expect(input).toEqual({
      name: "Oyakodon",
      nativeName: "\u89aa\u5b50\u4e3c",
      nativeLanguage: "ja",
      countryCode: "JP",
      description: "Soy-braised minced pork belly spooned over rice.",
      flavourGrammar: {
        base: [{ ingredient: "soy sauce", prominence: 0.6, drives: ["salty", "umami"] }],
        body: [{ ingredient: "pork belly", prominence: 0.9, drives: ["richness"] }],
        accent: [{ ingredient: "pickled radish", prominence: 0.2, drives: ["sour_ferment"], optional: true }],
      },
      flavour,
    });
    // No dietary status is ever stored for a custom dish: all 13 are `unknown` by definition (AC-07-20).
    expect(Object.keys(input)).not.toContain("dietary");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      outcome: "found",
      customDish: {
        id: CUSTOM_ID,
        name: "Oyakodon",
        nativeName: "\u89aa\u5b50\u4e3c",
        nativeLanguage: "ja",
        countryCode: "JP",
        description: "Soy-braised minced pork belly spooned over rice.",
        source: "llm_lookup",
      },
    });
    expect(events).toEqual([{ name: "favourite_added", props: { source: "lookup", lookup_outcome: "found" } }]);
  });

  it("drops a native name that only repeats the English name, and its language", async () => {
    aiReturns({ ...found, dish: { ...LLM_DISH, native_name: "oyakodon", native_language: "en" } });
    await lookupResponse(post({ text: "oyakodon" }), deps());
    expect(saved[0].nativeName).toBeNull();
    expect(saved[0].nativeLanguage).toBeNull();
  });

  it("treats `found` without a dish as a failed call", async () => {
    aiReturns({ status: "found", dish: null, candidates: [] });
    const res = await lookupResponse(post({ text: "oyakodon" }), deps());
    expect(await res.json()).toEqual({ outcome: "error" });
    expect(saved).toEqual([]);
    expect(events).toEqual([{ name: "favourite_added", props: { source: "lookup", lookup_outcome: "error" } }]);
  });

  it("answers error, without internals, when the custom dish cannot be stored", async () => {
    aiReturns(found);
    const res = await lookupResponse(
      post({ text: "oyakodon" }),
      deps({ saveCustomDish: async () => Promise.reject(new Error("insert failed: secret detail")) }),
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ outcome: "error" });
    expect(text).not.toContain("secret detail");
  });
});

describe("ambiguous and not found (AC-08-09)", () => {
  it("returns at most 4 candidates for Which one?, and stores nothing", async () => {
    aiReturns({ status: "ambiguous", dish: null, candidates: [1, 2, 3, 4, 5, 6].map(candidate) });
    const res = await lookupResponse(post({ text: "noodles" }), deps());
    const body = await res.json();
    expect(body.outcome).toBe("choice");
    expect(body.candidates).toHaveLength(MAX_CANDIDATES);
    expect(MAX_CANDIDATES).toBe(4);
    expect(body.candidates[0]).toEqual({
      name: "Candidate 1",
      nativeName: null,
      countryCode: "JP",
      description: "Dish number 1.",
    });
    expect(saved).toEqual([]);
    expect(events).toEqual([{ name: "favourite_added", props: { source: "lookup", lookup_outcome: "choice" } }]);
  });

  it("treats `ambiguous` without candidates as a failed call", async () => {
    aiReturns({ status: "ambiguous", dish: null, candidates: [] });
    const res = await lookupResponse(post({ text: "noodles" }), deps());
    expect(await res.json()).toEqual({ outcome: "error" });
  });

  it("returns not_found for text that is not a dish", async () => {
    aiReturns({ status: "not_found", dish: null, candidates: [] });
    const res = await lookupResponse(post({ text: "my bicycle" }), deps());
    expect(await res.json()).toEqual({ outcome: "not_found" });
    expect(saved).toEqual([]);
    expect(events).toEqual([{ name: "favourite_added", props: { source: "lookup", lookup_outcome: "not_found" } }]);
  });

  it("a picked candidate is checked against the catalog first", async () => {
    const res = await lookupResponse(
      post({ text: "noodles", pick: { name: "Ramen", countryCode: "JP" } }),
      deps(),
    );
    expect((await res.json()).outcome).toBe("catalog");
    expect(ai).not.toHaveBeenCalled();
  });

  it("a picked candidate is looked up as that exact dish and stored when found", async () => {
    aiReturns(found);
    const res = await lookupResponse(post({ text: "rice", pick: { name: "Oyakodon", countryCode: "JP" } }), deps());
    const request = ai.mock.calls[0][0] as AiRequest<LookupOutput>;
    expect(request.context).toEqual({
      favourites: ["rice"],
      homePlaces: ["JP"],
      dishes: [{ name: "Oyakodon", countryCode: "JP" }],
    });
    expect((await res.json()).outcome).toBe("found");
  });

  it("a picked candidate that comes back ambiguous again is not_found (no endless Which one?)", async () => {
    aiReturns({ status: "ambiguous", dish: null, candidates: [candidate(1), candidate(2)] });
    const res = await lookupResponse(post({ text: "rice", pick: { name: "Oyakodon", countryCode: null } }), deps());
    expect(await res.json()).toEqual({ outcome: "not_found" });
  });
});

describe("shared cache key (AC-08-06)", () => {
  const keyOf = async (body: unknown, homes = ["JP"]) => {
    ai.mockClear();
    aiReturns({ status: "not_found", dish: null, candidates: [] });
    await lookupResponse(post(body), deps({ homes: async () => homes }));
    return (ai.mock.calls[0][0] as AiRequest<LookupOutput>).cache?.key;
  };

  it("caches by the normalised text, so the same dish typed differently shares one entry", async () => {
    const a = await keyOf({ text: "  Oyakodon " });
    expect(a).toBeDefined();
    expect(await keyOf({ text: "oyakodon" })).toEqual(a);
    expect(await keyOf({ text: "katsudon" })).not.toEqual(a);
  });

  it("keeps a picked candidate and the home-place hint in the key (they change the answer)", async () => {
    const plain = await keyOf({ text: "rice" });
    expect(await keyOf({ text: "rice", pick: { name: "Oyakodon", countryCode: "JP" } })).not.toEqual(plain);
    expect(await keyOf({ text: "rice" }, ["NL"])).not.toEqual(plain);
    expect(await keyOf({ text: "rice" }, ["NL", "JP"])).toEqual(await keyOf({ text: "rice" }, ["JP", "NL"]));
  });

  it("never puts the user id in the key", async () => {
    expect(JSON.stringify(await keyOf({ text: "oyakodon" })).includes(USER)).toBe(false);
  });
});

describe("AI failures", () => {
  it.each(["timeout", "invalid", "error", "rate_limited"] as const)("a %s call answers error and logs it", async (outcome) => {
    ai.mockResolvedValue({ ok: false, outcome, data: { status: "not_found", dish: null, candidates: [] } });
    const res = await lookupResponse(post({ text: "oyakodon" }), deps());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: "error" });
    expect(events).toEqual([{ name: "favourite_added", props: { source: "lookup", lookup_outcome: "error" } }]);
  });

  it("a session the AI layer cannot verify answers 401", async () => {
    ai.mockResolvedValue({
      ok: false,
      outcome: "unauthenticated",
      data: { status: "not_found", dish: null, candidates: [] },
    } as AiResult<LookupOutput>);
    const res = await lookupResponse(post({ text: "oyakodon" }), deps());
    expect(res.status).toBe(401);
  });

  it("a failing event log does not change the answer", async () => {
    aiReturns({ status: "not_found", dish: null, candidates: [] });
    const res = await lookupResponse(
      post({ text: "my bicycle" }),
      deps({ logEvent: async () => Promise.reject(new Error("events down")) }),
    );
    expect(await res.json()).toEqual({ outcome: "not_found" });
  });
});

describe("output schema (AC-08-05)", () => {
  it("accepts a complete found answer", () => {
    expect(matchesSchema(LOOKUP_SCHEMA, found)).toBe(true);
  });

  it("accepts candidates and not_found answers", () => {
    expect(matchesSchema(LOOKUP_SCHEMA, { status: "ambiguous", dish: null, candidates: [candidate(1)] })).toBe(true);
    expect(matchesSchema(LOOKUP_SCHEMA, { status: "not_found", dish: null, candidates: [] })).toBe(true);
  });

  it("refuses an estimate missing a dimension or out of 0-1", () => {
    const missing: Partial<LlmDish["flavour"]> = { ...flavour };
    delete missing.bitter;
    expect(matchesSchema(LOOKUP_SCHEMA, { ...found, dish: { ...LLM_DISH, flavour: missing } })).toBe(false);
    expect(matchesSchema(LOOKUP_SCHEMA, { ...found, dish: { ...LLM_DISH, flavour: { ...flavour, sweet: 1.5 } } })).toBe(
      false,
    );
  });

  it("refuses dietary claims and unknown fields from the model", () => {
    const withDietary = { ...found, dish: { ...LLM_DISH, dietary: { vegan: "compatible" } } };
    expect(matchesSchema(LOOKUP_SCHEMA, withDietary)).toBe(false);
  });

  it("refuses an ingredient that drives a dimension we do not have", () => {
    const bad = {
      ...found,
      dish: {
        ...LLM_DISH,
        ingredients: { ...LLM_DISH.ingredients, base: [{ ingredient: "x", prominence: 0.5, drives: ["spicy"], optional: false }] },
      },
    };
    expect(matchesSchema(LOOKUP_SCHEMA, bad)).toBe(false);
  });
});

describe("ai_call event", () => {
  it("writes the ai_calls row and then an ai_call event with kind, latency, outcome and cached", async () => {
    const order: string[] = [];
    const log = withAiCallEvent(
      async () => {
        order.push("row");
      },
      async (_userId, name, props) => {
        order.push(name);
        events.push({ name, props });
      },
    );
    const entry: AiCallLogEntry = {
      userId: USER,
      kind: "lookup",
      outcome: "ok",
      latencyMs: 812,
      model: "deepseek-flash",
      tokensIn: 300,
      tokensOut: 400,
      cached: false,
    };
    await log(entry);
    expect(order).toEqual(["row", "ai_call"]);
    expect(events).toEqual([
      { name: "ai_call", props: { kind: "lookup", latency_ms: 812, outcome: "ok", cached: false } },
    ]);
  });

  // AC-08-29 (#374): an entry's event props are added to the event only; they cannot replace the four base props.
  it("adds an entry's event props to the event, and the row writer gets the entry as given (AC-08-29)", async () => {
    const rows: AiCallLogEntry[] = [];
    const log = withAiCallEvent(
      async (e) => {
        rows.push(e);
      },
      async (_userId, name, props) => {
        events.push({ name, props });
      },
    );
    const eventProps = { items: 3, items_failed: 1, failed_checks: { "item.missing": 1 }, outcome: "spoofed", cached: true };
    await log({
      userId: USER,
      kind: "enrich",
      outcome: "invalid",
      latencyMs: 90,
      model: "deepseek-flash",
      tokensIn: 1,
      tokensOut: 2,
      cached: false,
      eventProps,
    });
    expect(events).toEqual([
      {
        name: "ai_call",
        props: { kind: "enrich", latency_ms: 90, outcome: "invalid", cached: false, items: 3, items_failed: 1, failed_checks: { "item.missing": 1 } },
      },
    ]);
    expect(rows).toHaveLength(1);
  });
});
