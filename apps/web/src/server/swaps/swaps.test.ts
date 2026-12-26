/**
 * Issue #84: swaps on Today cards, on the server (AC-02-20 to AC-02-22; safety AC-07-18, AC-05-15).
 * In-memory fakes for the catalog, rules (mutable, read live as the app does), Today sessions (which run the real #75
 * re-check on every read), swaps (re-checked on every read, like the Supabase store) and events.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { withTaste } from "../../../tests/taste/route-fixtures";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { flavour } from "../../engine/profile/test-fixtures";
import type { DietaryRule, Dish, HeatLevel, UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { todayRecheck } from "../eligibility/recheck";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import type { TodayPickView, TodayUserContext } from "../today/picks";
import type { StoredPick, TodaySession, TodaySessionStore } from "../today/sessions";
import {
  parseSwapRequest,
  recheckSwaps,
  revertSwapResponse,
  supabaseSwapStore,
  swapResponse,
  type SwapDeps,
  type SwapRow,
  type SwapStore,
} from "./swaps";

const USER = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";

/**
 * A catalog dish with the taste-model fields (withTaste) and bitter 0, so Today's taste-model filters keep it: a dish
 * without those fields is hidden (AC-11-42, owner answer 3) and a bitter-led dish is gated until the user answers one
 * (AC-12-15). Issue #286 (swaps rank with the taste model), test change request in .agent-handoff/286/impl.md.
 */
function dish(id: string, extra: Parameters<typeof makeDish>[0] = {}): Dish {
  const d = makeDish({
    dishId: `${id}/ref`,
    conceptId: id,
    canonicalName: id,
    countryCode: "NL",
    region: "Testregion",
    flavour: flavour({ chili_heat: 0.4 }),
    dietary: { vegetarian: "not_compatible", vegan: "not_compatible" },
    // A make time within every hunger level's limit: a dish with no make time is never a Cook swap (AC-12-17, AC-02-06).
    makeTimeMin: 10,
    ...extra,
  });
  return withTaste({ ...d, flavour: { ...d.flavour, bitter: 0 } });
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
  return { rows, lastEvent: async () => null, insert: async (row) => void rows.push(row) };
}

/** Swaps in memory; `active` re-checks with the same pure function the Supabase store uses. */
function memorySwaps(): SwapStore & { rows: (SwapRow & { revertedAt: string | null })[] } {
  const rows: (SwapRow & { revertedAt: string | null })[] = [];
  let n = 0;
  return {
    rows,
    async active(_userId, sessionId, eligible) {
      return recheckSwaps(
        rows.filter((r) => r.sessionId === sessionId && r.revertedAt === null),
        eligible,
      );
    },
    async insert(_userId, swap) {
      n += 1;
      const row = { ...swap, id: `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`, revertedAt: null };
      rows.push(row);
      return row;
    },
    async revertSlot(_userId, sessionId, slot) {
      for (const r of rows) if (r.sessionId === sessionId && r.slot === slot && !r.revertedAt) r.revertedAt = "now";
    },
    async revert(_userId, swapId) {
      const row = rows.find((r) => r.id === swapId && r.revertedAt === null);
      if (!row) return null;
      row.revertedAt = "now";
      return row;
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

function setup(dishes: readonly Dish[], board: readonly string[], ctx: Partial<TodayUserContext> = {}) {
  const events = memoryEvents();
  const state: { dietary: DietaryRule[]; heat: HeatLevel } = { dietary: [], heat: "extra_hot" };
  const userRules = async (): Promise<UserRules> => ({ ...makeRules(state.dietary), heat: state.heat });
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules,
    catalog: async () => snapshotOf(dishes),
    events: memoryEvents(),
    warn: () => {},
  };
  const userContext = async () => context(ctx);
  const recheck = todayRecheck({ eligibility, userContext, seed: () => 3 });
  const session: TodaySession = {
    id: SESSION,
    userId: USER,
    hunger: "hungry",
    mode: "cook",
    isRefresh: false,
    createdAt: new Date().toISOString(),
    picks: board.map((id, i): StoredPick => ({ slot: i + 1, segment: i < 3 ? "cook" : "eat", dishId: id, tag: null })),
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
  const swaps = memorySwaps();
  const deps: SwapDeps = { eligibility, sessions, userContext, events, swaps, warn: () => {} };
  return { deps, state, events, swaps, sessions, eligibility };
}

const BOARD = ["C1/ref", "C2/ref", "C3/ref", "E1/ref", "E2/ref", "E3/ref"];
const boardDishes = () => ["C1", "C2", "C3", "E1", "E2", "E3"].map((id) => dish(id));
// Both are clearly spicier than the board (0.4); with no profile the lower dish id wins a tie, so HOT1 comes first.
const HOT1 = dish("HOT1", { flavour: flavour({ chili_heat: 0.9 }), dietary: { pork_free: "not_compatible" } });
const HOT2 = dish("HOT2", { flavour: flavour({ chili_heat: 0.8 }) });
const MILD = dish("MILD", { flavour: flavour({ chili_heat: 0 }) });

interface Answer {
  swapId: string;
  kind: string;
  pick: TodayPickView;
  toast: string | null;
}

async function swap(deps: SwapDeps, body: Record<string, unknown>) {
  const response = await swapResponse(new Request("http://test/api/swaps", { method: "POST", body: JSON.stringify(body) }), deps);
  return { status: response.status, body: (await response.json()) as Answer };
}

async function back(deps: SwapDeps, swapId: unknown) {
  const response = await revertSwapResponse(
    new Request("http://test/api/swaps/revert", { method: "POST", body: JSON.stringify({ swapId }) }),
    deps,
  );
  return { status: response.status, body: (await response.json()) as { pick: TodayPickView | null } };
}

const spicier = { sessionId: SESSION, slot: 1, dishId: "C1/ref", kind: "spicier" };

describe("parseSwapRequest", () => {
  it("accepts a session, slot, dish and swap kind and refuses anything else", () => {
    expect(parseSwapRequest(spicier)).toEqual(spicier);
    expect(parseSwapRequest({ ...spicier, kind: "cheaper" })).toBeNull();
    expect(parseSwapRequest({ ...spicier, slot: 7 })).toBeNull();
    expect(parseSwapRequest({ ...spicier, sessionId: "nope" })).toBeNull();
    expect(parseSwapRequest({ ...spicier, dishId: " " })).toBeNull();
    expect(parseSwapRequest(null)).toBeNull();
  });
});

describe("POST /api/swaps (AC-02-21)", () => {
  it("swaps the card's original for the best eligible dish of the kind, stores it and logs swap_applied", async () => {
    const { deps, swaps, events } = setup([...boardDishes(), HOT1, HOT2, MILD], BOARD);
    const { status, body } = await swap(deps, spicier);
    expect(status).toBe(200);
    expect(body.kind).toBe("spicier");
    expect(body.pick).toMatchObject({ slot: 1, segment: "cook", dish: { dishId: "HOT1/ref" } });
    expect(body.toast).toBeNull();
    expect(swaps.rows).toMatchObject([{ slot: 1, fromDishId: "C1/ref", toDishId: "HOT1/ref", kind: "spicier", revertedAt: null }]);
    const applied = events.rows.find((e) => e.event_name === "swap_applied");
    expect(applied?.props).toEqual({ dish_id: "C1/ref", kind: "spicier", to_dish_id: "HOT1/ref", home_moved: false });
  });

  it("another chip replaces the swap: the earlier swap is reverted and the original is swapped again", async () => {
    const { deps, swaps } = setup([...boardDishes(), HOT1, MILD], BOARD);
    await swap(deps, spicier);
    const { body } = await swap(deps, { ...spicier, kind: "milder" });
    expect(body.pick.dish.dishId).toBe("MILD/ref");
    expect(swaps.rows.map((r) => [r.toDishId, r.revertedAt])).toEqual([
      ["HOT1/ref", "now"],
      ["MILD/ref", null],
    ]);
  });

  it("answers 409 when no dish of that kind is eligible, or the session or slot is stale", async () => {
    const { deps } = setup([...boardDishes()], BOARD);
    expect((await swap(deps, spicier)).status).toBe(409);
    const other = setup([...boardDishes(), HOT2], BOARD);
    expect((await swap(other.deps, { ...spicier, sessionId: "44444444-4444-4444-8444-444444444444" })).status).toBe(409);
    expect((await swap(other.deps, { ...spicier, dishId: "C2/ref" })).status).toBe(409);
  });

  it("never offers a dish already on the board, including another card's swapped-in dish", async () => {
    const { deps } = setup([...boardDishes(), HOT2], BOARD);
    expect((await swap(deps, { ...spicier, slot: 2, dishId: "C2/ref" })).body.pick.dish.dishId).toBe("HOT2/ref");
    expect((await swap(deps, spicier)).status).toBe(409);
  });

  it("401 signed out, 400 bad body", async () => {
    const { deps } = setup(boardDishes(), BOARD);
    expect((await swap(deps, { ...spicier, kind: "closer" })).status).toBe(400);
    const signedOut = { ...deps, eligibility: { ...deps.eligibility, sessionUserId: async () => null } };
    expect((await swap(signedOut, spicier)).status).toBe(401);
  });
});

describe("POST /api/swaps/revert: Back to {original} (AC-02-21)", () => {
  it("reverts the swap, logs swap_reverted and answers with the original pick", async () => {
    const { deps, swaps, events } = setup([...boardDishes(), HOT1], BOARD);
    const applied = await swap(deps, spicier);
    const { status, body } = await back(deps, applied.body.swapId);
    expect(status).toBe(200);
    expect(body.pick).toMatchObject({ slot: 1, dish: { dishId: "C1/ref" } });
    expect(swaps.rows[0].revertedAt).toBe("now");
    expect(events.rows.find((e) => e.event_name === "swap_reverted")?.props).toEqual({ dish_id: "C1/ref" });
    expect((await back(deps, applied.body.swapId)).status).toBe(404);
    expect((await back(deps, "not-a-uuid")).status).toBe(400);
  });
});

describe("Taste of home (AC-02-22)", () => {
  const homes = [{ countryCode: "JP", cuisineRegion: null }];
  const home = (id: string, extra: Parameters<typeof makeDish>[0] = {}) => dish(id, { countryCode: "JP", ...extra });

  it("on the only home pick, only a home dish is swapped in", async () => {
    const dishes = [home("H1"), ...boardDishes().slice(1), HOT2, home("HOTJP", { flavour: flavour({ chili_heat: 0.7 }) })];
    const { deps } = setup(dishes, ["H1/ref", ...BOARD.slice(1)], { homes, history: { homes, eaten: [], loved: [], liked: [] } });
    const { body } = await swap(deps, { ...spicier, dishId: "H1/ref" });
    expect(body.pick).toMatchObject({ dish: { dishId: "HOTJP/ref" }, isHomePick: true, tag: "taste_of_home" });
    expect(body.toast).toBeNull();
  });

  it("when the guarantee moves to the other segment, the answer carries the toast and the event says so", async () => {
    const dishes = [home("H1"), ...boardDishes().slice(1, 3), home("H4"), ...boardDishes().slice(4), HOT2];
    const { deps, events } = setup(dishes, ["H1/ref", "C2/ref", "C3/ref", "H4/ref", "E2/ref", "E3/ref"], { homes, history: { homes, eaten: [], loved: [], liked: [] } });
    const { body } = await swap(deps, { ...spicier, dishId: "H1/ref" });
    expect(body.pick.dish.dishId).toBe("HOT2/ref");
    expect(body.toast).toBe("Your taste of home pick is now in Eat out.");
    expect(events.rows.find((e) => e.event_name === "swap_applied")?.props.home_moved).toBe(true);
  });
});

describe("[safety] swapped-in dishes are re-checked on every read (AC-07-18, AC-05-15)", () => {
  it("a rule added after a swap: the next read never returns the swapped-in dish", async () => {
    const { deps, state, swaps, eligibility } = setup([...boardDishes(), HOT1, HOT2], BOARD);
    const applied = await swap(deps, spicier);
    expect(applied.body.pick.dish.dishId).toBe("HOT1/ref");

    state.dietary = ["pork_free"]; // HOT1 now breaks a rule

    // Reading the active swaps drops it.
    const eligible = await getEligibleDishes(USER, "swap", eligibility);
    expect(await swaps.active(USER, SESSION, eligible)).toEqual([]);
    // Tapping the chip again offers another dish, never HOT1.
    const again = await swap(deps, spicier);
    expect(again.body.pick.dish.dishId).toBe("HOT2/ref");
    // Back answers with the re-checked original, never the swapped-in dish.
    const restored = await back(deps, again.body.swapId);
    expect(restored.body.pick?.dish.dishId).toBe("C1/ref");
  });

  it("a swap alternative that breaks a current rule, or has unknown composition for it, is never offered", async () => {
    const unknown = dish("HOT0", { flavour: flavour({ chili_heat: 0.95 }), dietary: { pork_free: "unknown" } });
    const { deps, state } = setup([...boardDishes(), HOT1, unknown], BOARD);
    state.dietary = ["pork_free"];
    for (let slot = 1; slot <= 6; slot++) {
      const res = await swap(deps, { ...spicier, slot, dishId: BOARD[slot - 1] });
      expect(res.status).toBe(409);
    }
  });

  it("Back after the original itself broke a new rule answers with the refilled pick, never the broken dish", async () => {
    const C1 = dish("C1", { dietary: { pork_free: "not_compatible" } });
    const { deps, state } = setup([C1, ...boardDishes().slice(1), HOT2, dish("SPARE")], BOARD);
    const applied = await swap(deps, spicier);
    state.dietary = ["pork_free"];
    const { body } = await back(deps, applied.body.swapId);
    expect(body.pick?.dish.dishId).not.toBe("C1/ref");
    expect(body.pick?.dish.dishId).not.toBe(undefined);
  });

  it("the Supabase store re-checks what it reads", async () => {
    const rows = [
      { id: "a", session_id: SESSION, slot: 1, from_dish_id: "C1/ref", kind: "spicier", to_dish_id: "HOT1/ref" },
      { id: "b", session_id: SESSION, slot: 2, from_dish_id: "C2/ref", kind: "spicier", to_dish_id: "HOT2/ref" },
    ];
    interface Query {
      select(): Query;
      eq(): Query;
      is(): Query;
      order(): Promise<{ data: typeof rows; error: null }>;
    }
    const query: Query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      order: () => Promise.resolve({ data: rows, error: null }),
    };
    const client = { from: () => query } as unknown as SupabaseClient;
    const { state, eligibility } = setup([...boardDishes(), HOT1, HOT2], BOARD);
    state.dietary = ["pork_free"];
    const eligible = await getEligibleDishes(USER, "swap", eligibility);
    const active = await supabaseSwapStore(client).active(USER, SESSION, eligible);
    expect(active.map((r) => r.toDishId)).toEqual(["HOT2/ref"]);
  });
});
