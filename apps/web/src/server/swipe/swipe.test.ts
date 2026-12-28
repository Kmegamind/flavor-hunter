/**
 * Issue #72: the Swipe batch service (src/server/swipe/swipe.ts) with in-memory fakes for the store, the catalog,
 * the user's rules and the event store. tests/db/swipe.test.ts runs the Supabase store against the local stack
 * (resume, undo only within an unapplied batch, atomic apply).
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { NO_ROWS, withTaste, type SwipeActionRow, type TasteRows } from "../../../tests/taste/route-fixtures";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { ProfileSnapshot } from "../../engine/profile/types";
import type { Dish, MealRole, UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { AppEventRow } from "../events/log-event";
import type { ProfileStore } from "../profile/profile-service";
import type { SignalInput } from "../signals/signals";
import {
  finishBatch,
  getSwipeState,
  recordDetailOpened,
  recordPicksRefreshedChoice,
  recordSwipe,
  SwipeError,
  undoLastSwipe,
  type StoredAction,
  type SwipeDeps,
  type SwipeState,
  type SwipeStore,
} from "./swipe";

const USER = "11111111-1111-4111-8111-111111111111";

function dish(i: number, mealRole: MealRole = "main", extra: Parameters<typeof makeDish>[0] = {}): Dish {
  // A made-up two-letter code per dish, so no two cards share a country. Issue #266: the card stack needs the
  // taste-model fields (owner answer 3; distinct families, tests/taste/route-fixtures.ts).
  const code = `X${String.fromCharCode(65 + i)}`;
  return withTaste(makeDish({ dishId: `T-${i}/ref`, conceptId: `T-${i}`, countryCode: code, mealRole, ...extra }));
}

/**
 * 10 meal-eligible mains, a snack, a side and two desserts, plus a few spare mains: enough for the first stack of 10
 * (a user with no answer, AC-03-30, AC-12-11). Issue #266: the snack, side and desserts are not meal-eligible, so
 * they never show in Swipe (AC-03-30, #266 item 1); the 6 / 2 / 2 mix is retired (AC-03-01).
 */
function fullCatalog(extra: Dish[] = []): Dish[] {
  const roles: MealRole[] = ["main", "main", "main", "main", "main", "main", "snack", "side", "dessert", "dessert"];
  return [...roles.map((r, i) => dish(i, r)), ...[10, 11, 12, 13, 14, 15, 16].map((i) => dish(i)), ...extra];
}

/** The dishes of fullCatalog that may show in Swipe. */
const NOT_MEAL = new Set(["T-6/ref", "T-7/ref", "T-8/ref", "T-9/ref"]);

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

interface ApplyCall {
  batchId: string;
  signals: (SignalInput & { id: string; createdAt: string })[];
  snapshot: ProfileSnapshot;
}

/** An in-memory SwipeStore with the same rules as the tables: one open batch, one live action per position. */
function memoryStore() {
  const batches: { id: string; dishIds: string[]; startedAt: string; completedAt: string | null; order: number }[] = [];
  const actions: (StoredAction & { undoneAt: string | null })[] = [];
  const applied: ApplyCall[] = [];
  let failApply = false;
  let clock = Date.UTC(2026, 11, 18, 12, 0, 0);
  const tick = () => new Date((clock += 1000)).toISOString();
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const live = (batchId: string) =>
    actions.filter((a) => a.batchId === batchId && a.undoneAt === null).sort((a, b) => a.position - b.position);

  const store: SwipeStore = {
    async openBatch() {
      const b = batches.find((x) => x.completedAt === null);
      return b ? { id: b.id, dishIds: b.dishIds, startedAt: b.startedAt, completedAt: null } : null;
    },
    async history() {
      const done = batches.filter((b) => b.completedAt !== null);
      return {
        batchCount: batches.length,
        seenDishIds: batches.flatMap((b) => b.dishIds),
        curiousCount: done.flatMap((b) => live(b.id)).filter((a) => a.action === "curious").length,
      };
    },
    // Issue #266: lists and stamps reach the card stack through tasteRows (user_dish_lists, meal_logs), not here.
    ledgerDishIds: async () => [],
    stampedDishIds: async () => [],
    async createBatch(dishIds) {
      if (batches.some((b) => b.completedAt === null)) return null;
      const b = { id: id(), dishIds: [...dishIds], startedAt: tick(), completedAt: null, order: batches.length };
      batches.push(b);
      return { id: b.id, dishIds: b.dishIds, startedAt: b.startedAt, completedAt: null };
    },
    liveActions: async (batchId) =>
      live(batchId).map((a) => ({ id: a.id, batchId: a.batchId, position: a.position, dishId: a.dishId, action: a.action, input: a.input, createdAt: a.createdAt })),
    async insertAction(batchId, a) {
      const b = batches.find((x) => x.id === batchId);
      if (!b || b.completedAt !== null) return null;
      if (live(batchId).some((x) => x.position === a.position)) return null;
      const row = { id: id(), batchId, ...a, createdAt: tick(), undoneAt: null };
      actions.push(row);
      return { id: row.id, batchId, ...a, createdAt: row.createdAt };
    },
    async undoAction(actionId) {
      const a = actions.find((x) => x.id === actionId && x.undoneAt === null);
      const b = a && batches.find((x) => x.id === a.batchId);
      if (!a || !b || b.completedAt !== null) return false;
      a.undoneAt = tick();
      return true;
    },
    async setBatchCards(batchId, dishIds) {
      const b = batches.find((x) => x.id === batchId && x.completedAt === null);
      if (!b) return null;
      b.dishIds = [...dishIds];
      return { id: b.id, dishIds: b.dishIds, startedAt: b.startedAt, completedAt: null };
    },
    async discardBatch(batchId) {
      const i = batches.findIndex((x) => x.id === batchId && x.completedAt === null);
      if (i >= 0) batches.splice(i, 1);
    },
    async apply(batchId, signals, snapshot) {
      if (failApply) throw new Error("database down");
      const b = batches.find((x) => x.id === batchId);
      if (!b || b.completedAt !== null) return null;
      if (live(batchId).length !== b.dishIds.length) throw new Error("not every card is swiped");
      b.completedAt = tick();
      applied.push({ batchId, signals: [...signals], snapshot });
      return `snap-${applied.length}`;
    },
  };
  // Issue #356 (AC-03-39): the store read of undone actions at a card position (live ones are `liveActions`). Added
  // with Object.assign so this fake type-checks before the SwipeStore interface gains the method.
  Object.assign(store, {
    async hasUndoneAction(batchId: string, position: number) {
      return actions.some((a) => a.batchId === batchId && a.position === position && a.undoneAt !== null);
    },
  });
  /** Every swipe_actions row, undone ones too, with its batch's completed_at (what the taste model replays). */
  const rows = (): SwipeActionRow[] =>
    actions.map((a) => {
      const extra = a as { versionId?: string | null; reasons?: string[] };
      return {
        id: a.id,
        batch_id: a.batchId,
        position: a.position,
        dish_id: a.dishId,
        version_id: extra.versionId ?? a.dishId,
        action: a.action,
        reasons: extra.reasons ?? [],
        input: a.input,
        undone_at: a.undoneAt,
        created_at: a.createdAt,
        batch_completed_at: batches.find((b) => b.id === a.batchId)?.completedAt ?? null,
      };
    });
  return {
    store,
    batches,
    actions,
    applied,
    rows,
    failApply: (v: boolean) => {
      failApply = v;
    },
  };
}

const emptyProfileStore: ProfileStore = {
  loadUserData: async () => ({ homeRegions: [], favourites: [], customFlavours: new Map(), heat: null, signals: [] }),
  latestSnapshots: async () => [],
  saveSnapshot: async () => {
    throw new Error("the swipe service stores its snapshot through apply(), in the same transaction");
  },
};

function setup(
  options: {
    dishes?: Dish[];
    rules?: UserRules;
    /** The user's other rows (lists, meals, ...); swipe rows come from the memory store. */
    taste?: Partial<TasteRows>;
    signedIn?: boolean;
    badgeFails?: boolean;
  } = {},
) {
  const dishes = options.dishes ?? fullCatalog();
  const mem = memoryStore();
  const rules = { current: options.rules ?? makeRules() };
  const events: AppEventRow[] = [];
  const badged: string[] = [];
  const warnings: string[] = [];
  const catalog = snapshotOf(dishes);
  const deps: SwipeDeps = {
    eligibility: {
      sessionUserId: async () => (options.signedIn === false ? null : USER),
      userRules: async () => rules.current,
      catalog: async () => catalog,
      events: { lastEvent: async () => null, insert: async (r) => void events.push(r) },
      warn: () => {},
    },
    catalog: async () => catalog,
    store: () => mem.store,
    profileStore: () => emptyProfileStore,
    newSeed: () => "seed",
    warn: (m) => void warnings.push(m),
    async setMyTasteBadge(userId) {
      if (options.badgeFails) throw new Error("profiles unavailable");
      badged.push(userId);
    },
    // Issue #266: the rows the taste model replays (src/server/taste/taste-input.ts).
    tasteRows: async () => ({ ...NO_ROWS, ...options.taste, swipeActions: mem.rows() }),
  };
  const named = (name: string) => events.filter((e) => e.event_name === name);
  const setRules = (next: UserRules) => {
    rules.current = next;
  };
  return { deps, mem, events, named, setRules, badged, warnings };
}

/** Old buttons or shared-scale answers (issue #266, AC-03-31). */
type Kind = "nope" | "curious" | "want" | "eat" | "crave" | "would_order" | "wouldnt_order" | "no_impression";

async function swipeAll(deps: SwipeDeps, kinds: readonly Kind[]) {
  let state = await getSwipeState(deps);
  if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
  const batchId = state.batchId;
  // Until every card is answered, reading the total from the latest state: an onboarding No impression appends a
  // replacement card (AC-01-24, #250).
  let last: SwipeState = state;
  for (let i = 0; last.kind === "batch" && last.swiped < last.total; i += 1) {
    last = await recordSwipe(deps, { batchId, position: i + 1, action: kinds[i % kinds.length], input: "button" });
  }
  // Issue #249 (AC-03-17, AC-03-33): the last card opens the recap; Done applies the answers as swiped.
  if (last.kind !== "batch" || last.swiped !== last.total) throw new Error(`expected the recap, got ${last.kind}`);
  last = await finishBatch(deps, { batchId, answers: [] });
  state = await getSwipeState(deps);
  return { batchId, last, after: state };
}

describe("starting a batch (AC-03-01, AC-03-02)", () => {
  it("builds a batch of 10 from eligible dishes and logs swipe_batch_started", async () => {
    const { deps, named } = setup();
    const state = await getSwipeState(deps);
    expect(state.kind).toBe("batch");
    if (state.kind !== "batch") return;
    expect(state.total).toBe(10);
    expect(state.swiped).toBe(0);
    expect(state.canUndo).toBe(false);
    expect(state.cards.map((c) => c.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(named("swipe_batch_started")).toHaveLength(1);
    expect(named("swipe_batch_started")[0]?.props).toEqual({ batch_id: state.batchId, n_cards: 10, batch_index: 1 });
    expect(named("eligibility_summary")[0]?.props).toMatchObject({ surface: "swipe" });
    // Issue #266: meal-eligible dishes only (AC-03-30): no snack, side or dessert card.
    expect(state.cards.filter((c) => NOT_MEAL.has(c.dishId))).toEqual([]);
  });

  it("[safety] never puts a dish that breaks a rule, or with unknown composition for it, in a batch", async () => {
    const breaks = dish(20, "main", { dietary: { pork_free: "not_compatible" } });
    const unknown = dish(21, "main", { dietary: { pork_free: "unknown" } });
    const { deps } = setup({ dishes: [breaks, unknown, ...fullCatalog()], rules: makeRules(["pork_free"]) });
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    const ids = state.cards.map((c) => c.dishId);
    expect(ids).not.toContain(breaks.dishId);
    expect(ids).not.toContain(unknown.dishId);
    expect(ids).toHaveLength(10);
  });

  // Issue #266: lists and stamps are the user's rows (user_dish_lists, meal_logs) read by the taste model.
  const wantToEat = (dishId: string) => ({
    id: `list-${dishId}`,
    list: "want_to_eat" as const,
    dish_id: dishId,
    version_id: dishId,
    crave: false,
    source: "card" as const,
    created_at: "2026-12-17T12:00:00.000Z",
    removed_at: null,
  });
  const stamp = (dishId: string) => ({
    id: `meal-${dishId}`,
    dish_id: dishId,
    eaten_at: "2026-12-17T12:00:00.000Z",
    undone_at: null,
  });

  it("leaves out dishes in Want to eat or stamped (AC-03-02)", async () => {
    const all = fullCatalog();
    const listed = all[0]!.dishId;
    const stamped = all[1]!.dishId;
    const { deps } = setup({ dishes: all, taste: { lists: [wantToEat(listed)], meals: [stamp(stamped)] } });
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    const ids = state.cards.map((c) => c.dishId);
    expect(ids).not.toContain(listed);
    expect(ids).not.toContain(stamped);
  });

  it("shows out of cards when every eligible dish is already listed (AC-03-04, AC-03-20)", async () => {
    const only = dish(0);
    const { deps, named } = setup({ dishes: [only], taste: { lists: [wantToEat(only.dishId)] } });
    expect(await getSwipeState(deps)).toEqual({ kind: "out_of_cards" });
    expect(named("swipe_out_of_cards")).toHaveLength(1);
    expect(named("rules_empty_state")).toHaveLength(0);
  });

  it("[safety] shows the rules empty state, never a dish, when the rules leave no eligible dish (AC-07-16)", async () => {
    const dishes = [
      dish(0, "main", { dietary: { pork_free: "unknown" } }),
      dish(1, "main", { dietary: { pork_free: "not_compatible" } }),
      dish(2, "dessert", { dietary: { dairy_free: "not_compatible" } }),
    ];
    const { deps, mem, named } = setup({ dishes, rules: makeRules(["pork_free", "dairy_free"]) });
    expect(await getSwipeState(deps)).toEqual({ kind: "rules_empty" });
    expect(mem.batches).toHaveLength(0);
    expect(named("rules_empty_state").map((e) => e.props)).toEqual([{ surface: "swipe", n_rules: 2 }]);
    expect(named("swipe_out_of_cards")).toHaveLength(0);
  });

  it("[safety] shows the rules empty state when a new rule removes every card left in the batch (AC-07-16, AC-03-24)", async () => {
    const { deps, mem, named, setRules } = setup();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    // The user's rules now leave no dish in the catalog (every one marked Not for me).
    const all = (await deps.catalog()).dishes.map((d) => d.dishId);
    setRules({ ...makeRules(), notForMe: all });
    expect(await getSwipeState(deps)).toEqual({ kind: "rules_empty" });
    expect(mem.batches).toHaveLength(0);
    expect(named("rules_empty_state")).toHaveLength(1);
  });

  it("refuses a signed-out user", async () => {
    const { deps } = setup({ signedIn: false });
    await expect(getSwipeState(deps)).rejects.toMatchObject({ code: "signed_out" });
  });
});

// Issue #248: AC-03-21 (the one-time tip) is retired; AC-03-35 shows faint edge labels for the user's whole first batch
// ever, then never again. The server says which batch that is with `firstBatch` (it replaces `firstVisit`).
describe("the first batch ever: edge labels (AC-03-35; issue #248)", () => {
  type Batch = Extract<Awaited<ReturnType<typeof getSwipeState>>, { kind: "batch" }>;
  const firstBatchOf = (s: Awaited<ReturnType<typeof getSwipeState>>) =>
    s.kind === "batch" ? (s as Batch & { firstBatch?: unknown }).firstBatch : `not a batch: ${s.kind}`;

  it("marks the user's first batch as the first batch for the whole batch: before, between and after swipes, and on resume", async () => {
    const { deps } = setup();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    expect(firstBatchOf(first)).toBe(true);
    expect(firstBatchOf(await getSwipeState(deps))).toBe(true);

    const s1 = await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "crave", input: "button" });
    expect(firstBatchOf(s1)).toBe(true);
    const s2 = await recordSwipe(deps, { batchId: first.batchId, position: 2, action: "no_impression", input: "keyboard" });
    expect(firstBatchOf(s2)).toBe(true);
    // Resumed mid-batch (AC-03-05): still the first batch.
    expect(firstBatchOf(await getSwipeState(deps))).toBe(true);
    // An undo keeps it too.
    expect(firstBatchOf(await undoLastSwipe(deps, { batchId: first.batchId }))).toBe(true);
  });

  it("is not the first batch from the second batch on", async () => {
    const extra = [13, 14, 15, 16, 17, 18, 19, 20, 21, 22].map((i) => dish(i));
    const { deps } = setup({ dishes: fullCatalog(extra) });
    await swipeAll(deps, ["would_order"]);
    const second = await getSwipeState(deps);
    if (second.kind !== "batch") throw new Error(`expected a second batch, got ${second.kind}`);
    expect(second.swiped).toBe(0);
    expect(firstBatchOf(second)).toBe(false);
    const s1 = await recordSwipe(deps, { batchId: second.batchId, position: 1, action: "crave", input: "button" });
    expect(firstBatchOf(s1)).toBe(false);
  });

  it("no longer sends the retired tip flag `firstVisit` (AC-03-21 retired)", async () => {
    const { deps } = setup();
    const first = await getSwipeState(deps);
    expect(first).not.toHaveProperty("firstVisit");
  });
});

describe("resume and pending actions (AC-03-05, AC-03-11)", () => {
  it("stores a swipe as pending, advances progress, and resumes the same batch at the same card", async () => {
    const { deps, mem, named } = setup();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    // Issue #266: answers on the shared scale (AC-03-31); the old buttons are covered in swipe-engine.test.ts.
    const s1 = await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "crave", input: "gesture" });
    const s2 = await recordSwipe(deps, { batchId: first.batchId, position: 2, action: "no_impression", input: "keyboard" });
    expect(s2.kind === "batch" && s2.swiped).toBe(2);
    expect(s1.kind === "batch" && s1.canUndo).toBe(true);

    // Nothing is applied before the last card.
    expect(mem.applied).toEqual([]);

    const resumed = await getSwipeState(deps);
    expect(resumed.kind === "batch" && resumed.batchId).toBe(first.batchId);
    expect(resumed.kind === "batch" && resumed.swiped).toBe(2);
    if (resumed.kind !== "batch") return;
    // A new user's batch is the onboarding stack: the No impression drew one replacement card (AC-01-24, #250).
    expect(resumed.cards.map((c) => c.action)).toEqual(["crave", "no_impression", null, null, null, null, null, null, null, null, null]);
    expect(resumed.cards.slice(0, first.cards.length).map((c) => c.dishId)).toEqual(first.cards.map((c) => c.dishId));
    expect(named("swipe_batch_started")).toHaveLength(1);

    const action = named("swipe_action")[0];
    expect(action?.props).toEqual({
      batch_id: first.batchId,
      position: 1,
      dish_id: first.cards[0]!.dishId,
      action: "crave",
      input: "gesture",
      meal_role: expect.any(String),
    });
  });

  it("refuses a swipe for a card that is not next, or for another batch", async () => {
    const { deps } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await expect(recordSwipe(deps, { batchId: state.batchId, position: 2, action: "nope", input: "button" })).rejects.toMatchObject({
      code: "stale",
    });
    await expect(
      recordSwipe(deps, { batchId: "00000000-0000-4000-8000-0000000000ff", position: 1, action: "nope", input: "button" }),
    ).rejects.toMatchObject({ code: "stale" });
    await recordSwipe(deps, { batchId: state.batchId, position: 1, action: "nope", input: "button" });
    // A double tap of the same card is refused, not stored twice.
    await expect(recordSwipe(deps, { batchId: state.batchId, position: 1, action: "nope", input: "button" })).rejects.toBeInstanceOf(
      SwipeError,
    );
  });
});

describe("the detail sheet (AC-03-15, AC-03-16; issue #81)", () => {
  it("logs swipe_detail_opened with the card's dish, read from the batch on the server", async () => {
    const { deps, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await recordDetailOpened(deps, { batchId: state.batchId, position: 1 });
    expect(named("swipe_detail_opened").map((e) => e.props)).toEqual([{ dish_id: state.cards[0]!.dishId }]);
  });

  it("logs nothing for a card that is not in the batch in progress, or for a signed-out user", async () => {
    const { deps, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await expect(recordDetailOpened(deps, { batchId: state.batchId, position: 11 })).rejects.toMatchObject({ code: "stale" });
    const other = "00000000-0000-4000-8000-0000000000ff";
    await expect(recordDetailOpened(deps, { batchId: other, position: 1 })).rejects.toMatchObject({ code: "stale" });
    const signedOut = setup({ signedIn: false });
    await expect(recordDetailOpened(signedOut.deps, { batchId: state.batchId, position: 1 })).rejects.toMatchObject({
      code: "signed_out",
    });
    expect(named("swipe_detail_opened")).toEqual([]);
  });

  // Kept in #266 round 2: "I'm eating this now" stays an Eat this (AC-03-16, AC-11-48 table, AC-12-06), never a Crave.
  it("stores I'm eating this now as the card's eat action with input sheet (AC-03-16)", async () => {
    const { deps, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    const after = await recordSwipe(deps, { batchId: state.batchId, position: 1, action: "eat", input: "sheet" });
    expect(after.kind === "batch" && after.swiped).toBe(1);
    expect(after.kind === "batch" && after.cards[0]!.action).toBe("eat");
    expect(named("swipe_action")[0]?.props).toMatchObject({ action: "eat", input: "sheet" });
  });
});

describe("undo (AC-03-13, AC-03-14)", () => {
  it("removes the last action, steps progress back, and logs swipe_undone", async () => {
    const { deps, mem, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await recordSwipe(deps, { batchId: state.batchId, position: 1, action: "nope", input: "button" });
    await recordSwipe(deps, { batchId: state.batchId, position: 2, action: "want", input: "button" });

    const after = await undoLastSwipe(deps, { batchId: state.batchId });
    expect(after.kind === "batch" && after.swiped).toBe(1);
    expect(after.kind === "batch" && after.cards[1]?.action).toBeNull();
    expect(named("swipe_undone").map((e) => e.props)).toEqual([{ batch_id: state.batchId, position: 2 }]);
    // Undo keeps the row and marks it undone.
    expect(mem.actions.filter((a) => a.undoneAt !== null).map((a) => a.position)).toEqual([2]);

    // The card can be swiped again.
    // Issue #266: the old Curious button is stored as No impression (coordinator default, AC-11-48 table).
    const redo = await recordSwipe(deps, { batchId: state.batchId, position: 2, action: "curious", input: "button" });
    expect(redo.kind === "batch" && redo.cards[1]?.action).toBe("no_impression");
  });

  it("has nothing to undo before the first swipe", async () => {
    const { deps } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await expect(undoLastSwipe(deps, { batchId: state.batchId })).rejects.toMatchObject({ code: "nothing_to_undo" });
  });

  it("cannot reach into an applied batch", async () => {
    const { deps, mem } = setup();
    const { batchId } = await swipeAll(deps, ["want"]);
    expect(mem.applied).toHaveLength(1);
    await expect(undoLastSwipe(deps, { batchId })).rejects.toMatchObject({ code: "stale" });
    expect(mem.actions.every((a) => a.undoneAt === null)).toBe(true);
  });
});

// Issue #329 (AC-03-13; AC-03-38, coordinator default 2026-12-27): the undo request names the card whose swipe it
// undoes, so a retry that lands twice (a double tap, or a retry after a request that was stored but whose reply was
// lost) undoes that one swipe only and never reaches the swipe before it. Before this, the request carried only the
// batch id and the service undid whatever action was last, so a second landing undid the previous swipe too.
describe("undo is idempotent per card (issue #329; AC-03-13, AC-03-38)", () => {
  type UndoInput = Parameters<typeof undoLastSwipe>[1] & { readonly position: number };
  const undo = (deps: Parameters<typeof undoLastSwipe>[0], input: UndoInput) =>
    undoLastSwipe(deps, input as Parameters<typeof undoLastSwipe>[1]);

  it("a repeat of the same undo answers the current state and changes nothing", async () => {
    const { deps, mem, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await recordSwipe(deps, { batchId: state.batchId, position: 1, action: "nope", input: "button" });
    await recordSwipe(deps, { batchId: state.batchId, position: 2, action: "want", input: "button" });

    const first = await undo(deps, { batchId: state.batchId, position: 2 });
    expect(first.kind === "batch" && first.swiped).toBe(1);

    const again = await undo(deps, { batchId: state.batchId, position: 2 });
    expect(again.kind).toBe("batch");
    expect(again.kind === "batch" && again.swiped).toBe(1);
    expect(again.kind === "batch" && again.cards[0]?.action).not.toBeNull();
    expect(again.kind === "batch" && again.canUndo).toBe(true);
    // Card 1 keeps its answer; only card 2 was undone, once.
    expect(mem.actions.filter((a) => a.undoneAt !== null).map((a) => a.position)).toEqual([2]);
    expect(named("swipe_undone").map((e) => e.props)).toEqual([{ batch_id: state.batchId, position: 2 }]);
  });

  it("refuses (stale) an undo for a card that is not the last answered one, and changes nothing", async () => {
    const { deps, mem, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await recordSwipe(deps, { batchId: state.batchId, position: 1, action: "nope", input: "button" });
    await recordSwipe(deps, { batchId: state.batchId, position: 2, action: "want", input: "button" });

    await expect(undo(deps, { batchId: state.batchId, position: 1 })).rejects.toMatchObject({ code: "stale" });
    expect(mem.actions.every((a) => a.undoneAt === null)).toBe(true);
    expect(named("swipe_undone")).toHaveLength(0);
  });
});

// Issue #356 (AC-03-39, coordinator default pending): an Undo for a card position that has never had a swipe in the
// batch (no live and no undone action there, e.g. a card not reached yet) is refused as stale (HTTP 409 through the
// handler's existing stale mapping), changes nothing and writes no event; the client reloads the batch. Only a position
// whose swipe is already undone keeps the AC-03-38 answer (the unchanged current state). Needs the store read
// `hasUndoneAction(batchId, position)`.
describe("undo of a card that never had a swipe is stale (issue #356; AC-03-39)", () => {
  type UndoInput = Parameters<typeof undoLastSwipe>[1] & { readonly position: number };
  const undo = (deps: Parameters<typeof undoLastSwipe>[0], input: UndoInput) =>
    undoLastSwipe(deps, input as Parameters<typeof undoLastSwipe>[1]);

  it("a card not reached yet: stale, nothing undone, no swipe_undone event, the batch unchanged", async () => {
    const { deps, mem, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await recordSwipe(deps, { batchId: state.batchId, position: 1, action: "would_order", input: "button" });

    await expect(undo(deps, { batchId: state.batchId, position: 3 })).rejects.toMatchObject({ code: "stale" });
    expect(mem.actions.every((a) => a.undoneAt === null)).toBe(true);
    expect(named("swipe_undone")).toHaveLength(0);
    const after = await getSwipeState(deps);
    expect(after.kind === "batch" && after.swiped).toBe(1);
    expect(after.kind === "batch" && after.cards[0]?.action).toBe("would_order");
  });

  it("an Undo before any swipe in the batch names a card with no action: stale, not the unchanged state", async () => {
    const { deps, mem, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await expect(undo(deps, { batchId: state.batchId, position: 1 })).rejects.toMatchObject({ code: "stale" });
    expect(mem.actions).toHaveLength(0);
    expect(named("swipe_undone")).toHaveLength(0);
  });

  it("control: the same card after its swipe was undone keeps the AC-03-38 answer (unchanged state, no error)", async () => {
    const { deps, mem, named } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    await recordSwipe(deps, { batchId: state.batchId, position: 1, action: "would_order", input: "button" });
    await recordSwipe(deps, { batchId: state.batchId, position: 2, action: "crave", input: "button" });
    await undo(deps, { batchId: state.batchId, position: 2 });
    const again = await undo(deps, { batchId: state.batchId, position: 2 });
    expect(again.kind === "batch" && again.swiped).toBe(1);
    expect(mem.actions.filter((a) => a.undoneAt !== null).map((a) => a.position)).toEqual([2]);
    expect(named("swipe_undone")).toHaveLength(1);
  });
});

describe("apply at Done on the recap (AC-03-17; issue #249)", () => {
  it("applies the pending actions in one update and returns what changed", async () => {
    // Five more mains: the onboarding batch below takes 13 of the catalog's 13 meal dishes (#250), and the next visit
    // must still find new ones.
    const { deps, mem, named } = setup({ dishes: fullCatalog([17, 18, 19, 20, 21].map((i) => dish(i))) });
    // Issue #266: answers on the shared scale (AC-03-31). The swipe_actions rows are what the taste model replays
    // (AC-12-08), so which signals apply writes is not pinned here; the batch is applied once, with a snapshot.
    const { batchId, last, after } = await swipeAll(deps, ["wouldnt_order", "would_order", "no_impression", "crave"]);

    expect(last.kind).toBe("applied");
    if (last.kind !== "applied") return;
    expect(last.batchId).toBe(batchId);
    expect(last.refresh.snapshotId).toBe("snap-1");
    expect(typeof last.refresh.steady).toBe("boolean");
    expect(Array.isArray(last.refresh.changedDims)).toBe(true);

    expect(mem.applied).toHaveLength(1);
    expect(mem.applied[0]!.batchId).toBe(batchId);
    expect(mem.batches.find((b) => b.id === batchId)?.completedAt).not.toBeNull();

    const completed = named("swipe_batch_completed");
    expect(completed).toHaveLength(1);
    // A new user's batch is the onboarding stack: each No impression draws a replacement, at most
    // ONBOARDING_REPLACEMENTS_MAX (AC-01-24, #250), so 13 cards. Positions 1..13 cycle the four answers: 4 Wouldn't
    // order (1, 5, 9, 13), 3 Would order (2, 6, 10), 3 No impression (3, 7, 11), 3 Crave (4, 8, 12).
    expect(completed[0]?.props).toMatchObject({
      batch_id: batchId,
      counts: { wouldnt_order: 4, would_order: 3, no_impression: 3, crave: 3 },
    });
    expect(typeof completed[0]?.props.duration_ms).toBe("number");

    // The next visit starts a new batch with none of the seen dishes.
    expect(after.kind).toBe("batch");
  });

  it("keeps the batch open on the recap when apply fails, and Done applies it on the next try (AC-03-17, AC-03-05)", async () => {
    const { deps, mem } = setup();
    mem.failApply(true);
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    for (let p = 1; p <= 10; p += 1) {
      await recordSwipe(deps, { batchId: state.batchId, position: p, action: "want", input: "button" });
    }
    await expect(finishBatch(deps, { batchId: state.batchId, answers: [] })).rejects.toThrow("database down");
    expect(mem.applied).toEqual([]);
    expect(mem.batches[0]?.completedAt).toBeNull();

    mem.failApply(false);
    // The next visit resumes on the recap (every card answered); nothing is applied by reading.
    const resumed = await getSwipeState(deps);
    expect(resumed.kind === "batch" && resumed.swiped === resumed.total).toBe(true);
    expect(mem.applied).toEqual([]);
    const retried = await finishBatch(deps, { batchId: state.batchId, answers: [] });
    expect(retried.kind).toBe("applied");
    expect(mem.applied).toHaveLength(1);
  });

  // Issue #266 (AC-03-03 revised): Crave and Would order answers unlock gated dishes; Curious (now No impression)
  // no longer counts. Exactly 10 ungated mains, so the second batch can only hold gated dishes.
  const gatedCatalog = () => {
    const gated = [20, 21, 22].map((i) => dish(i, "main", { isGated: true }));
    const ungated = Array.from({ length: 10 }, (_, i) => dish(30 + i));
    return { gated, dishes: [...gated, ...ungated] };
  };

  it("counts Would order answers from applied batches toward the gated unlock (AC-03-03)", async () => {
    const { gated, dishes } = gatedCatalog();
    const { deps } = setup({ dishes });
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    expect(first.cards.some((c) => gated.some((g) => g.dishId === c.dishId))).toBe(false);
    await swipeAll(deps, ["would_order"]);
    const second = await getSwipeState(deps);
    if (second.kind !== "batch") throw new Error(`expected a batch, got ${second.kind}`);
    expect(second.cards.length).toBeGreaterThan(0);
    expect(second.cards.every((c) => gated.some((g) => g.dishId === c.dishId))).toBe(true);
  });

  it("does not count Curious (No impression) toward the gated unlock (AC-03-03)", async () => {
    const { dishes } = gatedCatalog();
    const { deps } = setup({ dishes });
    await swipeAll(deps, ["curious"]);
    const second = await getSwipeState(deps);
    // Still locked, and every ungated dish is in its No impression cooldown (AC-03-32).
    expect(second).toEqual({ kind: "out_of_cards" });
  });
});

describe("Picks Refreshed (issue #82; AC-03-18, AC-03-19)", () => {
  it("returns the sheet's words with the applied batch, consistent with steady", async () => {
    const { deps } = setup();
    const { last } = await swipeAll(deps, ["want"]);
    if (last.kind !== "applied") throw new Error("expected applied");
    const { refresh } = last;
    expect(refresh.lines.length).toBeGreaterThanOrEqual(1);
    expect(refresh.lines.length).toBeLessThanOrEqual(2);
    // The band row is retired (DESIGN 6.6 step 4); the lines are the whole sheet content.
    if (refresh.steady) expect(refresh.lines).toEqual(["Your taste is steady. Your picks are still a good fit."]);
    for (const line of refresh.lines) expect(line).not.toMatch(/\d/);
  });

  it("logs picks_refreshed_shown once with batch_id, n_changed_dims and steady", async () => {
    const { deps, named } = setup();
    const { batchId, last, after } = await swipeAll(deps, ["nope", "want"]);
    if (last.kind !== "applied") throw new Error("expected applied");
    expect(after.kind).toBe("batch");
    const shown = named("picks_refreshed_shown");
    expect(shown).toHaveLength(1);
    expect(shown[0]?.props).toEqual({
      batch_id: batchId,
      n_changed_dims: last.refresh.steady ? 0 : expect.any(Number),
      steady: last.refresh.steady,
    });
  });

  it("turns the My Taste badge on when the batch is applied, never before", async () => {
    const { deps, badged } = setup();
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error("expected a batch");
    for (let p = 1; p < 10; p += 1) {
      await recordSwipe(deps, { batchId: state.batchId, position: p, action: "want", input: "button" });
    }
    expect(badged).toEqual([]);
    await recordSwipe(deps, { batchId: state.batchId, position: 10, action: "want", input: "button" });
    // The last card opens the recap: still no badge until Done (AC-03-17, AC-03-19).
    expect(badged).toEqual([]);
    await finishBatch(deps, { batchId: state.batchId, answers: [] });
    expect(badged).toEqual([USER]);
  });

  it("still shows Picks Refreshed when the badge cannot be written", async () => {
    const { deps, warnings } = setup({ badgeFails: true });
    const { last } = await swipeAll(deps, ["want"]);
    expect(last.kind).toBe("applied");
    expect(warnings.some((w) => w.includes("My Taste badge"))).toBe(true);
  });

  it("logs the choice as picks_refreshed_choice", async () => {
    const { deps, named } = setup();
    for (const choice of ["see_new_picks", "keep_swiping", "dismissed"] as const) {
      await recordPicksRefreshedChoice(deps, { choice });
    }
    expect(named("picks_refreshed_choice").map((e) => e.props)).toEqual([
      { choice: "see_new_picks" },
      { choice: "keep_swiping" },
      { choice: "dismissed" },
    ]);
  });

  it("needs a signed-in user for the choice", async () => {
    const { deps } = setup({ signedIn: false });
    await expect(recordPicksRefreshedChoice(deps, { choice: "dismissed" })).rejects.toMatchObject({ code: "signed_out" });
  });
});
