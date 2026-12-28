/**
 * Issue #266: the Swipe service (src/server/swipe/swipe.ts) builds its batches with the taste-model card stack
 * (src/engine/swipe/card-stack.ts, #243) instead of the old src/engine/swipe/batch.ts.
 *
 * Specs: docs/features/03-swipe.md AC-03-02, AC-03-04, AC-03-30, AC-03-31, AC-03-32, AC-03-36;
 * docs/features/12-taste-model.md AC-12-05, AC-12-08, AC-12-10, AC-12-11, AC-12-12, AC-12-25;
 * docs/features/11-data-model.md AC-11-48, AC-11-49; docs/features/07-dietary-safety.md; PRD rule 4.
 *
 * Real code paths: dish rows go through the real catalog snapshot and the real shared eligibility entry point; only
 * the stores are in-memory. The user's rows (old and shared-scale swipe rows, feedback, signals, lists) reach the
 * service through `tasteRows` in their table shapes (apps/web/tests/taste/route-fixtures.ts), and the clock through
 * `now`. Every constant comes from src/engine/config/taste-constants.ts. Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  NO_ROWS,
  addDays,
  dishRow,
  feedbackRow,
  mains,
  signalRow,
  snapshotFromRows,
  swipeRow,
  versionChoiceRow,
  type DishListRow,
  type RowArgs,
  type SwipeActionRow,
  type TasteRows,
} from "../../../tests/taste/route-fixtures";
import { TASTE_CONSTANTS as K } from "../../engine/config/taste-constants";
import { makeRules } from "../../engine/eligibility/test-fixtures";
import { MAIN_LABELS, mainTagId } from "../../engine/taste/tags";import type { UserRules } from "../../engine/types";
import type { DishRow } from "../catalog/snapshot";
import type { AppEventRow } from "../events/log-event";
import type { ProfileStore } from "../profile/profile-service";
import { finishBatch, getSwipeState, recordSwipe, undoLastSwipe, type RecordSwipeInput, type SwipeDeps, type SwipeState, type SwipeStore } from "./swipe";

const USER = "11111111-1111-4111-8111-111111111111";
/** The day the seeded history was answered; the tests move `now` from here. */
const T0 = "2026-09-01T12:00:00.000Z";
const BEFORE_T0 = addDays(T0, -1);

type Answer = "crave" | "would_order" | "wouldnt_order" | "no_impression";

interface MemAction {
  id: string;
  batchId: string;
  position: number;
  dishId: string;
  versionId: string | null;
  action: string;
  reasons: string[];
  input: string;
  createdAt: string;
  undoneAt: string | null;
}
interface MemBatch {
  id: string;
  dishIds: string[];
  startedAt: string;
  completedAt: string | null;
}

/**
 * One user's swipe_batches and swipe_actions in memory, with the table rules (one open batch, one live action per
 * position, an applied batch is never changed). Seeded history rows become applied batches of one card each.
 */
function memoryStore(seed: readonly SwipeActionRow[], nowMs: () => number) {
  const batches: MemBatch[] = [];
  const actions: MemAction[] = [];
  // Rows are stamped at the test's clock (round 3: a fixed 2026-12-24 stamp put answers after T0, so "T0 + 120 days"
  // was still inside the No impression cooldown), one second apart so their order stays strict.
  let last = 0;
  const tick = () => new Date((last = Math.max(last + 1000, nowMs()))).toISOString();
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  for (const r of seed) {
    batches.push({ id: r.batch_id, dishIds: [r.dish_id], startedAt: r.created_at, completedAt: r.batch_completed_at });
    actions.push({
      id: r.id,
      batchId: r.batch_id,
      position: 1,
      dishId: r.dish_id,
      versionId: r.version_id,
      action: r.action,
      reasons: [...r.reasons],
      input: r.input,
      createdAt: r.created_at,
      undoneAt: r.undone_at,
    });
  }
  const live = (batchId: string) =>
    actions.filter((a) => a.batchId === batchId && a.undoneAt === null).sort((a, b) => a.position - b.position);
  const view = (b: MemBatch) => ({ id: b.id, dishIds: [...b.dishIds], startedAt: b.startedAt, completedAt: b.completedAt });

  const store: SwipeStore = {
    async openBatch() {
      const b = batches.find((x) => x.completedAt === null);
      return b ? view(b) : null;
    },
    async history() {
      return {
        batchCount: batches.length,
        seenDishIds: batches.flatMap((b) => b.dishIds),
        curiousCount: 0,
      };
    },
    ledgerDishIds: async () => [],
    stampedDishIds: async () => [],
    async createBatch(dishIds) {
      if (batches.some((b) => b.completedAt === null)) return null;
      const b: MemBatch = { id: id(), dishIds: [...dishIds], startedAt: tick(), completedAt: null };
      batches.push(b);
      return view(b);
    },
    liveActions: async (batchId) =>
      live(batchId).map((a) => ({
        id: a.id,
        batchId: a.batchId,
        position: a.position,
        dishId: a.dishId,
        action: a.action as never,
        input: a.input as never,
        createdAt: a.createdAt,
      })),
    async insertAction(batchId, a) {
      const b = batches.find((x) => x.id === batchId);
      if (!b || b.completedAt !== null) return null;
      if (live(batchId).some((x) => x.position === a.position)) return null;
      const extra = a as { versionId?: string | null; version_id?: string | null; reasons?: string[] };
      const row: MemAction = {
        id: id(),
        batchId,
        position: a.position,
        dishId: a.dishId,
        versionId: extra.versionId ?? extra.version_id ?? a.dishId,
        action: a.action,
        reasons: extra.reasons ?? [],
        input: a.input,
        createdAt: tick(),
        undoneAt: null,
      };
      actions.push(row);
      return { id: row.id, batchId, position: a.position, dishId: a.dishId, action: a.action, input: a.input, createdAt: row.createdAt };
    },
    async undoAction(actionId) {
      const a = actions.find((x) => x.id === actionId && x.undoneAt === null);
      const b = a && batches.find((x) => x.id === a.batchId);
      if (!a || !b || b.completedAt !== null) return false;
      a.undoneAt = tick();
      return true;
    },
    // Issue #356 (AC-01-27): a card-list write is compare-and-set. With `expected` (the list the caller read), it writes
    // only while the stored list is still exactly that one and otherwise changes nothing (null), as the Supabase store's
    // conditional update on `dish_ids` does.
    async setBatchCards(batchId, dishIds, expected?: readonly string[]) {
      const b = batches.find((x) => x.id === batchId && x.completedAt === null);
      if (!b) return null;
      if (expected !== undefined && (expected.length !== b.dishIds.length || expected.some((id, i) => id !== b.dishIds[i]))) {
        return null;
      }
      b.dishIds = [...dishIds];
      return view(b);
    },
    async discardBatch(batchId) {
      const i = batches.findIndex((x) => x.id === batchId && x.completedAt === null);
      if (i >= 0) batches.splice(i, 1);
    },
    // Signals and snapshot are the implementation's business here; the store only applies the batch.
    async apply(batchId) {
      const b = batches.find((x) => x.id === batchId);
      if (!b || b.completedAt !== null) return null;
      if (live(batchId).length !== b.dishIds.length) throw new Error("not every card is swiped");
      b.completedAt = tick();
      return `snap-${batchId}`;
    },
  };

  /** Every swipe_actions row (undone ones too) with its batch's completed_at, as the table holds it. */
  const rows = (): SwipeActionRow[] =>
    actions.map((a) => ({
      id: a.id,
      batch_id: a.batchId,
      position: a.position,
      dish_id: a.dishId,
      version_id: a.versionId,
      action: a.action,
      reasons: a.reasons,
      input: a.input,
      undone_at: a.undoneAt,
      created_at: a.createdAt,
      batch_completed_at: batches.find((b) => b.id === a.batchId)?.completedAt ?? null,
    }));
  return { store, rows };
}

const emptyProfileStore: ProfileStore = {
  loadUserData: async () => ({ homeRegions: [], favourites: [], customFlavours: new Map(), heat: null, signals: [] }),
  latestSnapshots: async () => [],
  saveSnapshot: async () => {
    throw new Error("the swipe service stores its snapshot through apply(), in the same transaction");
  },
};

interface Setup {
  readonly dishes: readonly DishRow[];
  readonly rules?: UserRules;
  /** History: swipe rows (old or shared scale), as stored. */
  readonly swipes?: readonly SwipeActionRow[];
  /** Everything else the user has (feedback, signals, lists, homes ...). */
  readonly taste?: Partial<TasteRows>;
  readonly now?: string;
}

function setup(s: Setup) {
  // `setDishes` republishes the catalog mid-test (round 4: a dish turns relabel_pending after it was answered).
  let catalog = snapshotFromRows(s.dishes);
  const setDishes = (rows: readonly DishRow[]) => {
    catalog = snapshotFromRows(rows);
  };
  const clock = { now: s.now ?? addDays(T0, 1) };
  const mem = memoryStore(s.swipes ?? [], () => Date.parse(clock.now));
  const events: AppEventRow[] = [];
  const tasteRows = async (userId: string): Promise<TasteRows> => {
    if (userId !== USER) throw new Error("tasteRows read for another user");
    return { ...NO_ROWS, ...s.taste, swipeActions: mem.rows() };
  };
  const base: SwipeDeps = {
    eligibility: {
      sessionUserId: async () => USER,
      userRules: async () => s.rules ?? makeRules(),
      catalog: async () => catalog,
      events: { lastEvent: async () => null, insert: async (r) => void events.push(r) },
      warn: () => {},
    },
    catalog: async () => catalog,
    store: () => mem.store,
    profileStore: () => emptyProfileStore,
    newSeed: () => "seed-266",
    warn: () => {},
  };
  // The #266 dependencies (see tests/taste/route-fixtures.ts): the user's rows and the clock.
  const deps: SwipeDeps = Object.assign(base, { tasteRows, now: () => new Date(clock.now) });
  return { deps, mem, clock, events, setDishes };
}

/**
 * One card answer. Issue #249 (AC-03-17, AC-03-33): the last card opens the recap; these tests then tap Done with no
 * change, which applies the answers as swiped.
 */
async function answer(deps: SwipeDeps, batchId: string, position: number, kind: Answer | string): Promise<SwipeState> {
  const state = await recordSwipe(deps, { batchId, position, action: kind as RecordSwipeInput["action"], input: "button" });
  if (state.kind === "batch" && state.swiped === state.total) return finishBatch(deps, { batchId, answers: [] });
  return state;
}

function cardsOf(state: SwipeState): string[] {
  if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
  return state.cards.map((c) => c.dishId);
}

/**
 * Swipes batch after batch, answering every card with `kinds` (cycled), until out of cards. Returns each batch's
 * cards and how the run ended.
 */
async function swipeUntilOut(deps: SwipeDeps, kinds: readonly Answer[] = ["would_order"], maxBatches = 12) {
  const batches: string[][] = [];
  for (let i = 0; i < maxBatches; i += 1) {
    const state = await getSwipeState(deps);
    if (state.kind === "applied") continue;
    if (state.kind !== "batch") return { batches, end: state.kind };
    batches.push(state.cards.map((c) => c.dishId));
    for (let p = state.swiped + 1; p <= state.total; p += 1) await answer(deps, state.batchId, p, kinds[(p - 1) % kinds.length]!);
  }
  return { batches, end: "still_going" as const };
}

/** Three answered dishes from earlier batches, so every test batch is a later batch (AC-12-11), not onboarding. */
function priorAnswers(start: number) {
  const dishes = mains("P", 3, start);
  const swipes = dishes.map((d) => swipeRow(d.dish_id, "would_order", addDays(BEFORE_T0, -2)));
  return { dishes, swipes };
}

describe("Swipe batches come from the card stack (AC-03-30, AC-12-11; issue #266 item 1)", () => {
  it("a later batch holds SWIPE_BATCH_SIZE meal-eligible cards; no dessert, side or other non-meal dish ever shows", async () => {
    const meals = mains("M", 8, 0);
    const desserts = mains("D", 3, 11, { mealRole: "dessert" });
    const sides = mains("S", 1, 14, { mealRole: "side" });
    const snacks = mains("N", 2, 15, { mealRole: "snack", mealEligible: false });
    const prior = priorAnswers(8);
    const { deps } = setup({ dishes: [...meals, ...desserts, ...sides, ...snacks, ...prior.dishes], swipes: prior.swipes });

    const first = await getSwipeState(deps);
    expect(first.kind).toBe("batch");
    expect(cardsOf(first)).toHaveLength(K.SWIPE_BATCH_SIZE);

    const run = await swipeUntilOut(deps);
    const shown = run.batches.flat();
    const mealIds = meals.map((d) => d.dish_id);
    // 8 meal-eligible unseen dishes: one full batch of SWIPE_BATCH_SIZE (5), then the 3 left (AC-03-04).
    expect(run.batches.map((b) => b.length)).toEqual([K.SWIPE_BATCH_SIZE, mealIds.length - K.SWIPE_BATCH_SIZE]);
    expect([...shown].sort()).toEqual([...mealIds].sort());
    expect(run.end).toBe("out_of_cards");
  });
});

describe("the 10 starter cards for a user with no live answer (AC-12-11, AC-03-30; owner decision 2026-12-25; #266 round 6)", () => {
  // The AC-12-11 example: a user whose only rows are favourites, two Want to eat saves and one "I'm eating this" (a
  // meal) gets the onboarding stack of ONBOARDING_CARDS. It applies like any batch (the normal recap, AC-03-33), and
  // the stack after it is a later batch of SWIPE_BATCH_SIZE. Pool: 20 meal-eligible mains.
  const pool = mains("M", 20, 0);
  const [fav, save1, save2, eaten] = pool;
  const list = (d: DishRow, i: number): DishListRow => ({
    id: `list-${i}`,
    list: "want_to_eat",
    dish_id: d.dish_id,
    version_id: d.dish_id,
    crave: false,
    source: "swipe",
    created_at: BEFORE_T0,
    removed_at: null,
  });
  const taste: Partial<TasteRows> = {
    favourites: [{ dish_id: fav!.dish_id, created_at: BEFORE_T0 }],
    lists: [list(save1!, 1), list(save2!, 2)],
    meals: [{ id: "meal-1", dish_id: eaten!.dish_id, eaten_at: BEFORE_T0, undone_at: null }],
  };

  it("gets ONBOARDING_CARDS starter cards, applied with the normal recap, then a later batch of SWIPE_BATCH_SIZE", async () => {
    const { deps } = setup({ dishes: pool, taste, now: T0 });
    const first = await getSwipeState(deps);
    expect(first.kind).toBe("batch");
    if (first.kind !== "batch") return;
    expect(first.total).toBe(K.ONBOARDING_CARDS);
    // Saved and eaten dishes never show in Swipe (AC-03-02).
    for (const d of [save1!, save2!, eaten!]) expect(cardsOf(first)).not.toContain(d.dish_id);

    let last: SwipeState = first;
    for (let p = 1; p <= first.total; p += 1) last = await answer(deps, first.batchId, p, "would_order");
    expect(last.kind).toBe("applied");
    if (last.kind !== "applied") return;
    expect(last.refresh.lines.length).toBeGreaterThanOrEqual(1);

    const next = await getSwipeState(deps);
    expect(next.kind).toBe("batch");
    if (next.kind === "batch") expect(next.total).toBe(K.SWIPE_BATCH_SIZE);
  });
});

describe("No impression comes back after its cooldown (AC-03-02, AC-03-32, AC-12-12; issue #266 item 1)", () => {
  // The only unanswered dish is NI; everything else in the catalog has a live Would order answer.
  const prior = priorAnswers(0);
  const NI = mains("I", 1, 5)[0]!;
  const dishes = [...prior.dishes, NI];
  const noImpression = (at: string) => swipeRow(NI.dish_id, "no_impression", at);

  it("stays out during the cooldown (out of cards on day NO_IMPRESSION_COOLDOWN_DAYS - 1)", async () => {
    const { deps } = setup({ dishes, swipes: [...prior.swipes, noImpression(T0)], now: addDays(T0, K.NO_IMPRESSION_COOLDOWN_DAYS - 1) });
    expect(await getSwipeState(deps)).toEqual({ kind: "out_of_cards" });
  });

  it("comes back on the day its cooldown ends", async () => {
    const { deps } = setup({ dishes, swipes: [...prior.swipes, noImpression(T0)], now: addDays(T0, K.NO_IMPRESSION_COOLDOWN_DAYS) });
    expect(cardsOf(await getSwipeState(deps))).toEqual([NI.dish_id]);
  });

  it("comes back for its last re-ask: NO_IMPRESSION_MAX_REASKS re-asks are allowed", async () => {
    // Asked once and re-asked MAX_REASKS - 1 times so far: one more re-ask is allowed.
    const asked = Array.from({ length: K.NO_IMPRESSION_MAX_REASKS }, (_, i) => noImpression(addDays(T0, i * K.NO_IMPRESSION_COOLDOWN_DAYS)));
    const last = addDays(T0, (K.NO_IMPRESSION_MAX_REASKS - 1) * K.NO_IMPRESSION_COOLDOWN_DAYS);
    const { deps } = setup({ dishes, swipes: [...prior.swipes, ...asked], now: addDays(last, K.NO_IMPRESSION_COOLDOWN_DAYS) });
    expect(cardsOf(await getSwipeState(deps))).toEqual([NI.dish_id]);
  });

  it("never comes back after NO_IMPRESSION_MAX_REASKS re-asks", async () => {
    // Asked once and re-asked MAX_REASKS times: 1 + MAX_REASKS No impression answers in all.
    const asked = Array.from({ length: K.NO_IMPRESSION_MAX_REASKS + 1 }, (_, i) =>
      noImpression(addDays(T0, i * K.NO_IMPRESSION_COOLDOWN_DAYS)),
    );
    const { deps } = setup({ dishes, swipes: [...prior.swipes, ...asked], now: addDays(T0, 10 * K.NO_IMPRESSION_COOLDOWN_DAYS) });
    expect(await getSwipeState(deps)).toEqual({ kind: "out_of_cards" });
  });
});

describe("[safety] Swipe never shows a dish that breaks a rule, has unknown composition, or is relabel_pending", () => {
  const safe = mains("M", 6, 0);
  const breaks = mains("B", 1, 6, { dietary: { pork_free: "not_compatible" } });
  const unknown = mains("U", 1, 7, { dietary: { pork_free: "unknown" } });
  const pending = mains("R", 2, 8, { source: "relabel_pending" });
  const prior = priorAnswers(10);
  const dishes = [...safe, ...breaks, ...unknown, ...pending, ...prior.dishes];
  const ids = (rows: readonly DishRow[]) => rows.map((r) => r.dish_id);

  it("with pork_free: across every batch until out of cards, only the safe dishes show (AC-07-17, AC-11-49)", async () => {
    const { deps } = setup({ dishes, rules: makeRules(["pork_free"]), swipes: prior.swipes });
    const run = await swipeUntilOut(deps, ["would_order", "wouldnt_order", "no_impression", "crave"]);
    const shown = run.batches.flat();
    for (const bad of [...ids(breaks), ...ids(unknown), ...ids(pending)]) expect(shown).not.toContain(bad);
    expect([...shown].sort()).toEqual(ids(safe).sort());
  });

  it("with no rules at all: a relabel_pending dish still never shows (AC-11-49)", async () => {
    const { deps } = setup({ dishes, swipes: prior.swipes });
    const run = await swipeUntilOut(deps);
    const shown = run.batches.flat();
    for (const bad of ids(pending)) expect(shown).not.toContain(bad);
    expect([...shown].sort()).toEqual([...ids(safe), ...ids(breaks), ...ids(unknown)].sort());
  });

  it("an old Too spicy (card too_much chili_heat) sets a heat ceiling: a hotter dish never shows (AC-11-48, AC-12-05, AC-12-12)", async () => {
    const hot = mains("H", 1, 6, { dims: { chili_heat: 0.8 } })[0]!;
    const hotter = mains("X", 1, 7, { dims: { chili_heat: 0.9 } })[0]!;
    const { deps } = setup({
      dishes: [...safe, hot, hotter, ...prior.dishes],
      swipes: prior.swipes,
      // Ceiling = 0.8 - CEIL_MARGIN (0.05) = 0.75 (no anchor is that hot); 0.9 > 0.75, so `hotter` is dropped.
      taste: { signals: [signalRow(hot.dish_id, "too_much", "card", { dimension: "chili_heat", created_at: BEFORE_T0 })] },
    });
    const shown = (await swipeUntilOut(deps)).batches.flat();
    expect(shown).not.toContain(hotter.dish_id);
    // The Too spicy dish itself reads as Wouldn't order: answered, so it is not a new card either (AC-12-25).
    expect(shown).not.toContain(hot.dish_id);
    expect([...shown].sort()).toEqual(ids(safe).sort());
  });
});

// AC-11-42 (owner answer 3, 2026-12-25; #292 coordinator default): a catalog dish without one of its taste-model
// fields is hidden on Swipe. taste-input.test.ts checks that such a row has no engine row; this checks the surface.
describe("Swipe never shows a dish whose taste-model fields are incomplete (AC-11-42, owner answer 3)", () => {
  const REQUIRED = [
    "pattern",
    "carrier",
    "main_ingredient",
    "main_seasoned",
    "eat_format",
    "crisp_element",
    "flavour_sources",
    "meal_eligible",
  ] as const;
  const safe = mains("M", 6, 0);
  const prior = priorAnswers(6);
  const incomplete = mains("I", REQUIRED.length, 9).map((d, i) => ({ ...d, [REQUIRED[i]!]: null }) as DishRow);

  it("across every batch until out of cards, only the complete dishes show", async () => {
    const { deps } = setup({ dishes: [...safe, ...incomplete, ...prior.dishes], swipes: prior.swipes });
    const shown = (await swipeUntilOut(deps)).batches.flat();
    for (const d of incomplete) expect(shown).not.toContain(d.dish_id);
    expect([...shown].sort()).toEqual(safe.map((d) => d.dish_id).sort());
  });

  it("a new user's starter cards never hold one either (AC-12-11)", async () => {
    const { deps } = setup({ dishes: [...safe, ...incomplete] });
    const shown = (await swipeUntilOut(deps)).batches.flat();
    for (const d of incomplete) expect(shown).not.toContain(d.dish_id);
    expect(shown.length).toBeGreaterThan(0);
  });
});

describe("old rows through the legacy reader (AC-11-48, AC-03-36; issue #266 wiring notes)", () => {
  const prior = priorAnswers(0);
  const D = mains("L", 1, 5)[0]!;
  const dishes = [...prior.dishes, D];

  it("an old Nope whose signal is still live reads as Wouldn't order: answered, so not a new card", async () => {
    const nope = swipeRow(D.dish_id, "nope", T0);
    const { deps } = setup({
      dishes,
      swipes: [...prior.swipes, nope],
      taste: { signals: [signalRow(D.dish_id, "negative", "swipe", { created_at: T0 })] },
    });
    expect(await getSwipeState(deps)).toEqual({ kind: "out_of_cards" });
  });

  it("an old Nope reads as Wouldn't order + Don't show again: the dish and its twin never show; undone, both come back (AC-11-48, owner answer Q1)", async () => {
    // The twin of D: same pattern, eat format and main in another country and concept (similarity 1 >= TWIN_SIM).
    const twin = dishRow({
      id: "twin_of_l5/common",
      country: "JP",
      format: D.eat_format as RowArgs["format"],
      main: D.main_ingredient as RowArgs["main"],
      pattern: D.pattern as RowArgs["pattern"],
    });
    const withTwin = [...dishes, twin];
    const nope = swipeRow(D.dish_id, "nope", T0);
    const signal = signalRow(D.dish_id, "negative", "swipe", { created_at: T0 });

    const live = setup({ dishes: withTwin, swipes: [...prior.swipes, nope], taste: { signals: [signal] } });
    const shown = (await swipeUntilOut(live.deps)).batches.flat();
    expect(shown).not.toContain(D.dish_id);
    expect(shown).not.toContain(twin.dish_id);

    const undone = setup({
      dishes: withTwin,
      swipes: [...prior.swipes, nope],
      taste: { signals: [{ ...signal, undone_at: addDays(T0, 1) }] },
    });
    expect([...cardsOf(await getSwipeState(undone.deps))].sort()).toEqual([D.dish_id, twin.dish_id].sort());
  });

  it("an old Nope whose signal was undone reads as nothing (rule b): undone signals reach the reader", async () => {
    const nope = swipeRow(D.dish_id, "nope", T0);
    const { deps } = setup({
      dishes,
      swipes: [...prior.swipes, nope],
      taste: { signals: [signalRow(D.dish_id, "negative", "swipe", { created_at: T0, undone_at: addDays(T0, 1) })] },
    });
    expect(cardsOf(await getSwipeState(deps))).toEqual([D.dish_id]);
  });

  it("a shared-scale record replaces every old reading of the dish (rule d)", async () => {
    // Old Want to try: a Want to eat entry, which keeps the dish out of Swipe for good (AC-03-02).
    const want = swipeRow(D.dish_id, "want", T0);
    const wantSignal = signalRow(D.dish_id, "positive", "swipe", { created_at: T0 });
    // Later, a shared-scale No impression on the same version: it replaces the old reading, so the dish only cools down.
    const later = addDays(T0, 1);
    const ni = swipeRow(D.dish_id, "no_impression", later, { version_id: D.dish_id });
    const back = addDays(later, K.NO_IMPRESSION_COOLDOWN_DAYS);

    const control = setup({ dishes, swipes: [...prior.swipes, want], taste: { signals: [wantSignal] }, now: back });
    expect(await getSwipeState(control.deps)).toEqual({ kind: "out_of_cards" });

    const replaced = setup({ dishes, swipes: [...prior.swipes, want, ni], taste: { signals: [wantSignal] }, now: back });
    expect(cardsOf(await getSwipeState(replaced.deps))).toEqual([D.dish_id]);
  });

  it("an old Not for me feedback answer reads as Wouldn't order: answered, so not a new card (down-rank, not a list)", async () => {
    const neg = signalRow(D.dish_id, "negative", "feedback", { created_at: T0 });
    const { deps } = setup({
      dishes,
      swipes: prior.swipes,
      taste: { feedback: [feedbackRow(D.dish_id, { rating: "not_for_me", signal_ids: [neg.id], answered_at: T0 })], signals: [neg] },
    });
    expect(await getSwipeState(deps)).toEqual({ kind: "out_of_cards" });
  });
});

describe("an answer on any version answers the dish (AC-12-25, AC-12-24; #265 note)", () => {
  const prior = priorAnswers(0);
  const common = dishRow({ id: "kv/common", country: "FR", format: "pancake", main: "egg", pattern: "sweet" });
  const other = dishRow({ id: "kv/other", country: "FR", format: "pancake", main: "egg", pattern: "sweet", isCommonVersion: false });
  const filler = mains("M", 4, 6);
  const dishes = [...prior.dishes, common, other, ...filler];

  it("a shared-scale answer on a non-common version keeps every version of the concept out of Swipe", async () => {
    const crave = swipeRow(other.dish_id, "crave", T0, { version_id: other.dish_id });
    const { deps } = setup({ dishes, swipes: [...prior.swipes, crave] });
    const shown = (await swipeUntilOut(deps)).batches.flat();
    expect(shown).not.toContain(common.dish_id);
    expect(shown).not.toContain(other.dish_id);
    expect([...shown].sort()).toEqual(filler.map((d) => d.dish_id).sort());
  });

  it("an old answer (null version_id) on the non-common version keeps the concept out too", async () => {
    const nope = swipeRow(other.dish_id, "nope", T0);
    const { deps } = setup({
      dishes,
      swipes: [...prior.swipes, nope],
      taste: { signals: [signalRow(other.dish_id, "negative", "swipe", { created_at: T0 })] },
    });
    const shown = (await swipeUntilOut(deps)).batches.flat();
    expect(shown).not.toContain(common.dish_id);
    expect(shown).not.toContain(other.dish_id);
  });
});

describe("the old Swipe buttons before #248 follow the AC-11-48 table (owner answer 4; #266 round 2)", () => {
  // One earlier Wouldn't order (so this is a later batch, and no Crave or Would order yet: gated dishes are locked,
  // AC-03-03), exactly SWIPE_BATCH_SIZE ungated mains and three gated mains.
  const prior = mains("P", 1, 0);
  const ungated = mains("M", K.SWIPE_BATCH_SIZE, 1);
  const gated = mains("G", 3, 1 + K.SWIPE_BATCH_SIZE, { gated: true });
  const dishes = [...prior, ...ungated, ...gated];
  const ids = (rows: readonly DishRow[]) => rows.map((r) => r.dish_id);

  /** Answers the first batch (the five ungated mains) with one button; returns the setup. */
  async function answerAll(kind: string) {
    const s = setup({ dishes, swipes: [swipeRow(prior[0]!.dish_id, "wouldnt_order", BEFORE_T0)], now: T0 });
    const first = await getSwipeState(s.deps);
    expect(sortedIds(cardsOf(first))).toEqual(sortedIds(ids(ungated)));
    if (first.kind !== "batch") throw new Error("expected a batch");
    for (let p = 1; p <= first.total; p += 1) await answer(s.deps, first.batchId, p, kind);
    const stored = s.mem.rows().filter((r) => r.batch_id === first.batchId);
    return { ...s, stored };
  }
  const sortedIds = (xs: readonly string[]) => [...xs].sort();
  const after = async (s: Awaited<ReturnType<typeof answerAll>>, days: number) => {
    s.clock.now = addDays(T0, days);
    return getSwipeState(s.deps);
  };

  it("control: Would order counts toward the gated unlock, so the next batch holds the gated dishes (AC-03-03)", async () => {
    const s = await answerAll("would_order");
    const next = await after(s, 0);
    expect(cardsOf(next).length).toBeGreaterThan(0);
    expect(cardsOf(next).every((id) => ids(gated).includes(id))).toBe(true);
  });

  it("Want to try is a Want to eat entry with no taste weight: not Would order, no unlock, never back in Swipe", async () => {
    const s = await answerAll("want");
    expect(s.stored.map((r) => r.action).filter((a) => a === "would_order" || a === "crave")).toEqual([]);
    // No Crave or Would order: the gated dishes stay locked; the saved dishes never come back (AC-03-02).
    expect(await after(s, 0)).toEqual({ kind: "out_of_cards" });
    expect(await after(s, 2 * K.NO_IMPRESSION_COOLDOWN_DAYS)).toEqual({ kind: "out_of_cards" });
  });

  it("I'm eating this is Eat this: stored as eat, not Crave, no unlock, never back in Swipe (AC-03-16, AC-12-06)", async () => {
    const s = await answerAll("eat");
    expect(s.stored.map((r) => r.action)).toEqual(Array(K.SWIPE_BATCH_SIZE).fill("eat"));
    expect(await after(s, 0)).toEqual({ kind: "out_of_cards" });
    expect(await after(s, 2 * K.NO_IMPRESSION_COOLDOWN_DAYS)).toEqual({ kind: "out_of_cards" });
  });

  // Five No impressions in a row also switch on staple mode (AC-12-10 step 7); this fixture has no staple, so the
  // stack falls back to a normal batch (owner decision 2026-12-25) and the dishes return after the cooldown.
  it("Curious is No impression: stored as no_impression, no unlock, back after its cooldown (AC-03-32, AC-03-03)", async () => {
    const s = await answerAll("curious");
    expect(s.stored.map((r) => r.action)).toEqual(Array(K.SWIPE_BATCH_SIZE).fill("no_impression"));
    expect(await after(s, 0)).toEqual({ kind: "out_of_cards" });
    const back = await after(s, K.NO_IMPRESSION_COOLDOWN_DAYS + 1);
    expect(cardsOf(back).length).toBeGreaterThan(0);
    expect(cardsOf(back).every((id) => ids(ungated).includes(id))).toBe(true);
  });

  it("Nope is Wouldn't order: answered, no unlock, never back in Swipe (AC-03-31)", async () => {
    const s = await answerAll("nope");
    expect(s.stored.map((r) => r.action)).toEqual(Array(K.SWIPE_BATCH_SIZE).fill("wouldnt_order"));
    expect(await after(s, 0)).toEqual({ kind: "out_of_cards" });
    expect(await after(s, 2 * K.NO_IMPRESSION_COOLDOWN_DAYS)).toEqual({ kind: "out_of_cards" });
  });
});

describe("staple mode with no eligible home staple falls back to a normal batch (AC-12-10; owner decision 2026-12-25)", () => {
  // Three earlier Would orders (a later batch), then SWIPE_BATCH_SIZE + 12 more ungated mains, none of them a home
  // staple. The first batch is answered No impression five times in a row (more than NOIMP_STREAK), which starts
  // staple mode; with no eligible staple the next batch must be a normal one, never empty, with no hint or message.
  // A staple is a dish with P >= STAPLE_P (AC-12-26; any country for a user with no home). The pool mains have
  // pop_global 0.9, so P = P_GLOBAL_WEIGHT x 0.9 = 0.7 x 0.9 = 0.63 < STAPLE_P (0.8): none of them is a staple.
  const prior = priorAnswers(0);
  const pool = mains("M", 17, 3);
  // A China dish that is a home staple for a CN home (P = P_HOME_WEIGHT x 0.95 = 0.9 x 0.95 = 0.855 >= STAPLE_P)
  // but breaks peanut_free, so no eligible staple is left.
  const brokenStaple = dishRow({
    id: "CNSTAPLE/common",
    country: "CN",
    format: "rice_plate",
    main: "pork",
    popHomeCn: 0.95,
    chinaTier: "everyday",
    dietary: { peanut_free: "not_compatible" },
  });
  const dishes = [...prior.dishes, ...pool, brokenStaple];

  async function nextAfterFirstBatch(kind: Answer, homes: string[]) {
    const s = setup({
      dishes,
      swipes: prior.swipes,
      rules: makeRules(["peanut_free"]),
      taste: { homes },
      now: T0,
    });
    const first = await getSwipeState(s.deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    for (let p = 1; p <= first.total; p += 1) await answer(s.deps, first.batchId, p, kind);
    return { first: cardsOf(first), next: await getSwipeState(s.deps) };
  }

  it.each([
    ["a user with no home", [] as string[]],
    ["a CN-home user whose only home staple breaks a rule ([safety])", ["CN"]],
  ])("%s: five No impressions in a row give a normal non-empty next batch and no fallback message", async (_, homes) => {
    expect(K.SWIPE_BATCH_SIZE).toBeGreaterThan(K.NOIMP_STREAK);
    expect(K.P_GLOBAL_WEIGHT * 0.9).toBeLessThan(K.STAPLE_P);
    expect(K.P_HOME_WEIGHT * 0.95).toBeGreaterThanOrEqual(K.STAPLE_P);
    const { first, next } = await nextAfterFirstBatch("no_impression", homes);
    expect(next.kind).toBe("batch");
    const cards = cardsOf(next);
    expect(cards).toHaveLength(K.SWIPE_BATCH_SIZE);
    // A normal batch: unanswered meal-eligible mains from the pool (the five just answered are in their cooldown).
    expect(cards.every((id) => pool.some((d) => d.dish_id === id))).toBe(true);
    expect(cards.filter((id) => first.includes(id))).toEqual([]);
    expect(cards).not.toContain(brokenStaple.dish_id);

    // No hint or message: the state has exactly the fields of a batch after a non-streak answer, and no text about it.
    const control = await nextAfterFirstBatch("wouldnt_order", homes);
    expect(control.next.kind).toBe("batch");
    expect(Object.keys(next).sort()).toEqual(Object.keys(control.next).sort());
    expect(JSON.stringify(next)).not.toMatch(/staple|fallback|no more|ran out/i);
  });
});

describe("Picks Refreshed after a batch on the shared scale (AC-03-18; #266 round 2)", () => {
  const prior = priorAnswers(0);
  const batch = mains("M", K.SWIPE_BATCH_SIZE, 3);
  const dishes = [...prior.dishes, ...batch];
  const STEADY = "Your taste is steady. Your picks are still a good fit.";

  async function applyWith(kind: Answer) {
    const { deps } = setup({ dishes, swipes: prior.swipes, now: T0 });
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    let last: SwipeState = first;
    for (let p = 1; p <= first.total; p += 1) last = await answer(deps, first.batchId, p, kind);
    if (last.kind !== "applied") throw new Error(`expected applied, got ${last.kind}`);
    return { refresh: last.refresh, cards: cardsOf(first) };
  }

  it("a batch of Craves changes the profile: 1-2 change lines naming a dish or a taste-profile tag, not steady", async () => {
    const { refresh, cards } = await applyWith("crave");
    expect(refresh.steady).toBe(false);
    expect(refresh.lines.length).toBeGreaterThanOrEqual(1);
    expect(refresh.lines.length).toBeLessThanOrEqual(2);
    expect(refresh.lines).not.toContain(STEADY);
    // The new anchors are the craved dishes: a line names one of them, or a tag the replay now shows.
    const names = cards.map((id) => `Synthetic ${id}`);
    expect(refresh.lines.some((l) => names.some((n) => l.includes(n)) || /taste profile/i.test(l))).toBe(true);
  });

  it("a batch of No impression answers changes no anchor and no tag: steady (AC-03-18, AC-12-06)", async () => {
    const { refresh } = await applyWith("no_impression");
    expect(refresh.steady).toBe(true);
    expect(refresh.lines).toEqual([STEADY]);
  });
});

describe("[safety] Picks Refreshed never names a dish, or a tag built only from dishes, that the user's rules refuse (AC-03-18, AC-07-17, AC-11-49; #266 round 4)", () => {
  // Picks Refreshed names anchor dishes and taste-profile tags, so it is a surface that shows dishes (CLAUDE.md).
  // The batch is SWIPE_BATCH_SIZE mains that share one main ingredient (game) used by no other dish, so a Crave on
  // them can raise a main tag (TAG_MAIN_CRAVE_MIN Craves over TAG_MAIN_PATTERNS_MIN patterns) whose only evidence is
  // the batch. The user Craves every card but the last, then something changes mid-batch (AC-03-24), then the batch
  // is applied. A control run with no change shows the batch does name those dishes and that tag.
  // Round 7 (review-safety.md R2-1): the change refuses exactly the cards already Craved (SWIPE_BATCH_SIZE - 1) and
  // keeps the last card eligible, so the last card is Craved too and the batch carries all SWIPE_BATCH_SIZE Craves,
  // as in the control, where the Game tag appears. The tag then has one eligible example, below TAG_EXAMPLES_MIN, so
  // it must stay hidden; if tagsFor were given `() => true` instead of the eligibility verdict it would show.
  const prior = priorAnswers(0);
  const batchRows = (dietary: RowArgs["dietary"] = {}, source: RowArgs["source"] = "catalog") =>
    mains("B", K.SWIPE_BATCH_SIZE, 3, { main: "game", dietary, source });
  const names = (rows: readonly DishRow[]) => rows.map((r) => `Synthetic ${r.dish_id}`);
  const TAG_LINE = /^New in your taste profile: (.+)\.$|^(.+) is no longer in your taste profile\.$/;
  const tagNames = (lines: readonly string[]) =>
    lines.flatMap((l) => {
      const m = TAG_LINE.exec(l);
      return m ? [(m[1] ?? m[2])!] : [];
    });

  /** Craves all but the last card, runs `midBatch`, answers what is left (Crave) and returns the refresh lines. */
  interface MidBatch {
    /** The setup reads `rules` on every request, so assigning it is the user adding a rule in My rules. */
    readonly cfg: { dishes: readonly DishRow[]; swipes: readonly SwipeActionRow[]; rules: UserRules; now: string };
    readonly setDishes: (rows: readonly DishRow[]) => void;
    /** The batch's dish ids in card order; every one but the last is already Craved. */
    readonly order: readonly string[];
  }
  async function refreshLines(batch: readonly DishRow[], midBatch: (m: MidBatch) => void) {
    const cfg: MidBatch["cfg"] = { dishes: [...prior.dishes, ...batch], swipes: prior.swipes, rules: makeRules(), now: T0 };
    const s = setup(cfg);
    const first = await getSwipeState(s.deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    expect([...cardsOf(first)].sort()).toEqual(batch.map((r) => r.dish_id).sort());
    for (let p = 1; p < first.total; p += 1) await answer(s.deps, first.batchId, p, "crave");
    midBatch({ cfg, setDishes: s.setDishes, order: cardsOf(first) });
    let state = await getSwipeState(s.deps);
    while (state.kind === "batch") {
      const next = state.cards.findIndex((c) => c.action === null);
      if (next < 0) throw new Error("batch with every card answered was not applied");
      state = await answer(s.deps, state.batchId, next + 1, "crave");
    }
    if (state.kind !== "applied") throw new Error(`expected applied, got ${state.kind}`);
    const craves = s.mem.rows().filter((r) => r.batch_id === first.batchId && r.undone_at === null && r.action === "crave");
    return { lines: state.refresh.lines, craves: craves.length, order: cardsOf(first) };
  }

  /** Control: the same flow, the batch stays eligible. */
  async function control() {
    return (await refreshLines(batchRows(), () => {})).lines;
  }

  // The Game main tag: id `mainTagId("game")`, name `MAIN_LABELS.game` (src/engine/taste/tags/rules.ts). The sheet
  // carries lines only, so the tests check the name, and that no line leaks the id.
  const GAME_TAG_ID = mainTagId("game");

  // Without this control the three [safety] tests below could pass with no filter at all.
  it("control: with nothing refused, the lines name a batch dish and the Game tag built from the batch", async () => {
    const { lines, craves } = await refreshLines(batchRows(), () => {});
    expect(craves).toBe(K.SWIPE_BATCH_SIZE);
    expect(lines.some((l) => names(batchRows()).some((n) => l.includes(n)))).toBe(true);
    expect(tagNames(lines)).toContain(MAIN_LABELS.game);
  });

  /** The batch with every card but the last (in card order) replaced by `refuse(row)`; the last stays as is. */
  const refuseAllButLast = (order: readonly string[], refuse: (r: DishRow) => DishRow) =>
    batchRows().map((r) => (order.indexOf(r.dish_id) < order.length - 1 ? refuse(r) : r));
  /** The same rows with a peanut_free status (a rebuilt fixture row, so the dish_dietary rows match). */
  const withPeanut = (status: "not_compatible" | "unknown") => {
    const rows = new Map(batchRows({ peanut_free: status }).map((r) => [r.dish_id, r]));
    return (r: DishRow) => rows.get(r.dish_id)!;
  };

  async function expectNothingRefused(run: { lines: readonly string[]; craves: number; order: readonly string[] }) {
    // Every card was Craved, as in the control: the Game tag's evidence is the same five dishes.
    expect(run.craves).toBe(K.SWIPE_BATCH_SIZE);
    const refused = run.order.slice(0, -1);
    // No line names a refused dish.
    for (const id of refused) expect(run.lines.filter((l) => l.includes(`Synthetic ${id}`))).toEqual([]);
    // The Game tag (evidence: four refused dishes and one eligible one, below TAG_EXAMPLES_MIN eligible examples)
    // never shows, by the control's name or by any line about game.
    expect(K.TAG_EXAMPLES_MIN).toBeGreaterThan(1);
    expect(tagNames(run.lines)).not.toContain(MAIN_LABELS.game);
    expect(run.lines.filter((l) => /\bgame\b/i.test(l) && TAG_LINE.test(l))).toEqual([]);
    expect(run.lines.join("\n")).not.toContain(GAME_TAG_ID);
    // Any other tag the control showed came only from the batch too.
    for (const t of tagNames(await control())) expect(tagNames(run.lines)).not.toContain(t);
  }

  it("(1) a rule added mid-batch that the craved dishes break: no line names them or a tag built only from them", async () => {
    const run = await refreshLines(batchRows(), ({ cfg, setDishes, order }) => {
      setDishes([...prior.dishes, ...refuseAllButLast(order, withPeanut("not_compatible"))]);
      cfg.rules = makeRules(["peanut_free"]);
    });
    await expectNothingRefused(run);
  });

  it("(2) a rule added mid-batch for which the craved dishes' composition is unknown: same (unknown is hidden)", async () => {
    const run = await refreshLines(batchRows(), ({ cfg, setDishes, order }) => {
      setDishes([...prior.dishes, ...refuseAllButLast(order, withPeanut("unknown"))]);
      cfg.rules = makeRules(["peanut_free"]);
    });
    await expectNothingRefused(run);
  });

  it("(3) the craved dishes turn relabel_pending mid-batch (AC-11-49): same", async () => {
    const pending = new Map(batchRows({}, "relabel_pending").map((r) => [r.dish_id, r]));
    const run = await refreshLines(batchRows(), ({ setDishes, order }) => {
      setDishes([...prior.dishes, ...refuseAllButLast(order, (r) => pending.get(r.dish_id)!)]);
    });
    await expectNothingRefused(run);
  });
});

describe("undo restores the batch and the next batch exactly (PRD rule 4, AC-03-13, AC-12-08)", () => {
  const prior = priorAnswers(14);
  const dishes = [...mains("M", 14, 0), ...prior.dishes];

  it("undoing a shared-scale answer brings back the same cards at the same place", async () => {
    const { deps } = setup({ dishes, swipes: prior.swipes });
    const before = await getSwipeState(deps);
    if (before.kind !== "batch") throw new Error("expected a batch");
    for (const kind of ["no_impression", "crave", "wouldnt_order", "would_order"] as const) {
      await answer(deps, before.batchId, 1, kind);
      const after = await undoLastSwipe(deps, { batchId: before.batchId });
      expect(cardsOf(after)).toEqual(cardsOf(before));
      expect(after.kind === "batch" && after.swiped).toBe(0);
      expect(cardsOf(await getSwipeState(deps))).toEqual(cardsOf(before));
    }
  });

  it("a batch answered with undos on the way gives exactly the next batch it gives without them", async () => {
    const final: Answer[] = ["crave", "no_impression", "wouldnt_order", "would_order", "no_impression"];

    const straight = setup({ dishes, swipes: prior.swipes });
    const s1 = await getSwipeState(straight.deps);
    if (s1.kind !== "batch") throw new Error("expected a batch");
    const kindAt = (p: number) => final[(p - 1) % final.length]!;
    for (let p = 1; p <= s1.total; p += 1) await answer(straight.deps, s1.batchId, p, kindAt(p));
    const straightNext = cardsOf(await getSwipeState(straight.deps));

    const detour = setup({ dishes, swipes: prior.swipes });
    const d1 = await getSwipeState(detour.deps);
    if (d1.kind !== "batch") throw new Error("expected a batch");
    expect(cardsOf(d1)).toEqual(cardsOf(s1));
    for (let p = 1; p <= d1.total; p += 1) {
      if (p < d1.total) {
        // Every card but the last first gets another answer, undone at once (the last card applies the batch).
        await answer(detour.deps, d1.batchId, p, kindAt(p) === "wouldnt_order" ? "crave" : "wouldnt_order");
        await undoLastSwipe(detour.deps, { batchId: d1.batchId });
      }
      await answer(detour.deps, d1.batchId, p, kindAt(p));
    }
    expect(cardsOf(await getSwipeState(detour.deps))).toEqual(straightNext);
  });
});

describe("#282: Swipe shows the user's version_choice for a concept (AC-12-24, AC-12-05, AC-12-30)", () => {
  const prior = priorAnswers(0);
  const v = (id: string, extra: Partial<RowArgs> = {}) =>
    dishRow({ id, country: "FR", format: "pancake", main: "egg", pattern: "sweet", isCommonVersion: false, ...extra });
  const common = v("kv/common", { isCommonVersion: true });
  const other = v("kv/other");
  const filler = mains("M", 4, 6);
  const dishes = [...prior.dishes, common, other, ...filler];

  it("baseline: without a choice the common version is the card", async () => {
    const { deps } = setup({ dishes, swipes: prior.swipes });
    const shown = (await swipeUntilOut(deps)).batches.flat();
    expect(shown).toContain(common.dish_id);
    expect(shown).not.toContain(other.dish_id);
  });

  it("a stored choice of another version: that version is the card and the common one never shows", async () => {
    const { deps } = setup({ dishes, swipes: prior.swipes, taste: { versionChoices: [versionChoiceRow(other.dish_id, BEFORE_T0)] } });
    const shown = (await swipeUntilOut(deps)).batches.flat();
    expect(shown).toContain(other.dish_id);
    expect(shown).not.toContain(common.dish_id);
  });

  it("an undone choice is no choice: the common version is the card again (AC-02-36, PRD rule 4)", async () => {
    const undone = versionChoiceRow(other.dish_id, BEFORE_T0, { undone_at: T0 });
    const { deps } = setup({ dishes, swipes: prior.swipes, taste: { versionChoices: [undone] } });
    const shown = (await swipeUntilOut(deps)).batches.flat();
    expect(shown).toContain(common.dish_id);
    expect(shown).not.toContain(other.dish_id);
  });

  it("[safety] a chosen version that breaks a rule set later, or is relabel_pending, never shows (AC-07-17, AC-11-49)", async () => {
    const ham = v("kv/ham", { dietary: { pork_free: "not_compatible" } });
    const pending = v("kv/pending", { source: "relabel_pending" });
    for (const chosen of [ham, pending]) {
      const { deps } = setup({
        dishes: [...dishes, ham, pending],
        swipes: prior.swipes,
        rules: makeRules(["pork_free"]),
        taste: { versionChoices: [versionChoiceRow(chosen.dish_id, BEFORE_T0)] },
      });
      const shown = (await swipeUntilOut(deps)).batches.flat();
      expect(shown, chosen.dish_id).not.toContain(ham.dish_id);
      expect(shown, chosen.dish_id).not.toContain(pending.dish_id);
    }
  });
});

// Issue #248: the new card answers (star, No impression button, keys, drags) all reach the server as one of the four
// shared-scale answers. AC-03-31: each is stored as a pending action with the dish's version_id; Wouldn't order on its
// own excludes nothing (no Don't show again, unlike the old Nope button, AC-11-48).
describe("the four card answers are stored as they are, with the version_id (AC-03-31, AC-03-32; issue #248)", () => {
  const prior = priorAnswers(0);
  const dishes = [...prior.dishes, ...mains("C", 8, 3)];

  it.each([
    ["crave", "button"],
    ["would_order", "keyboard"],
    ["wouldnt_order", "gesture"],
    ["no_impression", "button"],
  ] as const)("%s from %s: one pending row with that action, the card's version_id and no reason chip", async (kind, input) => {
    const { deps, mem } = setup({ dishes, swipes: prior.swipes });
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
    const top = state.cards[0]!;
    const after = await recordSwipe(deps, { batchId: state.batchId, position: 1, action: kind, input });
    expect(after.kind === "batch" && after.swiped).toBe(1);
    const mine = mem.rows().filter((r) => r.batch_id === state.batchId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ position: 1, dish_id: top.dishId, action: kind, input, undone_at: null });
    // Every field the taste model reads from the new row is set (CLAUDE.md spec rule 4).
    expect(mine[0]!.version_id).toBeTruthy();
    expect(mine[0]!.created_at).toBeTruthy();
    expect(mine[0]!.reasons).toEqual([]);
    // Nothing is applied before the batch ends (AC-03-11).
    expect(mine[0]!.batch_completed_at).toBeNull();
  });
});

// CLAUDE.md hard rule: every surface that shows dishes is tested for safety. The No impression answer (issue #248) adds
// one path back onto the Swipe card: a dish returning after its cooldown (AC-03-32). It must pass the user's rules as
// they are now, not as they were when it was first shown.
describe("[safety] a No impression dish that comes back after its cooldown still passes today's rules (AC-03-02, AC-03-32; issue #248)", () => {
  const prior = priorAnswers(0);
  const breaks = mains("NB", 1, 5, { dietary: { pork_free: "not_compatible" } })[0]!;
  const unknown = mains("NU", 1, 6, { dietary: { pork_free: "unknown" } })[0]!;
  const fine = mains("NF", 1, 7)[0]!;
  // A Would order between the No impression answers keeps the streak below NOIMP_STREAK, so no staple mode (AC-12-26).
  const between = mains("NW", 1, 8)[0]!;
  const dishes = [...prior.dishes, breaks, unknown, fine, between];
  const swipes = [
    ...prior.swipes,
    swipeRow(breaks.dish_id, "no_impression", "2026-09-01T12:00:00.000Z"),
    swipeRow(unknown.dish_id, "no_impression", "2026-09-01T12:01:00.000Z"),
    swipeRow(between.dish_id, "would_order", "2026-09-01T12:02:00.000Z"),
    swipeRow(fine.dish_id, "no_impression", "2026-09-01T12:03:00.000Z"),
  ];
  const afterCooldown = addDays("2026-09-01T12:03:00.000Z", K.NO_IMPRESSION_COOLDOWN_DAYS);

  it("control: with no rules, all three come back after the cooldown", async () => {
    const { deps } = setup({ dishes, swipes, now: afterCooldown });
    const shown = (await swipeUntilOut(deps, ["no_impression", "would_order", "crave", "wouldnt_order"])).batches.flat();
    for (const id of [breaks.dish_id, unknown.dish_id, fine.dish_id]) expect(shown).toContain(id);
  });

  it("with a pork_free rule added since: the dish that breaks it and the one with unknown composition never come back", async () => {
    const { deps } = setup({ dishes, swipes, now: afterCooldown, rules: makeRules(["pork_free"]) });
    const run = await swipeUntilOut(deps, ["no_impression", "would_order", "crave", "wouldnt_order"]);
    const shown = run.batches.flat();
    expect(shown).not.toContain(breaks.dish_id);
    expect(shown).not.toContain(unknown.dish_id);
    expect(shown).toContain(fine.dish_id);
  });
});

/**
 * Issues #250 and #330: onboarding step 5 is the onboarding stack of AC-12-11 (AC-01-24), served by the Swipe service
 * (getSwipeState, which "Build my taste" reads through src/server/swipe/load-view.ts) for a user with no answer yet.
 * - Card mix: ONBOARDING_CARDS cards, at most HOME_CARD_MAX from the user's home countries (all homes together) and at
 *   least NONHOME_COVERAGE_MIN from outside them when the pool allows.
 * - A No impression answer does not count toward the ONBOARDING_CARDS and draws one replacement card, at most
 *   ONBOARDING_REPLACEMENTS_MAX in the stack (so at most ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX cards); the recap
 *   follows the last card. A later batch draws no replacement (the No impression is one of its SWIPE_BATCH_SIZE cards).
 * Pinned shape: the replacement is appended to the open batch, so the state's `cards` (and `total`) grow by one, the
 * new card is a dish not yet in the batch, and every card stays one the shared eligibility function handed out.
 */
describe("onboarding step 5: the onboarding stack of AC-12-11 (issues #250, #330; AC-01-24)", () => {
  const homePool = mains("H", 10, 0, { country: "JP" });
  const awayPool = mains("A", 10, 10);
  const homes = new Set(homePool.map((d) => d.dish_id));
  const onboardingUser = () => setup({ dishes: [...homePool, ...awayPool], taste: { homes: ["JP"] }, now: T0 });

  it("holds ONBOARDING_CARDS cards: at most HOME_CARD_MAX home cards and at least NONHOME_COVERAGE_MIN from elsewhere", async () => {
    const { deps } = onboardingUser();
    const first = await getSwipeState(deps);
    expect(first.kind).toBe("batch");
    if (first.kind !== "batch") return;
    expect(first.total).toBe(K.ONBOARDING_CARDS);
    const cards = cardsOf(first);
    expect(new Set(cards).size).toBe(cards.length);
    const homeCards = cards.filter((id) => homes.has(id)).length;
    expect(homeCards).toBeLessThanOrEqual(K.HOME_CARD_MAX);
    expect(cards.length - homeCards).toBeGreaterThanOrEqual(K.NONHOME_COVERAGE_MIN);
  });

  it("counts home cards over all home countries together", async () => {
    const second = mains("K", 6, 4, { country: "KR" });
    const pool = [...homePool, ...mains("B", 6, 14), ...second];
    const { deps } = setup({ dishes: pool, taste: { homes: ["JP", "KR"] }, now: T0 });
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    const homeIds = new Set([...homePool, ...second].map((d) => d.dish_id));
    expect(cardsOf(first).filter((id) => homeIds.has(id)).length).toBeLessThanOrEqual(K.HOME_CARD_MAX);
  });

  it("a No impression draws one replacement card: a new dish appended to the stack", async () => {
    const { deps } = onboardingUser();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    const after = await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "no_impression", input: "button" });
    if (after.kind !== "batch") throw new Error(`expected a batch, got ${after.kind}`);
    expect(after.total).toBe(K.ONBOARDING_CARDS + 1);
    expect(after.cards).toHaveLength(K.ONBOARDING_CARDS + 1);
    const added = after.cards.at(-1)!.dishId;
    expect(cardsOf(first)).not.toContain(added);
    expect(after.cards.slice(0, K.ONBOARDING_CARDS).map((c) => c.dishId)).toEqual(cardsOf(first));
  });

  it("at most ONBOARDING_REPLACEMENTS_MAX replacements; the recap follows the last of at most 13 cards", async () => {
    const { deps } = onboardingUser();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    let state: SwipeState = first;
    const noImpressions = K.ONBOARDING_REPLACEMENTS_MAX + 1;
    for (let p = 1; p <= noImpressions; p += 1) {
      state = await recordSwipe(deps, { batchId: first.batchId, position: p, action: "no_impression", input: "button" });
    }
    if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
    const max = K.ONBOARDING_CARDS + K.ONBOARDING_REPLACEMENTS_MAX;
    expect(state.total).toBe(max);
    for (let p = noImpressions + 1; p <= max; p += 1) {
      state = await recordSwipe(deps, { batchId: first.batchId, position: p, action: "would_order", input: "button" });
    }
    // Every card answered: the recap (still the batch, until Done); no card beyond the cap was added.
    if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
    expect(state.total).toBe(max);
    expect(state.swiped).toBe(max);
    expect(new Set(cardsOf(state)).size).toBe(max);
    expect((await finishBatch(deps, { batchId: first.batchId, answers: [] })).kind).toBe("applied");
  });

  it("control: in a later batch a No impression draws no replacement (one of SWIPE_BATCH_SIZE)", async () => {
    const prior = priorAnswers(17);
    const { deps } = setup({ dishes: [...homePool, ...awayPool.slice(0, 7), ...prior.dishes], swipes: prior.swipes, taste: { homes: ["JP"] } });
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    expect(first.total).toBe(K.SWIPE_BATCH_SIZE);
    const after = await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "no_impression", input: "button" });
    if (after.kind !== "batch") throw new Error(`expected a batch, got ${after.kind}`);
    expect(after.total).toBe(K.SWIPE_BATCH_SIZE);
  });
});

/**
 * Issue #250 [safety] (AC-01-24, AC-07-17, AC-11-49; review-safety finding 1; CLAUDE.md hard rule): the No impression
 * replacement cards of onboarding step 5 are dishes shown in Swipe. A dish that breaks the user's rule, has unknown
 * composition for it, or is relabel_pending never becomes a card: not in any state the service answers, and not in
 * the stored batch (`swipe_batches.dish_ids`, read back through the store's history).
 */
describe("[safety] onboarding replacement cards never break a rule (issue #250; AC-01-24, AC-07-17, AC-11-49)", () => {
  const breaks = mains("B", 2, 14, { dietary: { pork_free: "not_compatible" } });
  const unknown = mains("U", 2, 16, { dietary: { pork_free: "unknown" } });
  const pending = mains("R", 2, 18, { source: "relabel_pending" });
  const ids = (rows: readonly DishRow[]) => rows.map((r) => r.dish_id);
  const bad = [...ids(breaks), ...ids(unknown), ...ids(pending)];

  /** Answers No impression `noImpressions` times, then Would order to the end; every state's cards are collected. */
  async function runStep5(deps: SwipeDeps, batchId: string, noImpressions: number, beforeAnswers?: () => void) {
    beforeAnswers?.();
    const shown: string[] = [];
    let state: SwipeState = await getSwipeState(deps);
    let p = 1;
    while (state.kind === "batch" && state.swiped < state.total) {
      state = await recordSwipe(deps, {
        batchId,
        position: p,
        action: p <= noImpressions ? "no_impression" : "would_order",
        input: "button",
      });
      if (state.kind === "batch") shown.push(...cardsOf(state));
      p += 1;
    }
    if (state.kind !== "batch") throw new Error(`expected the recap, got ${state.kind}`);
    const total = state.total;
    const final = cardsOf(state);
    expect((await finishBatch(deps, { batchId, answers: [] })).kind).toBe("applied");
    return { shown, total, final };
  }

  it("(a) pork_free from the start: 4 No impressions draw 3 safe replacements; no bad dish in any state or the stored batch", async () => {
    const safe = mains("M", 14, 0);
    const { deps, mem } = setup({ dishes: [...safe, ...breaks, ...unknown, ...pending], rules: makeRules(["pork_free"]), now: T0 });
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    expect(first.total).toBe(K.ONBOARDING_CARDS);
    const run = await runStep5(deps, first.batchId, K.ONBOARDING_REPLACEMENTS_MAX + 1);
    // Not vacuous: three replacements were drawn (the 4th No impression draws none).
    expect(run.total).toBe(K.ONBOARDING_CARDS + K.ONBOARDING_REPLACEMENTS_MAX);
    for (const id of bad) {
      expect(cardsOf(first)).not.toContain(id);
      expect(run.shown).not.toContain(id);
    }
    const stored = (await mem.store.history()).seenDishIds;
    for (const id of bad) expect(stored).not.toContain(id);
    for (const id of run.final) expect(ids(safe)).toContain(id);
  });

  it("(a) tight pool: when only bad dishes are left, no replacement is drawn (control: without the rule, they are)", async () => {
    const safe = mains("M", K.ONBOARDING_CARDS, 0);
    const dishes = [...safe, ...breaks, ...unknown, ...pending];
    const strict = setup({ dishes, rules: makeRules(["pork_free"]), now: T0 });
    const first = await getSwipeState(strict.deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    const run = await runStep5(strict.deps, first.batchId, K.ONBOARDING_REPLACEMENTS_MAX + 1);
    expect(run.total).toBe(K.ONBOARDING_CARDS);
    for (const id of bad) expect(run.shown).not.toContain(id);
    for (const id of bad) expect((await strict.mem.store.history()).seenDishIds).not.toContain(id);

    // Control: with no rules the same flow draws replacements from the pork and unknown dishes (never relabel_pending).
    const open = setup({ dishes, now: T0 });
    const f2 = await getSwipeState(open.deps);
    if (f2.kind !== "batch") throw new Error(`expected a batch, got ${f2.kind}`);
    const r2 = await runStep5(open.deps, f2.batchId, K.ONBOARDING_REPLACEMENTS_MAX + 1);
    expect(r2.total).toBeGreaterThan(K.ONBOARDING_CARDS);
    expect(r2.final.some((id) => [...ids(breaks), ...ids(unknown)].includes(id))).toBe(true);
    for (const id of ids(pending)) expect(r2.shown).not.toContain(id);
  });

  it("(b) pork_free added after the batch was built: no card shown after that breaks it", async () => {
    const safe = mains("M", 14, 0);
    // The setup reads `rules` on every request, so assigning it is the user adding a rule in My rules (another device).
    const cfg = { dishes: [...safe, ...breaks, ...unknown, ...pending], rules: makeRules(), now: T0 };
    const { deps } = setup(cfg);
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    // Not vacuous: the batch was built with pork or unknown dishes in it.
    expect(cardsOf(first).some((id) => bad.includes(id))).toBe(true);
    const run = await runStep5(deps, first.batchId, K.ONBOARDING_REPLACEMENTS_MAX + 1, () => {
      cfg.rules = makeRules(["pork_free"]);
    });
    for (const id of [...run.shown, ...run.final]) expect(bad).not.toContain(id);
  });

  it("(b) pork_free added after the batch was built, with new dishes published: every replacement respects it (control: without it, not)", async () => {
    const safe = mains("M", 14, 0);
    for (const addRule of [true, false]) {
      // The batch is built from safe dishes only; then the catalog gains pork, unknown and relabel_pending dishes, and
      // (in the first pass) the user adds pork_free. Only then come the No impressions and their replacements.
      const cfg = { dishes: [...safe], rules: makeRules(), now: T0 };
      const s = setup(cfg);
      const first = await getSwipeState(s.deps);
      if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
      const run = await runStep5(s.deps, first.batchId, K.ONBOARDING_REPLACEMENTS_MAX + 1, () => {
        const more = [...safe, ...breaks, ...unknown, ...pending];
        s.setDishes(more);
        cfg.dishes = more;
        if (addRule) cfg.rules = makeRules(["pork_free"]);
      });
      const replacements = run.final.slice(K.ONBOARDING_CARDS);
      expect(replacements).toHaveLength(K.ONBOARDING_REPLACEMENTS_MAX);
      for (const id of ids(pending)) expect(run.shown).not.toContain(id);
      if (addRule) {
        for (const id of [...run.shown, ...run.final]) expect(bad).not.toContain(id);
        for (const id of replacements) expect(ids(safe)).toContain(id);
        const stored = (await s.mem.store.history()).seenDishIds;
        for (const id of bad) expect(stored).not.toContain(id);
      } else {
        // Control: without the rule the replacements may be the pork or unknown dishes, so the filter above mattered.
        expect(replacements.some((id) => [...ids(breaks), ...ids(unknown)].includes(id))).toBe(true);
      }
    }
  });
});

/**
 * PR #354 round 2 (review-correctness findings 3 and 4; AC-01-24, AC-03-13, AC-03-23, PRD rule 4):
 * - Undo of an onboarding No impression takes back the unanswered replacement it drew; the batch returns to the
 *   cards it had before (LIFO), so the step still ends after ONBOARDING_CARDS counted answers.
 * - A replacement draw or trim that fails after the answer or the undo is stored does not turn into a failure: the
 *   service answers the batch as stored (without the extra card, or still with it), never an error.
 */
describe("onboarding replacements: Undo takes the replacement back; a failed draw is not a failed save (PR #354 round 2)", () => {
  const pool = mains("M", 16, 0);
  const newUser = () => setup({ dishes: pool, now: T0 });

  it("Undo of a No impression removes its replacement: total back to ONBOARDING_CARDS and the drawn dish gone", async () => {
    const { deps } = newUser();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    const ni = await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "no_impression", input: "button" });
    if (ni.kind !== "batch") throw new Error(`expected a batch, got ${ni.kind}`);
    expect(ni.total).toBe(K.ONBOARDING_CARDS + 1);
    const drawn = ni.cards.at(-1)!.dishId;

    const undone = await undoLastSwipe(deps, { batchId: first.batchId, position: 1 });
    if (undone.kind !== "batch") throw new Error(`expected a batch, got ${undone.kind}`);
    expect(undone.total).toBe(K.ONBOARDING_CARDS);
    expect(cardsOf(undone)).toEqual(cardsOf(first));
    expect(cardsOf(undone)).not.toContain(drawn);
    expect(cardsOf(await getSwipeState(deps))).toEqual(cardsOf(first));
  });

  it("three No impressions then one Undo: 12 cards, the last replacement gone, the first two kept", async () => {
    const { deps } = newUser();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    let state: SwipeState = first;
    for (let p = 1; p <= 3; p += 1) {
      state = await recordSwipe(deps, { batchId: first.batchId, position: p, action: "no_impression", input: "button" });
    }
    if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
    expect(state.total).toBe(K.ONBOARDING_CARDS + 3);
    const before = cardsOf(state);
    const undone = await undoLastSwipe(deps, { batchId: first.batchId, position: 3 });
    if (undone.kind !== "batch") throw new Error(`expected a batch, got ${undone.kind}`);
    expect(undone.total).toBe(K.ONBOARDING_CARDS + 2);
    expect(cardsOf(undone)).toEqual(before.slice(0, K.ONBOARDING_CARDS + 2));
    // Answered to the end, the batch ends after ONBOARDING_CARDS counted answers (2 No impressions + 10 Would order).
    let end: SwipeState = undone;
    for (let p = 3; end.kind === "batch" && end.swiped < end.total; p += 1) {
      end = await recordSwipe(deps, { batchId: first.batchId, position: p, action: "would_order", input: "button" });
    }
    if (end.kind !== "batch") throw new Error(`expected the recap, got ${end.kind}`);
    expect(end.cards.filter((c) => c.action === "would_order")).toHaveLength(K.ONBOARDING_CARDS);
  });

  it("a replacement draw that fails after the No impression is stored answers the batch as stored, not an error (AC-03-23)", async () => {
    const { deps, mem } = newUser();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    mem.store.setBatchCards = async () => {
      throw new Error("database down");
    };
    const ni = await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "no_impression", input: "button" });
    if (ni.kind !== "batch") throw new Error(`expected a batch, got ${ni.kind}`);
    expect(ni.swiped).toBe(1);
    expect(ni.cards[0]!.action).toBe("no_impression");
    expect(ni.total).toBe(K.ONBOARDING_CARDS);
  });

  it("a trim that fails after the Undo is stored answers the batch, not an error (AC-03-13)", async () => {
    const { deps, mem } = newUser();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "no_impression", input: "button" });
    mem.store.setBatchCards = async () => {
      throw new Error("database down");
    };
    const undone = await undoLastSwipe(deps, { batchId: first.batchId, position: 1 });
    if (undone.kind !== "batch") throw new Error(`expected a batch, got ${undone.kind}`);
    expect(undone.swiped).toBe(0);
    expect(undone.cards[0]!.action).toBeNull();
  });
});

/**
 * Issue #356 (AC-01-27 [safety], coordinator default pending; 01-onboarding.md): the open onboarding batch holds
 * ONBOARDING_CARDS cards plus one replacement per No impression still answered in it, at most
 * ONBOARDING_REPLACEMENTS_MAX, never fewer than the cards already answered and never more than 13. The server keeps this
 * count from the batch's answers on every write and every read, never from the card list's length:
 * - a card-list write is compare-and-set (`setBatchCards(batchId, next, expected)`: written only while the stored list
 *   is still `expected`, the list the caller read; otherwise null, and the service reads again and retries), so two
 *   near-simultaneous No impressions each get their own replacement and no card shows twice;
 * - a failed draw (after a No impression is stored) or a failed trim (after its Undo is stored) is repaired by the next
 *   read of the batch (readOpenBatch);
 * - a rule added mid-step-5 that removes unanswered cards (AC-03-24) is topped up on the next read with new onboarding
 *   cards that the shared eligibility function returns (AC-07-17); top-ups are not replacements and do not count toward
 *   the 3; with no eligible card left the batch ends with fewer than 10 counted answers (AC-01-25);
 * - the onboarding batch is known as the user's first batch (isFirstBatch), not by its length (a rule can take it
 *   below 10).
 * No card the shared eligibility function does not return is ever drawn, kept or shown. Synthetic data only.
 */
describe("onboarding batch size is kept from the answers (issue #356; AC-01-27)", () => {
  const MAX = K.ONBOARDING_CARDS + K.ONBOARDING_REPLACEMENTS_MAX;
  const pool = mains("M", 16, 0);
  const newUser = () => setup({ dishes: pool, now: T0 });
  const ni = (deps: SwipeDeps, batchId: string, position: number) =>
    recordSwipe(deps, { batchId, position, action: "no_impression", input: "button" });
  const wo = (deps: SwipeDeps, batchId: string, position: number) =>
    recordSwipe(deps, { batchId, position, action: "would_order", input: "button" });
  const stored = async (mem: ReturnType<typeof setup>["mem"]) => (await mem.store.openBatch())!.dishIds;
  const failing = async () => {
    throw new Error("database down");
  };

  async function started(deps: SwipeDeps) {
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    expect(first.total).toBe(K.ONBOARDING_CARDS);
    return first;
  }

  it("two No impressions stored at nearly the same time each draw their own replacement; no card twice (compare-and-set)", async () => {
    const { deps, mem } = newUser();
    const first = await started(deps);
    const original = mem.store.setBatchCards as (...a: unknown[]) => ReturnType<SwipeStore["setBatchCards"]>;
    let raced = false;
    // Between the first No impression's read and its card-list write, a second tab stores a No impression on card 2 and
    // draws its replacement. The first write then finds a list that is no longer the one it read.
    mem.store.setBatchCards = async (batchId: string, dishIds: readonly string[], ...rest: unknown[]) => {
      if (!raced) {
        raced = true;
        await ni(deps, first.batchId, 2);
      }
      return original(batchId, dishIds, ...rest);
    };
    await ni(deps, first.batchId, 1);
    expect(raced).toBe(true);
    const list = await stored(mem);
    expect(list).toHaveLength(K.ONBOARDING_CARDS + 2);
    expect(new Set(list).size).toBe(list.length);
    expect(list.slice(0, K.ONBOARDING_CARDS)).toEqual(cardsOf(first));
  });

  it("every card-list write names the list it read (expected), so a concurrent change is never overwritten", async () => {
    const { deps, mem } = newUser();
    const first = await started(deps);
    const calls: unknown[][] = [];
    const original = mem.store.setBatchCards as (...a: unknown[]) => ReturnType<SwipeStore["setBatchCards"]>;
    mem.store.setBatchCards = async (...args: unknown[]) => {
      calls.push(args);
      return original(...args);
    };
    await ni(deps, first.batchId, 1);
    await undoLastSwipe(deps, { batchId: first.batchId, position: 1 });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const c of calls) expect(Array.isArray(c[2]), "setBatchCards called without the list it read").toBe(true);
  });

  it("the count is kept on the next write: after a failed draw, the next No impression brings the batch to 12, not 11", async () => {
    const { deps, mem } = newUser();
    const first = await started(deps);
    const original = mem.store.setBatchCards;
    mem.store.setBatchCards = failing;
    const a = await ni(deps, first.batchId, 1);
    expect(a.kind === "batch" && a.total).toBe(K.ONBOARDING_CARDS);
    mem.store.setBatchCards = original;
    const b = await ni(deps, first.batchId, 2);
    if (b.kind !== "batch") throw new Error(`expected a batch, got ${b.kind}`);
    expect(b.total).toBe(K.ONBOARDING_CARDS + 2);
    expect(new Set(cardsOf(b)).size).toBe(b.total);
  });

  it("a failed draw after a No impression is stored is drawn by the next read of the batch", async () => {
    const { deps, mem } = newUser();
    const first = await started(deps);
    const original = mem.store.setBatchCards;
    mem.store.setBatchCards = failing;
    await ni(deps, first.batchId, 1);
    mem.store.setBatchCards = original;
    const read = await getSwipeState(deps);
    if (read.kind !== "batch") throw new Error(`expected a batch, got ${read.kind}`);
    expect(read.total).toBe(K.ONBOARDING_CARDS + 1);
    expect(cardsOf(read).slice(0, K.ONBOARDING_CARDS)).toEqual(cardsOf(first));
    expect(new Set(cardsOf(read)).size).toBe(read.total);
    expect(pool.map((d) => d.dish_id)).toContain(cardsOf(read).at(-1));
  });

  it("four No impressions whose draws all failed: the next read brings the batch to 13, never 14", async () => {
    const { deps, mem } = newUser();
    const first = await started(deps);
    const original = mem.store.setBatchCards;
    mem.store.setBatchCards = failing;
    for (let p = 1; p <= K.ONBOARDING_REPLACEMENTS_MAX + 1; p += 1) await ni(deps, first.batchId, p);
    mem.store.setBatchCards = original;
    const read = await getSwipeState(deps);
    if (read.kind !== "batch") throw new Error(`expected a batch, got ${read.kind}`);
    expect(read.total).toBe(MAX);
    expect(new Set(cardsOf(read)).size).toBe(MAX);
  });

  it("a failed trim after the Undo of a No impression is trimmed by the next read (never an 11th counted card)", async () => {
    const { deps, mem } = newUser();
    const first = await started(deps);
    await ni(deps, first.batchId, 1);
    const original = mem.store.setBatchCards;
    mem.store.setBatchCards = failing;
    const undone = await undoLastSwipe(deps, { batchId: first.batchId, position: 1 });
    expect(undone.kind === "batch" && undone.total).toBe(K.ONBOARDING_CARDS + 1);
    mem.store.setBatchCards = original;
    const read = await getSwipeState(deps);
    if (read.kind !== "batch") throw new Error(`expected a batch, got ${read.kind}`);
    expect(read.total).toBe(K.ONBOARDING_CARDS);
    expect(cardsOf(read)).toEqual(cardsOf(first));
    // Answered to the end, the recap follows the 10th counted answer.
    let end: SwipeState = read;
    for (let p = 1; end.kind === "batch" && end.swiped < end.total; p += 1) end = await wo(deps, first.batchId, p);
    expect(end.kind === "batch" && end.swiped).toBe(K.ONBOARDING_CARDS);
  });

  describe("[safety] a rule added mid-step-5 (AC-01-27, AC-03-24, AC-05-15, AC-07-17)", () => {
    const safe = mains("M", 6, 0);
    const breaks = mains("B", 4, 6, { dietary: { pork_free: "not_compatible" } });
    const newSafe = mains("N", 6, 10);
    const newBreaks = mains("Q", 2, 16, { dietary: { pork_free: "not_compatible" } });
    const newUnknown = mains("U", 2, 18, { dietary: { pork_free: "unknown" } });
    const ids = (rows: readonly DishRow[]) => rows.map((r) => r.dish_id);
    const bad = new Set([...ids(breaks), ...ids(newBreaks), ...ids(newUnknown)]);

    /** A new user whose 10-card batch holds 4 pork dishes; two cards answered; then pork_free is added. */
    async function ruleAddedAfterTwo(publishMore: boolean) {
      const cfg = { dishes: [...safe, ...breaks], rules: makeRules(), now: T0 };
      const s = setup(cfg);
      const first = await started(s.deps);
      expect(new Set(cardsOf(first))).toEqual(new Set(ids([...safe, ...breaks])));
      await wo(s.deps, first.batchId, 1);
      await wo(s.deps, first.batchId, 2);
      const answered = cardsOf(first).slice(0, 2);
      const droppedCount = cardsOf(first).slice(2).filter((id) => bad.has(id)).length;
      expect(droppedCount).toBeGreaterThan(0);
      if (publishMore) {
        const more = [...safe, ...breaks, ...newSafe, ...newBreaks, ...newUnknown];
        s.setDishes(more);
        cfg.dishes = more;
      }
      cfg.rules = makeRules(["pork_free"]);
      return { ...s, cfg, first, answered, droppedCount };
    }

    it("the next read tops the batch up to 10 with eligible onboarding cards; the answered cards stay", async () => {
      const { deps, first, answered } = await ruleAddedAfterTwo(true);
      const read = await getSwipeState(deps);
      if (read.kind !== "batch") throw new Error(`expected a batch, got ${read.kind}`);
      expect(read.batchId).toBe(first.batchId);
      expect(read.total).toBe(K.ONBOARDING_CARDS);
      expect(cardsOf(read).slice(0, 2)).toEqual(answered);
      expect(new Set(cardsOf(read)).size).toBe(read.total);
      for (const id of cardsOf(read).slice(2)) expect(bad.has(id), `${id} breaks pork_free or is unknown`).toBe(false);
    });

    it("top-up cards do not count toward the 3 replacements: three No impressions then still bring the batch to 13", async () => {
      const { deps, first, mem } = await ruleAddedAfterTwo(true);
      await getSwipeState(deps);
      let state: SwipeState = await getSwipeState(deps);
      for (let p = 3; p <= 2 + K.ONBOARDING_REPLACEMENTS_MAX + 1; p += 1) state = await ni(deps, first.batchId, p);
      if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
      expect(state.total).toBe(MAX);
      const list = await stored(mem);
      expect(new Set(list).size).toBe(list.length);
      for (const id of list.slice(2)) expect(bad.has(id)).toBe(false);
    });

    it("no card the shared eligibility function does not return is drawn, kept or shown, to the end of the batch", async () => {
      const { deps, first, mem } = await ruleAddedAfterTwo(true);
      const shown: string[] = [];
      let state: SwipeState = await getSwipeState(deps);
      for (let p = 3; state.kind === "batch" && state.swiped < state.total; p += 1) {
        shown.push(...state.cards.filter((c) => c.action === null).map((c) => c.dishId));
        state = await (p % 3 === 0 ? ni(deps, first.batchId, p) : wo(deps, first.batchId, p));
      }
      if (state.kind !== "batch") throw new Error(`expected the recap, got ${state.kind}`);
      for (const id of shown) expect(bad.has(id), `${id} was shown after pork_free`).toBe(false);
      for (const id of (await stored(mem)).slice(2)) expect(bad.has(id)).toBe(false);
      // Not vacuous: the batch was topped up (new safe dishes are in it).
      expect(cardsOf(state).some((id) => ids(newSafe).includes(id))).toBe(true);
    });

    it("with no eligible card left, the batch ends with fewer than 10 counted answers and the recap shows", async () => {
      const { deps, first, droppedCount } = await ruleAddedAfterTwo(false);
      let state: SwipeState = await getSwipeState(deps);
      if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
      expect(state.total).toBe(K.ONBOARDING_CARDS - droppedCount);
      for (let p = 3; state.kind === "batch" && state.swiped < state.total; p += 1) state = await wo(deps, first.batchId, p);
      if (state.kind !== "batch") throw new Error(`expected the recap, got ${state.kind}`);
      expect(state.swiped).toBe(state.total);
      expect(state.swiped).toBeLessThan(K.ONBOARDING_CARDS);
      expect((await finishBatch(deps, { batchId: first.batchId, answers: [] })).kind).toBe("applied");
    });

    it("the onboarding batch is known as the first batch, not by length: below 10 after the rule, it is topped up once dishes are published, then a No impression draws a replacement", async () => {
      const { deps, first, cfg, setDishes, droppedCount } = await ruleAddedAfterTwo(false);
      const shrunk = await getSwipeState(deps);
      expect(shrunk.kind === "batch" && shrunk.total).toBe(K.ONBOARDING_CARDS - droppedCount);
      const more = [...safe, ...breaks, ...newSafe, ...newBreaks, ...newUnknown];
      setDishes(more);
      cfg.dishes = more;
      const topped = await getSwipeState(deps);
      expect(topped.kind === "batch" && topped.total).toBe(K.ONBOARDING_CARDS);
      const after = await ni(deps, first.batchId, 3);
      expect(after.kind === "batch" && after.total).toBe(K.ONBOARDING_CARDS + 1);
    });
  });

  it("control: a later batch is never topped up or given replacements (it is not the first batch)", async () => {
    const prior = priorAnswers(17);
    const cfg = { dishes: [...mains("M", 6, 0), ...mains("B", 4, 6, { dietary: { pork_free: "not_compatible" } }), ...prior.dishes], rules: makeRules(), swipes: prior.swipes };
    const { deps } = setup(cfg);
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
    expect(first.total).toBe(K.SWIPE_BATCH_SIZE);
    cfg.rules = makeRules(["pork_free"]);
    const read = await getSwipeState(deps);
    if (read.kind !== "batch") throw new Error(`expected a batch, got ${read.kind}`);
    expect(read.total).toBeLessThanOrEqual(K.SWIPE_BATCH_SIZE);
    const after = await ni(deps, first.batchId, 1);
    expect(after.kind === "batch" && after.total).toBe(read.total);
  });
});
