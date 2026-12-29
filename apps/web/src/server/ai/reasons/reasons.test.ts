/**
 * Issue #83: POST /api/reasons (batched AI reasons) and POST /api/reasons/report (docs/features/08-ai.md AC-08-10 to
 * AC-08-14; 02-today.md AC-02-18, AC-02-19). The AI call is mocked: nothing here reaches DeepSeek.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { snapshot } from "../../../engine/bands/test-fixtures";
import { makeDish } from "../../../engine/eligibility/test-fixtures";
import { flavour } from "../../../engine/profile/test-fixtures";
import type { Dish } from "../../../engine/types";
import { placeIndex } from "../../places/places";
import type { TodayUserContext } from "../../today/picks";
import type { AiCallLogEntry, AiRequest, AiResult } from "../run";
import { matchesSchema } from "../schema";
import {
  MAX_REASON_DISHES,
  REASONS_SCHEMA,
  buildReasons,
  reasonsResponse,
  reportResponse,
  runJudged,
  type ReasonsDeps,
  type ReasonsOutput,
} from "./reasons";

const USER = "00000000-0000-4000-a000-00000000000a";
const PLACES = placeIndex([{ iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] }]);

function dish(n: number, overrides: Partial<Dish> = {}): Dish {
  return makeDish({
    dishId: `T-${n}/ref`,
    conceptId: `T-${n}`,
    canonicalName: `Dish ${n}`,
    countryCode: "XT",
    region: `Region ${n}`,
    flavour: flavour({ fracturability: 0.9, umami: 0.8 }, 0.3),
    flavourGrammar: { base: [], body: [{ ingredient: `Ingredient ${n}`, prominence: 1, drives: [] }], accent: [] },
    ...overrides,
  });
}

const SIX = [1, 2, 3, 4, 5, 6].map((n) => dish(n));
const FAV = dish(9, { canonicalName: "Fav dish", region: "Region 1" });

/** A user past onboarding who leans toward umami. */
function seasonedContext(): TodayUserContext {
  return {
    homes: [],
    favourites: [FAV.dishId],
    profile: snapshot({ umami: { sweetSpot: 0.85 } }),
    history: { homes: [], eaten: [dish(20)], loved: [FAV], liked: [] },
    afterFirstBatch: true,
  };
}

function newUserContext(): TodayUserContext {
  return { homes: [], favourites: [], profile: snapshot(), history: { homes: [], eaten: [], loved: [], liked: [] }, afterFirstBatch: false };
}

/** A reason that passes every check for dish n under the seasoned context. */
function goodText(n: number): string {
  return n === 1
    ? `Crisp ingredient ${n} in a glossy glaze. It sits right next to the Fav dish you picked.`
    : `Crisp ingredient ${n} with a deep savory glaze. It brings the savory depth you keep coming back to.`;
}

let ai: ReturnType<typeof vi.fn<ReasonsDeps["ai"]>>;
let events: { name: string; props: Record<string, unknown> }[];
let reports: { userId: string; dishId: string; text: string }[];
let reported: { dishId: string; text: string }[];
let context: TodayUserContext;
let eligible: Dish[];

function deps(overrides: Partial<ReasonsDeps> = {}): ReasonsDeps {
  return {
    userId: async () => USER,
    eligibleDishes: async () => new Map(eligible.map((d) => [d.dishId, d])),
    userContext: async () => context,
    places: async () => PLACES,
    reported: async () => reported,
    ai,
    saveReport: async (userId, r) => {
      reports.push({ userId, ...r });
    },
    logEvent: async (_userId, name, props) => {
      events.push({ name, props });
    },
    ...overrides,
  };
}

function answer(texts: Record<string, string>): AiResult<ReasonsOutput> {
  return { ok: true, outcome: "ok", data: { reasons: Object.entries(texts).map(([ref, text]) => ({ ref, text })) } };
}

beforeEach(() => {
  events = [];
  reports = [];
  reported = [];
  context = seasonedContext();
  eligible = [...SIX, FAV];
  ai = vi.fn<ReasonsDeps["ai"]>(async () =>
    answer(Object.fromEntries(SIX.map((_, i) => [String(i + 1), goodText(i + 1)]))),
  );
});

const ids = (ds: readonly Dish[]) => ds.map((d) => d.dishId);

describe("buildReasons", () => {
  it("requests the reasons for all six picks in one call (AC-08-10)", async () => {
    const out = await buildReasons(USER, ids(SIX), deps());
    expect(ai).toHaveBeenCalledTimes(1);
    const request = ai.mock.calls[0][0] as AiRequest<ReasonsOutput>;
    expect(request.kind).toBe("reasons");
    expect(request.context.dishes).toHaveLength(6);
    expect(out.map((r) => r.dishId)).toEqual(ids(SIX));
    expect(out.every((r) => r.ai !== null)).toBe(true);
    expect(out[0].ai).toBe(goodText(1));
  });

  it("sends a template with every answer, built from the places table (AC-02-18, AC-06-12)", async () => {
    const out = await buildReasons(USER, ids(SIX), deps());
    expect(out[0].template).toBe("Crisp ingredient 1 from Testland. Picked because you like deep savory flavors.");
  });

  it("caps a batch at six dishes and drops duplicates", () => {
    expect(MAX_REASON_DISHES).toBe(6);
  });

  it("gives no reason for a dish the user's rules do not allow (eligibility entry point, AC-07-17)", async () => {
    eligible = SIX.slice(1);
    const out = await buildReasons(USER, ids(SIX), deps());
    expect(out.map((r) => r.dishId)).toEqual(ids(SIX.slice(1)));
    expect(JSON.stringify(ai.mock.calls[0][0].context)).not.toContain("Dish 1");
  });

  it("makes no call when no requested dish is eligible", async () => {
    eligible = [];
    expect(await buildReasons(USER, ids(SIX), deps())).toEqual([]);
    expect(ai).not.toHaveBeenCalled();
  });

  it("discards a reason with a banned term and keeps the template; the others still show (AC-08-12)", async () => {
    ai.mockResolvedValueOnce(answer({ "1": "Crisp ingredient 1, an exotic treat. It sits next to the Fav dish.", "2": goodText(2) }));
    const out = await buildReasons(USER, ids(SIX.slice(0, 2)), deps());
    expect(out[0].ai).toBeNull();
    expect(out[0].template).toMatch(/^Crisp ingredient 1 from Testland\./);
    expect(out[1].ai).toBe(goodText(2));
  });

  it("judges a batch with a banned term as banned_term for the ai_calls log", async () => {
    await buildReasons(USER, ids(SIX.slice(0, 2)), deps());
    const judge = ai.mock.calls[0][1];
    expect(judge({ reasons: [{ ref: "1", text: goodText(1) }, { ref: "2", text: goodText(2) }] })).toBe("ok");
    expect(judge({ reasons: [{ ref: "1", text: "Crisp ingredient 1 scored high. It sits next to the Fav dish." }] })).toBe(
      "banned_term",
    );
    expect(judge({ reasons: [{ ref: "1", text: "Too short." }] })).toBe("invalid");
  });

  it("discards a reason over the length limit (AC-08-12)", async () => {
    const long = `Crisp ingredient 1 ${"with more crunch ".repeat(15)}. It sits next to the Fav dish.`;
    ai.mockResolvedValueOnce(answer({ "1": long }));
    const [r] = await buildReasons(USER, ids(SIX.slice(0, 1)), deps());
    expect(r.ai).toBeNull();
  });

  it("keeps every template when the AI call fails (AC-08-03, AC-08-10)", async () => {
    ai.mockResolvedValueOnce({ ok: false, outcome: "timeout", data: { reasons: [] } });
    const out = await buildReasons(USER, ids(SIX), deps());
    expect(out).toHaveLength(6);
    expect(out.every((r) => r.ai === null && r.template.length > 0)).toBe(true);
  });

  it("supplies the link the reason must name, and only the facts it needs (AC-08-04, AC-08-11)", async () => {
    await buildReasons(USER, ids(SIX.slice(0, 2)), deps());
    const request = ai.mock.calls[0][0];
    const [first, second] = request.context.dishes as Record<string, unknown>[];
    expect(first).toMatchObject({ ref: "1", name: "Dish 1", place: "Testland", link: { kind: "favourite", mention: "Fav dish" } });
    expect(second).toMatchObject({ ref: "2", link: { kind: "flavor", mention: "deep savory flavors" } });
    expect(Object.keys(request.context)).toEqual(["dishes"]);
    expect(JSON.stringify(request)).not.toContain(USER);
    expect(request.cache?.key).toBeDefined();
    expect(JSON.stringify(request.cache)).not.toContain(USER);
  });

  it("for a new user, supplies no link and asks for the still-learning line (AC-08-13)", async () => {
    context = newUserContext();
    ai.mockResolvedValueOnce(
      answer({
        "1": "Crisp ingredient 1 in a glossy glaze. We're still learning your taste.",
        "2": "Crisp ingredient 2 like the food you love. We're still learning your taste.",
      }),
    );
    const out = await buildReasons(USER, ids(SIX.slice(0, 2)), deps());
    const [first] = ai.mock.calls[0][0].context.dishes as Record<string, unknown>[];
    expect(first.link).toBeNull();
    expect(first.stillLearning).toBe(true);
    expect(out[0].ai).toBe("Crisp ingredient 1 in a glossy glaze. We're still learning your taste.");
    expect(out[1].ai).toBeNull();
    expect(out[0].template).toBe("Crisp ingredient 1 from Testland. We're still learning your taste.");
  });

  it("never shows a reason the user reported for that dish (AC-08-14)", async () => {
    reported = [{ dishId: SIX[0].dishId, text: goodText(1) }];
    const out = await buildReasons(USER, ids(SIX.slice(0, 2)), deps());
    expect(out[0].ai).toBeNull();
    expect(out[1].ai).toBe(goodText(2));
  });

  it("logs reason_shown with the source for every dish (02 analytics)", async () => {
    ai.mockResolvedValueOnce(answer({ "1": goodText(1) }));
    await buildReasons(USER, ids(SIX.slice(0, 2)), deps());
    expect(events).toEqual([
      { name: "reason_shown", props: { dish_id: SIX[0].dishId, source: "ai" } },
      { name: "reason_shown", props: { dish_id: SIX[1].dishId, source: "template" } },
    ]);
  });

  it("accepts the mocked model answer under its JSON schema (AC-08-05)", () => {
    expect(matchesSchema(REASONS_SCHEMA, { reasons: [{ ref: "1", text: goodText(1) }] })).toBe(true);
    expect(matchesSchema(REASONS_SCHEMA, { reasons: [{ ref: "1" }] })).toBe(false);
    expect(matchesSchema(REASONS_SCHEMA, { reasons: "x" })).toBe(false);
  });
});

describe("runJudged", () => {
  const entry: AiCallLogEntry = {
    userId: USER,
    kind: "reasons",
    outcome: "ok",
    latencyMs: 10,
    model: "m",
    tokensIn: 1,
    tokensOut: 1,
    cached: false,
  };

  it("writes the ai_calls row once, with the judged outcome", async () => {
    const write = vi.fn(async () => {});
    const result = await runJudged(
      async (log) => {
        await log(entry);
        return { ok: true, outcome: "ok", data: 1 } as AiResult<number>;
      },
      write,
      () => "banned_term",
    );
    expect(result.ok).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith({ ...entry, outcome: "banned_term" });
  });

  it("leaves a failed call's outcome alone and survives a failing write", async () => {
    const write = vi.fn(async () => {
      throw new Error("db down");
    });
    const result = await runJudged(
      async (log) => {
        await log({ ...entry, outcome: "timeout" });
        return { ok: false, outcome: "timeout", data: 0 } as AiResult<number>;
      },
      write,
      () => "banned_term",
    );
    expect(result.ok).toBe(false);
    expect(write).toHaveBeenCalledWith({ ...entry, outcome: "timeout" });
  });

  // AC-08-29 (#374): a judge may also return event props for the `ai_call` event; a call whose reply is not judged
  // gets the caller's `uncheckedEventProps`.
  const counts = { items: 2, items_failed: 1, failed_checks: { "description.too_long": 1 } };
  const unchecked = { items: 2, items_failed: 0, failed_checks: {} };

  it("passes a judge's event props on with the judged outcome (AC-08-29)", async () => {
    const write = vi.fn<(e: AiCallLogEntry) => Promise<void>>(async () => {});
    await runJudged(
      async (log) => {
        await log(entry);
        return { ok: true, outcome: "ok", data: 1 } as AiResult<number>;
      },
      write,
      () => ({ outcome: "invalid" as const, eventProps: counts }),
      unchecked,
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0]).toEqual({ ...entry, outcome: "invalid", eventProps: counts });
  });

  it.each(["timeout", "error", "rate_limited", "invalid"] as const)(
    "a %s call is not judged and carries the unchecked event props (AC-08-29)",
    async (outcome) => {
      const write = vi.fn<(e: AiCallLogEntry) => Promise<void>>(async () => {});
      const judge = vi.fn(() => ({ outcome: "banned_term" as const, eventProps: counts }));
      await runJudged(
        async (log) => {
          await log({ ...entry, outcome });
          return { ok: false, outcome, data: 0 } as AiResult<number>;
        },
        write,
        judge,
        unchecked,
      );
      expect(judge).not.toHaveBeenCalled();
      expect(write.mock.calls[0]![0]).toEqual({ ...entry, outcome, eventProps: unchecked });
    },
  );

  it("a judge returning a bare outcome adds no event props (AC-08-29)", async () => {
    const write = vi.fn<(e: AiCallLogEntry) => Promise<void>>(async () => {});
    await runJudged(
      async (log) => {
        await log(entry);
        return { ok: true, outcome: "ok", data: 1 } as AiResult<number>;
      },
      write,
      () => "ok",
    );
    expect(write.mock.calls[0]![0].eventProps).toBeUndefined();
  });
});

const post = (body: unknown) =>
  new Request("http://localhost/api/reasons", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

describe("POST /api/reasons", () => {
  it("answers 401 when signed out, with no AI call", async () => {
    const res = await reasonsResponse(post({ dishIds: ids(SIX) }), deps({ userId: async () => null }));
    expect(res.status).toBe(401);
    expect(ai).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ dishIds: [] }], [{ dishIds: [1] }], [{ dishIds: Array.from({ length: 7 }, (_, i) => `d${i}`) }], ["not json"]])(
    "answers 400 for %j",
    async (body) => {
      expect((await reasonsResponse(post(body), deps())).status).toBe(400);
    },
  );

  it("answers the reasons", async () => {
    const res = await reasonsResponse(post({ dishIds: ids(SIX) }), deps());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reasons: { dishId: string; template: string; ai: string | null }[] };
    expect(body.reasons).toHaveLength(6);
  });

  it("answers 503 without internals when the user's data cannot be read", async () => {
    const res = await reasonsResponse(
      post({ dishIds: ids(SIX) }),
      deps({ userContext: async () => Promise.reject(new Error("secret detail")) }),
    );
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
  });
});

describe("POST /api/reasons/report (AC-08-14)", () => {
  it("stores the reason with dish id and text and logs reason_reported", async () => {
    const res = await reportResponse(post({ dishId: SIX[0].dishId, text: goodText(1) }), deps());
    expect(res.status).toBe(200);
    expect(reports).toEqual([{ userId: USER, dishId: SIX[0].dishId, text: goodText(1) }]);
    expect(events).toEqual([{ name: "reason_reported", props: { dish_id: SIX[0].dishId } }]);
  });

  it("answers 401 when signed out and 400 for a bad body", async () => {
    expect((await reportResponse(post({ dishId: "x", text: "y" }), deps({ userId: async () => null }))).status).toBe(401);
    expect((await reportResponse(post({ dishId: "x" }), deps())).status).toBe(400);
    expect((await reportResponse(post({ dishId: "x", text: "y".repeat(1001) }), deps())).status).toBe(400);
    expect(reports).toEqual([]);
  });

  it("answers 503 when the report cannot be stored", async () => {
    const res = await reportResponse(
      post({ dishId: "x", text: "y" }),
      deps({ saveReport: async () => Promise.reject(new Error("db")) }),
    );
    expect(res.status).toBe(503);
  });
});
