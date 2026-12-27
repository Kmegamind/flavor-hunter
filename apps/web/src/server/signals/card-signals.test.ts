/**
 * Issue #71: the Today card menu's signals on the server (AC-02-26, AC-02-27, AC-04-10, AC-04-11, AC-04-13).
 * In-memory fakes for the catalog, rules (read live from the stored signals, as the app does), Today sessions (which
 * run the real #75 re-check on every read) and events.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { ProfileSignal } from "../../engine/profile/types";
import type { Dish, HeatLevel, UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { todayRecheck } from "../eligibility/recheck";
import type { EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import type { TodayUserContext } from "../today/picks";
import type { StoredPick, TodaySession, TodaySessionStore } from "../today/sessions";
import {
  cardSignalResponse,
  heatAtCeiling,
  parseCardSignalRequest,
  undoCardSignalResponse,
  type CardSignalDeps,
  type CardSignalStore,
} from "./card-signals";

const USER = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";

function dish(id: string, extra: Parameters<typeof makeDish>[0] = {}): Dish {
  return makeDish({
    dishId: `${id}/ref`,
    conceptId: id,
    canonicalName: id,
    countryCode: "NL",
    region: "Testregion",
    ...extra,
  });
}

function snapshotOf(dishes: readonly Dish[]): CatalogSnapshot {
  return {
    engineVersion: "test-v1",
    engineConfig: DEFAULT_ENGINE_CONFIG,
    dishes,
    dishById: new Map(dishes.map((d) => [d.dishId, d])),
    regionPriors: [],
    loadMs: 1,
  };
}

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return {
    rows,
    lastEvent: async () => null,
    insert: async (row) => void rows.push(row),
  };
}

function memorySignals(): CardSignalStore & { rows: ProfileSignal[] } {
  const rows: ProfileSignal[] = [];
  return {
    rows,
    async record(_userId, input) {
      const row: ProfileSignal = {
        id: `sig-${rows.length + 1}`,
        kind: input.kind,
        dishId: input.dishId,
        ...(input.dimension ? { dimension: input.dimension } : {}),
        source: input.source,
        createdAt: new Date().toISOString(),
        undoneAt: null,
      };
      rows.push(row);
      return row;
    },
    async undo(_userId, id) {
      const i = rows.findIndex((r) => r.id === id && r.undoneAt === null);
      if (i < 0) return null;
      rows[i] = { ...rows[i], undoneAt: new Date().toISOString() };
      return rows[i];
    },
  };
}

const context = (over: Partial<TodayUserContext> = {}): TodayUserContext => ({
  homes: [],
  favourites: [],
  profile: null,
  history: { homes: [], eaten: [], loved: [], liked: [] },
  afterFirstBatch: false,
  ...over,
});

function setup(
  dishes: readonly Dish[],
  board: readonly string[],
  options: {
    heat?: HeatLevel;
    ctx?: Partial<TodayUserContext>;
    base?: UserRules;
  } = {},
) {
  const signals = memorySignals();
  const events = memoryEvents();
  // Rules as the app reads them: Not for me = the standing negative signals (getUserRules).
  const userRules = async (): Promise<UserRules> => ({
    ...(options.base ?? makeRules()),
    heat: options.heat ?? "extra_hot",
    notForMe: signals.rows.filter((s) => s.kind === "negative" && !s.undoneAt).map((s) => s.dishId),
  });
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules,
    catalog: async () => snapshotOf(dishes),
    events: memoryEvents(),
    warn: () => {},
  };
  const userContext = async () => context(options.ctx);
  const recheck = todayRecheck({ eligibility, userContext, seed: () => 3 });
  const session: TodaySession = {
    id: SESSION,
    userId: USER,
    hunger: "hungry",
    mode: "cook",
    isRefresh: false,
    createdAt: new Date().toISOString(),
    picks: board.map((id, i): StoredPick => ({
      slot: i + 1,
      segment: i < 3 ? "cook" : "eat",
      dishId: id,
      tag: null,
    })),
  };
  const sessions: TodaySessionStore & { current: TodaySession } = {
    current: session,
    async latestSince(userId, _since, eligible) {
      const picks = await recheck.check(userId, this.current, eligible);
      this.current = { ...this.current, picks };
      return this.current;
    },
    insert: async () => {
      throw new Error("not used");
    },
  };
  const deps: CardSignalDeps = {
    eligibility,
    sessions,
    userContext,
    events,
    signals,
    warn: () => {},
  };
  return { deps, signals, events, sessions };
}

const post = (body: unknown) =>
  new Request("http://test/api/signals", {
    method: "POST",
    body: JSON.stringify(body),
  });

async function send(deps: CardSignalDeps, body: Record<string, unknown>) {
  const response = await cardSignalResponse(post(body), deps);
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

const BOARD = ["C1/ref", "C2/ref", "C3/ref", "E1/ref", "E2/ref", "E3/ref"];
const boardDishes = () => ["C1", "C2", "C3", "E1", "E2", "E3"].map((id) => dish(id));

describe("parseCardSignalRequest", () => {
  it("accepts the five card signals and refuses anything else", () => {
    for (const signal of ["not_for_me", "too_spicy", "too_mild", "too_heavy", "save"]) {
      expect(parseCardSignalRequest({ signal, dishId: "X/ref", segment: "cook" })).not.toBeNull();
    }
    expect(
      parseCardSignalRequest({
        signal: "loved",
        dishId: "X/ref",
        segment: "cook",
      }),
    ).toBeNull();
    expect(parseCardSignalRequest({ signal: "save", dishId: "", segment: "cook" })).toBeNull();
    expect(
      parseCardSignalRequest({
        signal: "save",
        dishId: "X/ref",
        segment: "lunch",
      }),
    ).toBeNull();
    expect(
      parseCardSignalRequest({
        signal: "save",
        dishId: "X/ref",
        segment: "cook",
        slot: 9,
      }),
    ).toBeNull();
    expect(parseCardSignalRequest(null)).toBeNull();
  });
});

describe("card signals are stored with the right scope (AC-04-10, AC-04-11)", () => {
  it.each([
    ["too_spicy", "too_much", "chili_heat"],
    ["too_mild", "too_little", "chili_heat"],
    ["too_heavy", "too_much", "richness"],
    ["save", "positive", undefined],
    ["not_for_me", "negative", undefined],
  ])("%s stores a %s card signal scoped to %s and logs card_signal", async (signal, kind, dimension) => {
    const { deps, signals, events } = setup([...boardDishes(), dish("SPARE")], BOARD);
    const r = await send(deps, {
      signal,
      dishId: "C2/ref",
      segment: "cook",
      slot: 2,
      sessionId: SESSION,
    });
    expect(r.status).toBe(200);
    expect(signals.rows).toHaveLength(1);
    const { kind: k, dishId, source, dimension: dim } = signals.rows[0];
    expect({ k, dishId, source, dim }).toEqual({
      k: kind,
      dishId: "C2/ref",
      source: "card",
      dim: dimension,
    });
    expect(r.body.signalId).toBe(signals.rows[0].id);
    const logged = events.rows.filter((e) => e.event_name === "card_signal");
    expect(logged.map((e) => e.props)).toEqual([{ dish_id: "C2/ref", signal, segment: "cook" }]);
  });

  it("answers 401 when signed out and 400 for a bad body, storing nothing", async () => {
    const { deps, signals } = setup(boardDishes(), BOARD);
    expect((await send(deps, { signal: "nope", dishId: "C1/ref", segment: "cook" })).status).toBe(400);
    const signedOut = {
      ...deps,
      eligibility: { ...deps.eligibility, sessionUserId: async () => null },
    };
    expect(
      (
        await send(signedOut, {
          signal: "save",
          dishId: "C1/ref",
          segment: "cook",
        })
      ).status,
    ).toBe(401);
    expect(signals.rows).toHaveLength(0);
  });
});

describe("Not for me replaces the card (AC-02-27)", () => {
  it("returns the next best eligible dish for the same slot and segment, never the dish or one already on the board", async () => {
    const { deps, sessions } = setup([...boardDishes(), dish("SPARE-A"), dish("SPARE-B")], BOARD);
    const r = await send(deps, {
      signal: "not_for_me",
      dishId: "C2/ref",
      segment: "cook",
      slot: 2,
      sessionId: SESSION,
    });
    const replacement = r.body.replacement as {
      slot: number;
      segment: string;
      dish: { dishId: string };
    };
    expect(replacement.slot).toBe(2);
    expect(replacement.segment).toBe("cook");
    expect(["SPARE-A/ref", "SPARE-B/ref"]).toContain(replacement.dish.dishId);
    expect(sessions.current.picks.find((p) => p.slot === 2)?.dishId).toBe(replacement.dish.dishId);
  });

  it("on a swapped-in dish (issue #84), replaces it with the slot's original pick", async () => {
    const { deps } = setup([...boardDishes(), dish("SWAPPED")], BOARD);
    const r = await send(deps, {
      signal: "not_for_me",
      dishId: "SWAPPED/ref",
      segment: "cook",
      slot: 2,
      sessionId: SESSION,
    });
    expect((r.body.replacement as { slot: number; dish: { dishId: string } }) ?? null).toMatchObject({
      slot: 2,
      dish: { dishId: "C2/ref" },
    });
  });

  it("[safety] the replacement comes only from the eligible dishes: a rule-breaking or unknown dish is never sent", async () => {
    const breaks = dish("BREAKS", {
      dietary: { dairy_free: "not_compatible" },
    });
    const unknown = dish("UNKNOWN", { dietary: { dairy_free: "unknown" } });
    const { deps } = setup([...boardDishes(), breaks, unknown], BOARD, {
      base: makeRules(["dairy_free"]),
    });
    const r = await send(deps, {
      signal: "not_for_me",
      dishId: "C1/ref",
      segment: "cook",
      slot: 1,
      sessionId: SESSION,
    });
    const replacement = r.body.replacement as {
      dish: { dishId: string };
    } | null;
    expect(replacement?.dish.dishId).not.toBe("BREAKS/ref");
    expect(replacement?.dish.dishId).not.toBe("UNKNOWN/ref");
  });

  it("keeps the Taste of home guarantee: the only home pick is replaced by a home dish", async () => {
    const home = (id: string) => dish(id, { countryCode: "JP", region: "East Asia" });
    const dishes = [
      home("H1"),
      dish("C2"),
      dish("C3"),
      dish("E1"),
      dish("E2"),
      dish("E3"),
      dish("SPARE-A"),
      dish("SPARE-B"),
      home("H2"),
    ];
    const board = ["H1/ref", "C2/ref", "C3/ref", "E1/ref", "E2/ref", "E3/ref"];
    const { deps } = setup(dishes, board, {
      ctx: { homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }] },
    });
    const r = await send(deps, {
      signal: "not_for_me",
      dishId: "H1/ref",
      segment: "cook",
      slot: 1,
      sessionId: SESSION,
    });
    const replacement = r.body.replacement as {
      dish: { dishId: string };
      isHomePick: boolean;
    };
    expect(replacement.dish.dishId).toBe("H2/ref");
    expect(replacement.isHomePick).toBe(true);
  });

  it("sends no replacement when no other eligible dish is left (never a rule-breaking filler, AC-07-16)", async () => {
    const { deps } = setup(boardDishes(), BOARD);
    const r = await send(deps, {
      signal: "not_for_me",
      dishId: "C2/ref",
      segment: "cook",
      slot: 2,
      sessionId: SESSION,
    });
    expect(r.body.replacement).toBeNull();
  });

  it("sends no replacement for an older session (the screen is stale)", async () => {
    const { deps } = setup([...boardDishes(), dish("SPARE")], BOARD);
    const r = await send(deps, {
      signal: "not_for_me",
      dishId: "C2/ref",
      segment: "cook",
      slot: 2,
      sessionId: "33333333-3333-4333-8333-333333333333",
    });
    expect(r.body.replacement).toBeNull();
  });
});

describe("Too mild at the heat ceiling (AC-04-13)", () => {
  it("heatAtCeiling: the dish sits in the top band of the user's heat level, below Extra hot", () => {
    expect(heatAtCeiling(0.3, "mild")).toBe(true); // mild band 0.12-0.35
    expect(heatAtCeiling(0.1, "mild")).toBe(false); // hotter dishes still fit the setting
    expect(heatAtCeiling(0.05, "not_spicy")).toBe(true);
    expect(heatAtCeiling(0, "not_spicy")).toBe(false);
    expect(heatAtCeiling(0.95, "extra_hot")).toBe(false); // nothing to change in My rules
    expect(heatAtCeiling(Number.NaN, "mild")).toBe(false);
  });

  it("the Too mild answer carries the hint only when the dish is at the ceiling", async () => {
    const hot = dish("C1", {
      flavour: { ...makeDish().flavour, chili_heat: 0.3 },
    });
    const mild = dish("C2", {
      flavour: { ...makeDish().flavour, chili_heat: 0.05 },
    });
    const { deps } = setup([hot, mild, ...boardDishes().slice(2)], BOARD, {
      heat: "mild",
    });
    const atCeiling = await send(deps, {
      signal: "too_mild",
      dishId: "C1/ref",
      segment: "cook",
    });
    expect(atCeiling.body.heatHint).toBe(true);
    const below = await send(deps, {
      signal: "too_mild",
      dishId: "C2/ref",
      segment: "cook",
    });
    expect(below.body.heatHint).toBe(false);
    const spicy = await send(deps, {
      signal: "too_spicy",
      dishId: "C1/ref",
      segment: "cook",
    });
    expect(spicy.body.heatHint).toBe(false);
  });
});

describe("undo (PRD rule 4, AC-02-26)", () => {
  it("undoes the signal and logs card_signal_undone with the signal name; a second undo is 404", async () => {
    const { deps, signals, events } = setup(boardDishes(), BOARD);
    await send(deps, {
      signal: "too_heavy",
      dishId: "C3/ref",
      segment: "cook",
    });
    const undo = (id: string) =>
      undoCardSignalResponse(
        new Request("http://test/api/signals/undo", {
          method: "POST",
          body: JSON.stringify({ signalId: id }),
        }),
        deps,
      );
    expect((await undo("sig-1")).status).toBe(200);
    expect(signals.rows[0].undoneAt).not.toBeNull();
    const logged = events.rows.filter((e) => e.event_name === "card_signal_undone");
    expect(logged.map((e) => e.props)).toEqual([{ dish_id: "C3/ref", signal: "too_heavy" }]);
    expect((await undo("sig-1")).status).toBe(404);
  });
});

// Issue #227 (AC-02-36, AC-02-27, PRD rule 4; CLAUDE.md: every surface that shows dishes is tested for safety). Undo
// of Not for me brings the old dish back onto the card only as a pick re-checked against the user's rules now, as
// swap Back does (the shown-picks re-check, src/server/eligibility/recheck.ts). Pinned: POST /api/signals/undo takes
// `{ signalId, slot?, sessionId? }` and, for a Not for me, answers `restored`: that pick, or null.
describe("[safety] Undo of Not for me restores the old dish only if it still passes the rules (AC-02-36, issue #227)", () => {
  async function notForMeThenUndo(dishes: readonly Dish[], options: { base?: UserRules }, changeRules: () => void) {
    const { deps } = setup(dishes, BOARD, options);
    const sent = await send(deps, { signal: "not_for_me", dishId: "C2/ref", segment: "cook", slot: 2, sessionId: SESSION });
    expect(sent.status).toBe(200);
    changeRules();
    const response = await undoCardSignalResponse(
      new Request("http://test/api/signals/undo", {
        method: "POST",
        body: JSON.stringify({ signalId: sent.body.signalId, slot: 2, sessionId: SESSION }),
      }),
      deps,
    );
    expect(response.status).toBe(200);
    return (await response.json()) as { signalId: string; restored?: { slot: number; dish: { dishId: string } } | null };
  }

  it("answers the old dish as the slot's pick when nothing changed", async () => {
    const body = await notForMeThenUndo([...boardDishes(), dish("SPARE-A")], {}, () => {});
    expect(body.restored).toMatchObject({ slot: 2, dish: { dishId: "C2/ref" } });
  });

  it.each([
    ["breaks the new rule", "not_compatible"],
    ["has unknown composition for the new rule", "unknown"],
  ] as const)("never answers the old dish when it now %s", async (_name, status) => {
    const dishes = [...boardDishes().map((d) => (d.dishId === "C2/ref" ? dish("C2", { dietary: { dairy_free: status } }) : d)), dish("SPARE-A")];
    const options: { base?: UserRules } = { base: makeRules() };
    const body = await notForMeThenUndo(dishes, options, () => {
      // The user adds No dairy in My rules between Not for me and Undo.
      options.base = makeRules(["dairy_free"]);
    });
    expect(body.restored?.dish.dishId).not.toBe("C2/ref");
    expect(body).toHaveProperty("restored");
  });
});
