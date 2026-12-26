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
  EAT_FORMATS,
  NO_ROWS,
  PATTERNS,
  addDays,
  dishRow,
  feedbackRow,
  mains,
  signalRow,
  snapshotFromRows,
  swipeRow,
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
import { getSwipeState, recordSwipe, undoLastSwipe, type RecordSwipeInput, type SwipeDeps, type SwipeState, type SwipeStore } from "./swipe";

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

const answer = (deps: SwipeDeps, batchId: string, position: number, kind: Answer | string) =>
  recordSwipe(deps, { batchId, position, action: kind as RecordSwipeInput["action"], input: "button" });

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

// ---- Issue #286: onboarding No impression replacements ----
// docs/features/12-taste-model.md AC-12-11 (a No impression answer in the onboarding stack does not count toward the
// ONBOARDING_CARDS and draws a replacement card, at most ONBOARDING_REPLACEMENTS_MAX; at most HOME_CARD_MAX home
// cards), AC-12-10 steps 0 and 7, AC-12-26; docs/features/01-onboarding.md AC-01-24; docs/features/03-swipe.md
// AC-03-02, AC-03-13, AC-03-32; PRD rule 4. The engine (card-stack.ts `continueBatch`, #243) already draws the
// replacement from `inBatch`; these tests ask the Swipe service to show it: the stored batch grows by one card per
// replacement. Where it is stored is open question Q2 in .agent-handoff/286/tests.md (default: the batch's own card
// list, widened by a migration; tests/db/onboarding-replacements.test.ts).

/** The cards of a batch state, in order, and its size. */
function batchOf(state: SwipeState): { batchId: string; cards: string[]; total: number; swiped: number } {
  if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
  return { batchId: state.batchId, cards: state.cards.map((c) => c.dishId), total: state.total, swiped: state.swiped };
}

/** Answers the next card of the open batch; returns the new state. */
async function next(deps: SwipeDeps, state: SwipeState, kind: Answer): Promise<SwipeState> {
  const b = batchOf(state);
  return answer(deps, b.batchId, b.swiped + 1, kind);
}

const MAX_SHOWN = K.ONBOARDING_CARDS + K.ONBOARDING_REPLACEMENTS_MAX;

describe("onboarding: a No impression draws a replacement card, at most ONBOARDING_REPLACEMENTS_MAX (AC-12-11, AC-01-24; #286)", () => {
  // A new user (no live answer, AC-12-11) and 20 meal-eligible mains of distinct countries and families, all above
  // the onboarding gate (P = P_GLOBAL_WEIGHT x 0.9 = 0.63 >= P_GATE_ONBOARDING 0.6): enough for 10 + 3 cards and more.
  const pool = mains("M", 20, 0);
  // No impression on cards 1, 3, 5 and 7, Would order on the rest: never NOIMP_STREAK in a row, so staple mode
  // (AC-12-10 step 7) never starts here.
  const kindAt = (p: number): Answer => (p <= 7 && p % 2 === 1 ? "no_impression" : "would_order");

  it("three No impression answers draw three replacements: the stack grows to ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX", async () => {
    expect(K.ONBOARDING_REPLACEMENTS_MAX).toBeGreaterThanOrEqual(3);
    const { deps } = setup({ dishes: pool, now: T0 });
    let state = await getSwipeState(deps);
    const first = batchOf(state);
    expect(first.total).toBe(K.ONBOARDING_CARDS);
    let replacements = 0;
    while (replacements < 3) {
      const before = batchOf(state);
      const kind = kindAt(before.swiped + 1);
      state = await next(deps, state, kind);
      const after = batchOf(state);
      if (kind !== "no_impression") {
        expect(after.cards).toEqual(before.cards);
        continue;
      }
      replacements += 1;
      // One new card, not shown before in this batch; the answered cards keep their places.
      expect(after.total, `after No impression ${replacements}`).toBe(before.total + 1);
      const added = after.cards.filter((id) => !before.cards.includes(id));
      expect(added).toHaveLength(1);
      expect(after.cards.slice(0, after.swiped)).toEqual(before.cards.slice(0, after.swiped));
      expect(new Set(after.cards).size).toBe(after.cards.length);
    }
    expect(batchOf(state).total).toBe(K.ONBOARDING_CARDS + 3);
    // The stack survives a new request (the replacement is stored, not only returned).
    expect(cardsOf(await getSwipeState(deps))).toEqual(batchOf(state).cards);
  });

  it("the fourth No impression draws none; the batch applies after ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX answers", async () => {
    const { deps } = setup({ dishes: pool, now: T0 });
    let state = await getSwipeState(deps);
    // Cards 1-7 (No impression on 1, 3, 5, 7): ONBOARDING_REPLACEMENTS_MAX replacements are drawn, then no more.
    for (let p = 1; p <= 7; p += 1) state = await next(deps, state, kindAt(p));
    expect(batchOf(state).total).toBe(MAX_SHOWN);
    let answered = 7;
    while (state.kind === "batch") {
      state = await next(deps, state, "would_order");
      answered += 1;
      if (state.kind === "batch") expect(state.total).toBe(MAX_SHOWN);
    }
    expect(state.kind).toBe("applied");
    expect(answered).toBe(MAX_SHOWN);
  });

  it("a No impression on the 10th card does not end onboarding: its replacement shows next", async () => {
    const { deps } = setup({ dishes: pool, now: T0 });
    let state = await getSwipeState(deps);
    for (let p = 1; p < K.ONBOARDING_CARDS; p += 1) state = await next(deps, state, "would_order");
    state = await next(deps, state, "no_impression");
    expect(state.kind).toBe("batch");
    const b = batchOf(state);
    expect(b.total).toBe(K.ONBOARDING_CARDS + 1);
    expect(b.swiped).toBe(K.ONBOARDING_CARDS);
    state = await next(deps, state, "would_order");
    expect(state.kind).toBe("applied");
  });

  it("undoing a No impression takes its replacement back out: the same cards in the same order (PRD rule 4, AC-03-13)", async () => {
    const { deps } = setup({ dishes: pool, now: T0 });
    const before = batchOf(await getSwipeState(deps));
    const ni = await answer(deps, before.batchId, 1, "no_impression");
    expect(batchOf(ni).total).toBe(K.ONBOARDING_CARDS + 1);
    const undone = await undoLastSwipe(deps, { batchId: before.batchId });
    expect(batchOf(undone).cards).toEqual(before.cards);
    expect(cardsOf(await getSwipeState(deps))).toEqual(before.cards);
  });

  it("control: in a later batch a No impression counts as one of the SWIPE_BATCH_SIZE cards and draws no replacement", async () => {
    const prior = priorAnswers(14);
    const { deps } = setup({ dishes: [...mains("M", 14, 0), ...prior.dishes], swipes: prior.swipes, now: T0 });
    const first = batchOf(await getSwipeState(deps));
    expect(first.total).toBe(K.SWIPE_BATCH_SIZE);
    const after = await answer(deps, first.batchId, 1, "no_impression");
    expect(batchOf(after).cards).toEqual(first.cards);
  });
});

describe("[safety] onboarding replacements pass the same filters as every card (AC-12-10 step 0, AC-12-12, AC-03-02; #286)", () => {
  // 16 safe mains and four bad rows, each as popular as the safe ones: one breaks pork_free, one is unknown for it,
  // one is relabel_pending (hidden from every user, AC-11-49), one is not meal-eligible.
  const safe = mains("M", 16, 0);
  const bad = [
    ...mains("B", 1, 16, { dietary: { pork_free: "not_compatible" } }),
    ...mains("U", 1, 17, { dietary: { pork_free: "unknown" } }),
    ...mains("R", 1, 18, { source: "relabel_pending" }),
    ...mains("N", 1, 19, { mealEligible: false }),
  ];

  it("pork_free: after three No impressions none of the ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX cards is a bad dish", async () => {
    const { deps } = setup({ dishes: [...safe, ...bad], rules: makeRules(["pork_free"]), now: T0 });
    let state = await getSwipeState(deps);
    for (const kind of ["no_impression", "would_order", "no_impression", "would_order", "no_impression"] as const) {
      state = await next(deps, state, kind);
    }
    const b = batchOf(state);
    expect(b.total).toBe(MAX_SHOWN);
    for (const d of bad) expect(b.cards).not.toContain(d.dish_id);
    for (const id of b.cards) expect(safe.map((d) => d.dish_id)).toContain(id);
  });
});

describe("onboarding replacements follow the home rules (AC-12-11 HOME_CARD_MAX, AC-12-10 step 7, AC-12-26; #286)", () => {
  // A CN home. CN rows are home dishes (AC-12-09: P = P_HOME_WEIGHT x pop_home_CN). Staples: pop_home_CN 0.95, so
  // P = 0.9 x 0.95 = 0.855 >= STAPLE_P 0.8. Non-staples: pop_home_CN 0.75, P = 0.675: above P_GATE_ONBOARDING 0.6,
  // below STAPLE_P. Families distinct: format i with main shellfish (no `mains()` row below index 10 has it).
  const cn = (prefix: string, n: number, start: number, popHomeCn: number) =>
    Array.from({ length: n }, (_, i) =>
      dishRow({
        id: `${prefix}${start + i}/common`,
        country: "CN",
        format: EAT_FORMATS[start + i]!,
        main: "shellfish",
        pattern: PATTERNS[(start + i) % PATTERNS.length],
        popHomeCn,
        chinaTier: "everyday",
      }),
    );
  const isCn = (dishes: readonly DishRow[]) => (id: string) => dishes.some((d) => d.dish_id === id && d.country_code === "CN");

  it("at most HOME_CARD_MAX home cards in the whole stack, replacements included (No impressions not in a row)", async () => {
    // 10 home staples and 10 non-home mains: the home pool alone could fill the stack.
    const home = cn("ST", 10, 0, 0.95);
    const dishes = [...home, ...mains("M", 10, 0)];
    const { deps } = setup({ dishes, taste: { homes: ["CN"] }, now: T0 });
    let state = await getSwipeState(deps);
    for (const kind of ["no_impression", "would_order", "no_impression", "would_order", "no_impression"] as const) {
      state = await next(deps, state, kind);
    }
    const b = batchOf(state);
    expect(b.total).toBe(MAX_SHOWN);
    expect(b.cards.filter(isCn(dishes)).length).toBeLessThanOrEqual(K.HOME_CARD_MAX);
  });

  it("after NOIMP_STREAK No impressions in a row, the next card is a home staple (AC-12-10 step 7, AC-12-26)", async () => {
    expect(K.P_HOME_WEIGHT * 0.95).toBeGreaterThanOrEqual(K.STAPLE_P);
    expect(K.P_HOME_WEIGHT * 0.75).toBeLessThan(K.STAPLE_P);
    // 4 staples (more than the NOIMP_STREAK cards answered first), 6 home non-staples, 10 non-home mains.
    const staples = cn("ST", 4, 0, 0.95);
    const dishes = [...staples, ...cn("NS", 6, 4, 0.75), ...mains("M", 10, 0)];
    const { deps } = setup({ dishes, taste: { homes: ["CN"] }, now: T0 });
    let state = await getSwipeState(deps);
    for (let i = 0; i < K.NOIMP_STREAK; i += 1) state = await next(deps, state, "no_impression");
    const b = batchOf(state);
    const shownSoFar = b.cards.slice(0, b.swiped);
    // A staple is still unshown (4 > NOIMP_STREAK), so the next card is one.
    expect(staples.some((d) => !shownSoFar.includes(d.dish_id))).toBe(true);
    expect(staples.map((d) => d.dish_id)).toContain(b.cards[b.swiped]);
  });
});
