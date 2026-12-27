/**
 * Issue #75 (AC-07-18, AC-03-24, AC-05-15): stored Today picks and the remaining cards of a Swipe batch are
 * re-checked against the user's current rules on every read, through getEligibleDishes. In-memory fakes; the same
 * flows run against the local Supabase stack in tests/db/recheck.test.ts.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { withTaste } from "../../../tests/taste/route-fixtures";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { ProfileStore } from "../../server/profile/profile-service";
import type { Dish, MealRole, UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { AppEventRow } from "../events/log-event";
import { finishBatch, getSwipeState, recordSwipe, type StoredAction, type SwipeDeps, type SwipeStore } from "../swipe/swipe";
import { buildTodayPicks, type TodayPicksDeps, type TodayUserContext } from "../today/picks";
import type { NewTodaySession, StoredPick, TodaySession, TodaySessionStore } from "../today/sessions";
import { recheckBatchCards, recheckTodayPicks, todayRecheck } from "./recheck";
import { getEligibleDishes, type EligibilityDeps } from "./service";

const USER = "11111111-1111-4111-8111-111111111111";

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

/** Eligibility deps whose rules can change between requests, as when the user adds a rule in My rules. */
function liveRules(dishes: readonly Dish[], initial: UserRules = makeRules()) {
  let rules = initial;
  const events: AppEventRow[] = [];
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules: async () => rules,
    catalog: async () => snapshotOf(dishes),
    events: { lastEvent: async () => null, insert: async (r) => void events.push(r) },
    warn: () => {},
  };
  return {
    eligibility,
    events,
    setRules: (next: UserRules) => {
      rules = next;
    },
  };
}

const PEANUT = { dietary: { peanut_free: "not_compatible" as const } };
const PEANUT_UNKNOWN = { dietary: { peanut_free: "unknown" as const } };

// ------------------------------------------------------------------------------------------------ Today

// Issue #266: Today runs on the taste model, so fixture dishes carry the taste-model fields (owner answer 3) and a
// make time within every hunger's limit, so three of them can go to Cook at home (AC-12-17; unknown -> Eat out).
const todayDish = (id: string, extra: Parameters<typeof makeDish>[0] = {}) =>
  withTaste(
    makeDish({ dishId: `${id}/ref`, conceptId: id, canonicalName: id, countryCode: "NL", region: "Testregion", makeTimeMin: 10, ...extra }),
  );
const todayMains = (prefix: string, n: number, extra: Parameters<typeof makeDish>[0] = {}) =>
  Array.from({ length: n }, (_, i) => todayDish(`${prefix}-${String(i).padStart(3, "0")}`, extra));

const noContext: TodayUserContext = {
  homes: [],
  favourites: [],
  profile: null,
  history: { homes: [], eaten: [], loved: [], liked: [] },
  afterFirstBatch: false,
};

/** A session store that re-checks on read, as the Supabase store does (sessions.ts). */
function recheckedMemorySessions(recheck: ReturnType<typeof todayRecheck>) {
  const rows: TodaySession[] = [];
  const store: TodaySessionStore = {
    async latestSince(userId, since, eligible) {
      const mine = rows.filter((r) => r.userId === userId && r.createdAt >= since.toISOString());
      const row = mine.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
      if (!row) return null;
      const picks = await recheck.check(userId, row, eligible);
      if (picks !== row.picks) rows[rows.indexOf(row)] = { ...row, picks };
      return { ...row, picks };
    },
    async insert(userId, s: NewTodaySession) {
      const row: TodaySession = { ...s, id: `session-${rows.length + 1}`, userId };
      rows.push(row);
      return row;
    },
  };
  return { store, rows };
}

function todaySetup(dishes: readonly Dish[], context: Partial<TodayUserContext> = {}) {
  const live = liveRules(dishes);
  const userContext = async () => ({ ...noContext, ...context });
  const recheck = todayRecheck({ eligibility: live.eligibility, userContext, seed: () => 11 });
  const sessions = recheckedMemorySessions(recheck);
  const deps: TodayPicksDeps = {
    eligibility: live.eligibility,
    sessions: sessions.store,
    userContext,
    events: { lastEvent: async () => null, insert: async () => {} },
    now: () => new Date("2026-12-18T18:00:00.000Z"),
    seed: () => 7,
    clock: () => 0,
    warn: () => {},
  };
  return { deps, sessions, live, recheck };
}

const SINCE = new Date("2026-12-18T00:00:00.000Z");

describe("stored Today picks are re-checked on every read (AC-07-18, AC-05-15)", () => {
  it("[safety] a pick that breaks a newly added rule is dropped and replaced, keeping 3 + 3", async () => {
    // Plenty of safe mains, plus peanut mains: with no rules yet the first picks will hold some peanut dishes.
    const dishes = [...todayMains("PEANUT", 12, PEANUT), ...todayMains("SAFE", 12)];
    const { deps, sessions, live } = todaySetup(dishes);
    await buildTodayPicks(USER, { hunger: "hungry", mode: "cook", isRefresh: false, utcOffsetMinutes: 0 }, deps);
    const before = sessions.rows[0]!.picks;
    expect(before).toHaveLength(6);
    // Force a known mix so the test does not depend on the ranker's order: slots 2 and 5 hold peanut dishes.
    sessions.rows[0] = {
      ...sessions.rows[0]!,
      picks: before.map((p) =>
        p.slot === 2 || p.slot === 5 ? { ...p, dishId: dishes[p.slot]!.dishId } : { ...p, dishId: `SAFE-00${p.slot}/ref` },
      ),
    };

    live.setRules(makeRules(["peanut_free"]));
    const read = await deps.sessions.latestSince(USER, SINCE);
    const picks = read!.picks;

    expect(picks.map((p) => [p.slot, p.segment])).toEqual([
      [1, "cook"],
      [2, "cook"],
      [3, "cook"],
      [4, "eat"],
      [5, "eat"],
      [6, "eat"],
    ]);
    expect(picks.some((p) => p.dishId.startsWith("PEANUT"))).toBe(false);
    expect(new Set(picks.map((p) => p.dishId)).size).toBe(6);
    // The safe picks stay where they were; only the broken slots change.
    for (const slot of [1, 3, 4, 6]) expect(picks.find((p) => p.slot === slot)?.dishId).toBe(`SAFE-00${slot}/ref`);
    // The corrected picks are stored, so the next read shows the same dishes.
    expect(sessions.rows[0]!.picks).toEqual(picks);
  });

  it("[safety] a pick whose status for a newly added rule is unknown is dropped too", async () => {
    const unknown = todayDish("UNKNOWN-1", PEANUT_UNKNOWN);
    const safe = todayMains("SAFE", 10);
    const { live, recheck } = todaySetup([unknown, ...safe]);
    live.setRules(makeRules(["peanut_free"]));
    const session = storedSession([unknown.dishId, ...safe.slice(0, 5).map((d) => d.dishId)]);
    const picks = await recheck.check(USER, session);
    expect(picks.map((p) => p.dishId)).not.toContain(unknown.dishId);
    expect(picks).toHaveLength(6);
  });

  it("[safety] a pick for a dish that left the catalog is dropped (unknown composition is hidden)", async () => {
    const safe = todayMains("SAFE", 10);
    const { recheck } = todaySetup(safe);
    const picks = await recheck.check(USER, storedSession(["GONE-1/ref", ...safe.slice(0, 5).map((d) => d.dishId)]));
    expect(picks.map((p) => p.dishId)).not.toContain("GONE-1/ref");
  });

  it("leaves the stored picks untouched (same array) when every pick still fits", async () => {
    const safe = todayMains("SAFE", 10);
    const { recheck } = todaySetup(safe);
    const session = storedSession(safe.slice(0, 6).map((d) => d.dishId));
    expect(await recheck.check(USER, session)).toBe(session.picks);
  });

  it("[safety] leaves a slot empty rather than fill it with a dish that breaks a rule", async () => {
    const peanut = todayMains("PEANUT", 6, PEANUT);
    const safe = todayMains("SAFE", 5);
    const { live, recheck } = todaySetup([...peanut, ...safe]);
    live.setRules(makeRules(["peanut_free"]));
    const session = storedSession([...peanut.slice(0, 3), ...safe.slice(0, 3)].map((d) => d.dishId));
    const picks = await recheck.check(USER, session);
    expect(picks.every((p) => p.dishId.startsWith("SAFE"))).toBe(true);
    expect(new Set(picks.map((p) => p.dishId)).size).toBe(picks.length);
    expect(picks.length).toBe(5);
  });

  it("a replacement keeps a Taste of home pick when the dropped pick was the only one (PRD rule 6)", async () => {
    const homePeanut = todayDish("HOME-PEANUT", { countryCode: "JP", region: "East Asia", ...PEANUT });
    const homeSafe = todayDish("HOME-SAFE", { countryCode: "JP", region: "East Asia" });
    const safe = todayMains("SAFE", 12);
    const homes = [{ countryCode: "JP", cuisineRegion: "East Asia" }];
    const { live, recheck } = todaySetup([homePeanut, homeSafe, ...safe], { homes });
    live.setRules(makeRules(["peanut_free"]));
    const session = storedSession([homePeanut.dishId, ...safe.slice(0, 5).map((d) => d.dishId)], { 1: "taste_of_home" });
    const picks = await recheck.check(USER, session);
    const slot1 = picks.find((p) => p.slot === 1);
    expect(slot1?.dishId).toBe(homeSafe.dishId);
    expect(slot1?.tag).toBe("taste_of_home");
  });

  it("asks getEligibleDishes once per read, and not at all when the caller already holds the eligible dishes", async () => {
    const safe = todayMains("SAFE", 10);
    const { live, recheck } = todaySetup(safe);
    await recheck.check(USER, storedSession(safe.slice(0, 6).map((d) => d.dishId)));
    const summaries = () => live.events.filter((e) => e.event_name === "eligibility_summary").length;
    expect(summaries()).toBe(1);
    const eligible = await getEligibleDishes(USER, "today", live.eligibility);
    await recheck.check(USER, storedSession(safe.slice(0, 6).map((d) => d.dishId)), eligible);
    expect(summaries()).toBe(2);
  });

  it("recheckTodayPicks is pure: kept picks keep their slots and tags", async () => {
    const safe = todayMains("SAFE", 10);
    const peanut = todayDish("PEANUT-1", PEANUT);
    const live = liveRules([peanut, ...safe], makeRules(["peanut_free"]));
    const eligible = await getEligibleDishes(USER, "today", live.eligibility);
    const stored = storedSession([peanut.dishId, ...safe.slice(0, 5).map((d) => d.dishId)], { 2: "loved" }).picks;
    const { picks, dropped } = recheckTodayPicks(stored, eligible, { hunger: "hungry", context: noContext, seed: 3 });
    expect(dropped.map((p) => p.dishId)).toEqual([peanut.dishId]);
    expect(picks.find((p) => p.slot === 2)).toEqual(stored.find((p) => p.slot === 2));
    expect(picks.find((p) => p.slot === 1)?.dishId).not.toBe(peanut.dishId);
  });
});

function storedSession(dishIds: readonly string[], tags: Record<number, StoredPick["tag"]> = {}): TodaySession {
  return {
    id: "session-x",
    userId: USER,
    hunger: "hungry",
    mode: "cook",
    isRefresh: false,
    createdAt: "2026-12-18T17:00:00.000Z",
    picks: dishIds.map((dishId, i) => ({
      slot: i + 1,
      segment: i < 3 ? "cook" : "eat",
      dishId,
      tag: tags[i + 1] ?? null,
    })),
  };
}

// ------------------------------------------------------------------------------------------------ Swipe

function swipeDish(i: number, mealRole: MealRole = "main", extra: Parameters<typeof makeDish>[0] = {}): Dish {
  // Issue #266: the card stack needs the taste-model fields (owner answer 3).
  return withTaste(
    makeDish({ dishId: `S-${i}/ref`, conceptId: `S-${i}`, countryCode: `X${String.fromCharCode(65 + i)}`, mealRole, ...extra }),
  );
}

function memorySwipeStore() {
  const batches: { id: string; dishIds: string[]; startedAt: string; completedAt: string | null }[] = [];
  // Undo is not exercised here, so every stored action is live.
  const actions: StoredAction[] = [];
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const live = (batchId: string) => actions.filter((a) => a.batchId === batchId);
  const view = (b: (typeof batches)[number]) => ({ id: b.id, dishIds: [...b.dishIds], startedAt: b.startedAt, completedAt: b.completedAt });
  const store: SwipeStore = {
    async openBatch() {
      const b = batches.find((x) => x.completedAt === null);
      return b ? view(b) : null;
    },
    history: async () => ({ batchCount: batches.length, seenDishIds: batches.flatMap((b) => b.dishIds), curiousCount: 0 }),
    ledgerDishIds: async () => [],
    stampedDishIds: async () => [],
    async createBatch(dishIds) {
      if (batches.some((b) => b.completedAt === null)) return null;
      const b = { id: id(), dishIds: [...dishIds], startedAt: new Date(0).toISOString(), completedAt: null };
      batches.push(b);
      return view(b);
    },
    liveActions: async (batchId) => live(batchId),
    async insertAction(batchId, a) {
      const row: StoredAction = { id: id(), batchId, ...a, createdAt: new Date(0).toISOString() };
      actions.push(row);
      return row;
    },
    async undoAction() {
      return false;
    },
    async setBatchCards(batchId, dishIds) {
      const b = batches.find((x) => x.id === batchId && x.completedAt === null);
      if (!b) return null;
      b.dishIds = [...dishIds];
      return view(b);
    },
    async discardBatch(batchId) {
      const i = batches.findIndex((x) => x.id === batchId && x.completedAt === null);
      if (i >= 0) batches.splice(i, 1);
    },
    async apply(batchId) {
      const b = batches.find((x) => x.id === batchId)!;
      if (live(batchId).length !== b.dishIds.length) throw new Error("not every card is swiped");
      b.completedAt = new Date(1).toISOString();
      return "snap-1";
    },
  };
  return { store, batches };
}

const emptyProfileStore: ProfileStore = {
  loadUserData: async () => ({ homeRegions: [], favourites: [], customFlavours: new Map(), heat: null, signals: [] }),
  latestSnapshots: async () => [],
  saveSnapshot: async () => {
    throw new Error("not used");
  },
};

function swipeSetup(dishes: readonly Dish[]) {
  const live = liveRules(dishes);
  const mem = memorySwipeStore();
  const deps: SwipeDeps = {
    eligibility: live.eligibility,
    catalog: async () => snapshotOf(dishes),
    store: () => mem.store,
    profileStore: () => emptyProfileStore,
    newSeed: () => "seed",
    warn: () => {},
  };
  return { deps, mem, live };
}

/** The catalog index in a swipeDish id ("S-7/ref" is 7). */
const indexOf = (dishId: string) => Number(dishId.slice(2, -4));

/**
 * 10 meal-eligible mains (5 with peanuts): one full first stack, no spares. Issue #266: a user with no answer gets the
 * 10-card onboarding stack from meal-eligible dishes only (AC-03-30, AC-12-11), so the old 6 / 2 / 2 roles are gone.
 */
function batchCatalog(): Dish[] {
  return Array.from({ length: 10 }, (_, i) => swipeDish(i, "main", i % 2 === 1 ? PEANUT : {}));
}

describe("the remaining Swipe cards are re-checked on every read (AC-03-24, AC-07-18, AC-05-15)", () => {
  it("[safety] adding Peanuts mid-batch removes the peanut cards that are still to come, before they show", async () => {
    const { deps, mem, live } = swipeSetup(batchCatalog());
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    expect(first.total).toBe(10);
    const peanutIds = new Set(batchCatalog().filter((_, i) => i % 2 === 1).map((d) => d.dishId));

    // Two cards swiped, then the user adds Peanuts in My rules.
    await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "want", input: "button" });
    await recordSwipe(deps, { batchId: first.batchId, position: 2, action: "nope", input: "button" });
    const swipedIds = first.cards.slice(0, 2).map((c) => c.dishId);
    live.setRules(makeRules(["peanut_free"]));

    const next = await getSwipeState(deps);
    if (next.kind !== "batch") throw new Error(`expected a batch, got ${next.kind}`);
    // Already swiped cards stay (they were shown); every remaining card fits the new rule.
    expect(next.cards.slice(0, 2).map((c) => c.dishId)).toEqual(swipedIds);
    const remaining = next.cards.filter((c) => c.action === null).map((c) => c.dishId);
    expect(remaining.length).toBeGreaterThan(0);
    expect(remaining.some((id) => peanutIds.has(id))).toBe(false);
    const expectedRemaining = first.cards.slice(2).map((c) => c.dishId).filter((id) => !peanutIds.has(id));
    expect(remaining).toEqual(expectedRemaining);
    expect(next.total).toBe(2 + expectedRemaining.length);
    // The stored batch shrank too, so applying it later needs only the cards that are left.
    expect(mem.batches[0]!.dishIds).toEqual(next.cards.map((c) => c.dishId));
  });

  it("[safety] the next card to swipe is never a card that breaks a rule added a moment ago", async () => {
    const { deps, live } = swipeSetup(batchCatalog());
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    live.setRules(makeRules(["peanut_free"]));
    // The client still shows the old card 1; the server records the swipe on the card that is really next.
    const after = await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "curious", input: "button" });
    if (after.kind !== "batch") throw new Error("expected a batch");
    for (const card of after.cards) expect(indexOf(card.dishId) % 2).toBe(0);
  });

  it("[safety] a remaining card with unknown composition for the new rule is removed too", async () => {
    const dishes = batchCatalog().map((d, i) => (i === 9 ? { ...d, dietary: { ...d.dietary, peanut_free: "unknown" as const } } : d));
    const { deps, live } = swipeSetup(dishes);
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    live.setRules(makeRules(["peanut_free"]));
    const next = await getSwipeState(deps);
    if (next.kind !== "batch") throw new Error("expected a batch");
    expect(next.cards.map((c) => c.dishId)).not.toContain(dishes[9]!.dishId);
  });

  it("applies the batch when every card that is left has been swiped", async () => {
    const { deps, live } = swipeSetup(batchCatalog());
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    const safeCount = first.cards.filter((c) => indexOf(c.dishId) % 2 === 0).length;
    live.setRules(makeRules(["peanut_free"]));
    let state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    expect(state.total).toBe(safeCount);
    for (let p = 1; p <= safeCount; p += 1) {
      state = await recordSwipe(deps, { batchId: first.batchId, position: p, action: "want", input: "button" });
    }
    // Issue #249 (AC-03-17): the shortened batch ends on the recap; Done applies it.
    expect(state.kind === "batch" && state.swiped === state.total).toBe(true);
    state = await finishBatch(deps, { batchId: first.batchId, answers: [] });
    expect(state.kind).toBe("applied");
  });

  it("[safety] when nothing is left to swipe and nothing was swiped, the batch is dropped and a new one built", async () => {
    const peanutOnly = batchCatalog().map((d) => ({ ...d, dietary: { ...d.dietary, peanut_free: "not_compatible" as const } }));
    const spares = [20, 21, 22].map((i) => swipeDish(i));
    const catalog: Dish[] = [...peanutOnly];
    const { deps, mem, live } = swipeSetup(catalog);
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    // New dishes reach the catalog, and the user adds Peanuts: every card of the open batch now breaks a rule.
    catalog.push(...spares);
    live.setRules(makeRules(["peanut_free"]));
    const next = await getSwipeState(deps);
    if (next.kind !== "batch") throw new Error(`expected a batch, got ${next.kind}`);
    expect(next.batchId).not.toBe(first.batchId);
    expect(next.cards.map((c) => c.dishId).sort()).toEqual(spares.map((d) => d.dishId).sort());
    expect(mem.batches).toHaveLength(1);
  });

  it("recheckBatchCards keeps swiped cards and drops only remaining ones that are not eligible", async () => {
    const dishes = [swipeDish(0), swipeDish(1, "main", PEANUT), swipeDish(2), swipeDish(3, "main", PEANUT)];
    const live = liveRules(dishes, makeRules(["peanut_free"]));
    const eligible = await getEligibleDishes(USER, "swipe", live.eligibility);
    const ids = dishes.map((d) => d.dishId);
    expect(recheckBatchCards(ids, 2, eligible)).toEqual({ dishIds: [ids[0], ids[1], ids[2]], dropped: [ids[3]] });
    expect(recheckBatchCards(ids, 0, eligible)).toEqual({ dishIds: [ids[0], ids[2]], dropped: [ids[1], ids[3]] });
  });
});
