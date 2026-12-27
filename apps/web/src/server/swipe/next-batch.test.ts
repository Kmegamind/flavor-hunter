/**
 * Issue #249 round 2 [safety]: the Swipe state after "Done" is built from the committed state.
 *
 * Spec: docs/features/03-swipe.md AC-03-17 (rewritten 2026-12-27): after `finish_swipe_batch` commits, the next Swipe
 * state (the next batch, or out of cards, AC-03-20) holds no dish that matches a skip term confirmed at this Done
 * (07, AC-07-26) and no dish marked Don't show again at this Done, nor its twins (12, AC-12-05).
 *
 * The screen asks for that state with a reload after Done (pinned in .agent-handoff/swipe/tests.md, round 2), so the
 * server path is: finishBatch (the transaction) then getSwipeState (what src/app/(tabs)/swipe/page.tsx calls). The
 * in-memory store below writes what `finish_swipe_batch` writes in the database: the final answers and their chips on
 * the swipe_actions rows, the signals (Don't show again is the `negative` swipe signal) and the skip terms into the
 * user's rules (user_skip_terms). Real catalog snapshot, real taste model, real shared eligibility function (07).
 * Synthetic dishes only.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  NO_ROWS,
  addDays,
  dishRow,
  mains,
  snapshotFromRows,
  swipeRow,
  type RowArgs,
  type SignalRow,
  type SwipeActionRow,
  type TasteRows,
} from "../../../tests/taste/route-fixtures";
import { makeRules } from "../../engine/eligibility/test-fixtures";
import type { UserRules } from "../../engine/types";
import type { DishRow } from "../catalog/snapshot";
import type { ProfileStore } from "../profile/profile-service";
import { finishBatch, getSwipeState, recordSwipe, type RecapAnswerInput, type SwipeDeps, type SwipeState, type SwipeStore } from "./swipe";

const USER = "11111111-1111-4111-8111-111111111111";
const T0 = "2026-09-01T12:00:00.000Z";

interface MemAction {
  id: string;
  batchId: string;
  position: number;
  dishId: string;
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

/** One user's Swipe rows in memory; `apply` writes what the database function writes, in one step. */
function memoryUser(seed: readonly SwipeActionRow[], rules: { current: UserRules }, nowMs: () => number) {
  const batches: MemBatch[] = [];
  const actions: MemAction[] = [];
  const signals: SignalRow[] = [];
  let last = 0;
  const tick = () => new Date((last = Math.max(last + 1000, nowMs()))).toISOString();
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  for (const r of seed) {
    batches.push({ id: r.batch_id, dishIds: [r.dish_id], startedAt: r.created_at, completedAt: r.batch_completed_at });
    actions.push({ id: r.id, batchId: r.batch_id, position: 1, dishId: r.dish_id, action: r.action, reasons: [...r.reasons], input: r.input, createdAt: r.created_at, undoneAt: r.undone_at });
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
      return { batchCount: batches.length, seenDishIds: batches.flatMap((b) => b.dishIds), curiousCount: 0 };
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
        reasons: a.reasons as never,
        createdAt: a.createdAt,
      })),
    async insertAction(batchId, a) {
      const b = batches.find((x) => x.id === batchId);
      if (!b || b.completedAt !== null) return null;
      if (live(batchId).some((x) => x.position === a.position)) return null;
      const row: MemAction = { id: id(), batchId, position: a.position, dishId: a.dishId, action: a.action, reasons: [...(a.reasons ?? [])], input: a.input, createdAt: tick(), undoneAt: null };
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
    async apply(batchId, applySignals, _snapshot, final) {
      const b = batches.find((x) => x.id === batchId);
      if (!b || b.completedAt !== null) return null;
      if (live(batchId).length !== b.dishIds.length) throw new Error("not every card is answered");
      for (const f of final ?? []) {
        const row = live(batchId).find((a) => a.position === f.position);
        if (!row) continue;
        // A version switch replaces the answer (AC-12-05): the database undoes that card's row.
        if (f.versionChoice) row.undoneAt = tick();
        else Object.assign(row, { action: f.action, reasons: [...f.reasons] });
        for (const t of f.skipTerms) {
          if (!rules.current.skipTerms.includes(t.term)) rules.current = { ...rules.current, skipTerms: [...rules.current.skipTerms, t.term] };
        }
      }
      for (const s of applySignals) {
        signals.push({ id: s.id, kind: s.kind, dish_id: s.dishId, version_id: null, dimension: null, chip: null, source: s.source, undone_at: null, created_at: s.createdAt });
      }
      b.completedAt = tick();
      return `snap-${batchId}`;
    },
  };

  const rows = (): SwipeActionRow[] =>
    actions.map((a) => ({
      id: a.id,
      batch_id: a.batchId,
      position: a.position,
      dish_id: a.dishId,
      version_id: a.dishId,
      action: a.action,
      reasons: a.reasons,
      input: a.input,
      undone_at: a.undoneAt,
      created_at: a.createdAt,
      batch_completed_at: batches.find((b) => b.id === a.batchId)?.completedAt ?? null,
    }));
  return { store, rows, signals: () => [...signals] };
}

const emptyProfileStore: ProfileStore = {
  loadUserData: async () => ({ homeRegions: [], favourites: [], customFlavours: new Map(), heat: null, signals: [] }),
  latestSnapshots: async () => [],
  saveSnapshot: async () => {
    throw new Error("the swipe service stores its snapshot through apply()");
  },
};

function setup(dishes: readonly DishRow[], seed: readonly SwipeActionRow[]) {
  let catalog = snapshotFromRows(dishes);
  const rules = { current: makeRules() };
  const clock = { now: addDays(T0, 1) };
  const mem = memoryUser(seed, rules, () => Date.parse(clock.now));
  const tasteRows = async (userId: string): Promise<TasteRows> => {
    if (userId !== USER) throw new Error("tasteRows read for another user");
    return { ...NO_ROWS, swipeActions: mem.rows(), signals: mem.signals() };
  };
  const deps: SwipeDeps = {
    eligibility: {
      sessionUserId: async () => USER,
      // Read on every request: a skip term stored by Done counts from the next read on.
      userRules: async () => rules.current,
      catalog: async () => catalog,
      events: { lastEvent: async () => null, insert: async () => {} },
      warn: () => {},
    },
    catalog: async () => catalog,
    store: () => mem.store,
    profileStore: () => emptyProfileStore,
    newSeed: () => "seed-249-next",
    warn: () => {},
    tasteRows,
    now: () => new Date(clock.now),
  };
  return { deps, rules, setDishes: (rows: readonly DishRow[]) => void (catalog = snapshotFromRows(rows)) };
}

/** Every batch after the current one, answered Would order with Done, until out of cards. */
async function shownUntilOut(deps: SwipeDeps, maxBatches = 12) {
  const shown: string[] = [];
  let end: SwipeState["kind"] | "still_going" = "still_going";
  for (let i = 0; i < maxBatches; i += 1) {
    const state = await getSwipeState(deps);
    if (state.kind !== "batch") {
      end = state.kind;
      break;
    }
    shown.push(...state.cards.map((c) => c.dishId));
    for (let p = state.swiped + 1; p <= state.total; p += 1) {
      await recordSwipe(deps, { batchId: state.batchId, position: p, action: "would_order", input: "button" });
    }
    await finishBatch(deps, { batchId: state.batchId, answers: [] });
  }
  return { shown, end };
}

// Three earlier answers, so the first batch is a later batch (AC-12-11), not the onboarding stack.
const PRIOR = mains("P", 3, 0);
const PRIOR_SWIPES = PRIOR.map((d) => swipeRow(d.dish_id, "would_order", addDays(T0, -3)));
// Ten plain mains (no pork main among them: MAINS[(j * 2) % 15] for j = 3..12) and three pork mains.
const POOL = mains("N", 10, 3);
const PORK = (["SE", "TR", "US"] as const).map((country, i) =>
  dishRow({ id: `PK${i}/common`, country, format: (["plate", "porridge", "pancake"] as const)[i], main: "pork" }),
);
const PORK_IDS = PORK.map((d) => d.dish_id);
const ALL = [...PRIOR, ...POOL, ...PORK];

/** The twin of `d` (AC-12-05): same pattern, eat format and main, another country and concept (similarity 1). */
const twinOf = (d: DishRow) =>
  dishRow({
    id: `twin_of_${d.concept_id}/common`,
    country: "JP",
    format: d.eat_format as RowArgs["format"],
    main: d.main_ingredient as RowArgs["main"],
    pattern: d.pattern as RowArgs["pattern"],
  });

/**
 * Answers the first batch Wouldn't order, picks the dish for Don't show again (a non-pork dish) and the one for "Has
 * something I don't eat", publishes the twin of the Don't show again dish, then taps Done with `chips` on or off.
 */
async function runDone(withChips: boolean) {
  const { deps, rules, setDishes } = setup(ALL, PRIOR_SWIPES);
  const first = await getSwipeState(deps);
  if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
  const firstIds = first.cards.map((c) => c.dishId);
  const excludedCard = first.cards.find((c) => !PORK_IDS.includes(c.dishId))!;
  const skipCard = first.cards.find((c) => c.position !== excludedCard.position)!;
  const excluded = ALL.find((d) => d.dish_id === excludedCard.dishId)!;
  const twin = twinOf(excluded);
  setDishes([...ALL, twin]);
  for (let p = 1; p <= first.total; p += 1) {
    await recordSwipe(deps, { batchId: first.batchId, position: p, action: "wouldnt_order", input: "button" });
  }
  const answers: RecapAnswerInput[] = withChips
    ? [
        { position: excludedCard.position, action: "wouldnt_order", chips: ["dont_show"] },
        {
          position: skipCard.position,
          action: "wouldnt_order",
          chips: ["has_avoided"],
          skipTerms: [{ term: "pork", ingredient: "Pork" }],
        },
      ]
    : [];
  const applied = await finishBatch(deps, { batchId: first.batchId, answers });
  expect(applied.kind).toBe("applied");
  return { deps, rules, firstIds, excluded: excluded.dish_id, twin: twin.dish_id };
}

describe("[safety] the Swipe state after Done is built from the committed state (AC-03-17, AC-07-26, AC-12-05)", () => {
  it("control: with no chip at Done, the twin and the unseen pork dishes do come up later", async () => {
    const { deps, firstIds, twin } = await runDone(false);
    const unseenPork = PORK_IDS.filter((d) => !firstIds.includes(d));
    expect(unseenPork.length).toBeGreaterThan(0);
    const { shown } = await shownUntilOut(deps);
    expect(shown).toContain(twin);
    expect(shown).toEqual(expect.arrayContaining(unseenPork));
  });

  it("the skip term confirmed at Done is in the user's rules before the next batch is read", async () => {
    const { rules } = await runDone(true);
    expect(rules.current.skipTerms).toContain("pork");
  });

  it("the very next state holds no dish matching the new skip term, and not the Don't show again dish or its twin", async () => {
    const { deps, excluded, twin } = await runDone(true);
    const next = await getSwipeState(deps);
    expect(["batch", "out_of_cards"]).toContain(next.kind);
    if (next.kind !== "batch") return;
    const ids = next.cards.map((c) => c.dishId);
    for (const pork of PORK_IDS) expect(ids).not.toContain(pork);
    expect(ids).not.toContain(excluded);
    expect(ids).not.toContain(twin);
  });

  it("no later batch, until out of cards, ever holds one of them", async () => {
    const { deps, excluded, twin } = await runDone(true);
    const { shown, end } = await shownUntilOut(deps);
    expect(end).toBe("out_of_cards");
    for (const pork of PORK_IDS) expect(shown).not.toContain(pork);
    expect(shown).not.toContain(excluded);
    expect(shown).not.toContain(twin);
  });
});
