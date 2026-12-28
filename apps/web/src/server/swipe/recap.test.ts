/**
 * Issue #249: the batch recap on the server (src/server/swipe/swipe.ts). The last card no longer applies the batch:
 * it opens the recap, and "Done" applies the final answers (moves and chips) in one update.
 *
 * Specs: docs/features/03-swipe.md AC-03-05, AC-03-17, AC-03-18, AC-03-33, AC-03-34 and open questions 5 and 6
 * (closed 2026-12-25); docs/features/12-taste-model.md AC-12-05, AC-12-08.
 *
 * Pinned interface (see .agent-handoff/swipe/tests.md):
 *   - `finishBatch(deps, { batchId, answers })` is exported from ./swipe. `answers` holds one entry per recap dish:
 *     `{ position, action, chips?, wantToEat?, skipTerms? }` with `action` on the shared scale (Crave, Would order,
 *     Wouldn't order, No impression), `chips` from `too_spicy`, `too_sweet`, `has_avoided`, `other_version`,
 *     `dont_show`, and `skipTerms` as `{ term, ingredient }[]`. A position the answers leave out keeps its swiped answer.
 *     Invalid answers (a position outside the batch, a position twice, an `eat` card changed) reject with a SwipeError
 *     and apply nothing.
 *   - `SwipeStore.apply(batchId, signals, snapshot, final)`: the fourth argument is the batch's final answers, one per
 *     card in position order, `{ position, action, reasons, wantToEat, skipTerms }`, written in the same transaction.
 *     Chips only on a Wouldn't order answer, `wantToEat` only on No impression, skip terms only with `has_avoided` on.
 * In-memory fakes; synthetic dishes only.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { NO_ROWS, withTaste, type SwipeActionRow } from "../../../tests/taste/route-fixtures";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { ProfileSnapshot } from "../../engine/profile/types";
import type { Dish, UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { getEligibleDishes } from "../eligibility/service";
import type { AppEventRow } from "../events/log-event";
import { placeIndex } from "../places/places";
import type { ProfileStore } from "../profile/profile-service";
import type { SignalInput } from "../signals/signals";
import { swipeView } from "./cards";
import {
  finishBatch,
  getSwipeState,
  recordSwipe,
  SwipeError,
  type StoredAction,
  type SwipeDeps,
  type SwipeState,
  type SwipeStore,
} from "./swipe";

const USER = "11111111-1111-4111-8111-111111111111";

function dish(i: number, extra: Parameters<typeof makeDish>[0] = {}): Dish {
  const code = `X${String.fromCharCode(65 + i)}`;
  return withTaste(
    makeDish({ dishId: `R-${i}/ref`, conceptId: `R-${i}`, canonicalName: `Recap dish ${code}`, countryCode: code, mealRole: "main", ...extra }),
  );
}

const catalogOf = (dishes: readonly Dish[]): CatalogSnapshot => ({
  engineVersion: "test-v1",
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishes,
  dishById: new Map(dishes.map((d) => [d.dishId, d])),
  regionPriors: [],
  loadMs: 1,
});

interface FinalAnswer {
  position: number;
  action: string;
  reasons: readonly string[];
  wantToEat: boolean;
  skipTerms: readonly { term: string; ingredient: string }[];
  versionChoice?: { conceptId: string; versionId: string };
}

interface ApplyCall {
  batchId: string;
  signals: (SignalInput & { id: string; createdAt: string })[];
  snapshot: ProfileSnapshot;
  final: FinalAnswer[];
}

/** An in-memory SwipeStore with the table rules; `apply` writes the final answers onto the batch's rows. */
function memoryStore() {
  const batches: { id: string; dishIds: string[]; startedAt: string; completedAt: string | null }[] = [];
  const actions: (StoredAction & { versionId?: string; undoneAt: string | null })[] = [];
  const applied: ApplyCall[] = [];
  let clock = Date.UTC(2026, 11, 27, 12, 0, 0);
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
      return { batchCount: batches.length, seenDishIds: batches.flatMap((b) => b.dishIds), curiousCount: 0 };
    },
    ledgerDishIds: async () => [],
    stampedDishIds: async () => [],
    async createBatch(dishIds) {
      if (batches.some((b) => b.completedAt === null)) return null;
      const b = { id: id(), dishIds: [...dishIds], startedAt: tick(), completedAt: null };
      batches.push(b);
      return { ...b };
    },
    liveActions: async (batchId) =>
      live(batchId).map((a) => ({
        id: a.id,
        batchId: a.batchId,
        position: a.position,
        dishId: a.dishId,
        action: a.action,
        input: a.input,
        reasons: a.reasons ?? [],
        createdAt: a.createdAt,
      })),
    async insertAction(batchId, a) {
      const b = batches.find((x) => x.id === batchId);
      if (!b || b.completedAt !== null) return null;
      if (live(batchId).some((x) => x.position === a.position)) return null;
      const row = { id: id(), batchId, ...a, createdAt: tick(), undoneAt: null };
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
      return { ...b, completedAt: null };
    },
    async discardBatch(batchId) {
      const i = batches.findIndex((x) => x.id === batchId && x.completedAt === null);
      if (i >= 0) batches.splice(i, 1);
    },
    // The fourth argument (issue #249): the final answers, written with the batch in one transaction.
    async apply(batchId: string, signals: readonly ApplyCall["signals"][number][], snapshot: ProfileSnapshot, final?: readonly FinalAnswer[]) {
      const b = batches.find((x) => x.id === batchId);
      if (!b || b.completedAt !== null) return null;
      if (live(batchId).length !== b.dishIds.length) throw new Error("not every card is answered");
      for (const f of final ?? []) {
        const row = live(batchId).find((a) => a.position === f.position);
        if (row) Object.assign(row, { action: f.action, reasons: [...f.reasons] });
      }
      b.completedAt = tick();
      applied.push({ batchId, signals: [...signals], snapshot, final: [...(final ?? [])] });
      return `snap-${applied.length}`;
    },
  } as SwipeStore;

  const rows = (): SwipeActionRow[] =>
    actions.map((a) => ({
      id: a.id,
      batch_id: a.batchId,
      position: a.position,
      dish_id: a.dishId,
      version_id: a.versionId ?? a.dishId,
      action: a.action,
      reasons: [...(a.reasons ?? [])],
      input: a.input,
      undone_at: a.undoneAt,
      created_at: a.createdAt,
      batch_completed_at: batches.find((b) => b.id === a.batchId)?.completedAt ?? null,
    }));
  return { store, batches, applied, rows };
}

const emptyProfileStore: ProfileStore = {
  loadUserData: async () => ({ homeRegions: [], favourites: [], customFlavours: new Map(), heat: null, signals: [] }),
  latestSnapshots: async () => [],
  saveSnapshot: async () => {
    throw new Error("the swipe service stores its snapshot through apply()");
  },
};

function setup(options: { dishes?: Dish[]; rules?: { current: UserRules } } = {}) {
  const dishes = options.dishes ?? Array.from({ length: 16 }, (_, i) => dish(i));
  const mem = memoryStore();
  const events: AppEventRow[] = [];
  const badged: string[] = [];
  const catalog = catalogOf(dishes);
  const deps: SwipeDeps = {
    eligibility: {
      sessionUserId: async () => USER,
      // Read on every request, so assigning `rules.current` is the user changing My rules.
      userRules: async () => options.rules?.current ?? makeRules(),
      catalog: async () => catalog,
      events: { lastEvent: async () => null, insert: async (r) => void events.push(r) },
      warn: () => {},
    },
    catalog: async () => catalog,
    store: () => mem.store,
    profileStore: () => emptyProfileStore,
    newSeed: () => "seed",
    warn: () => {},
    async setMyTasteBadge(userId) {
      badged.push(userId);
    },
    tasteRows: async () => ({ ...NO_ROWS, swipeActions: mem.rows() }),
  };
  const named = (name: string) => events.filter((e) => e.event_name === name);
  return { deps, mem, named, badged };
}

type Answer = "crave" | "would_order" | "wouldnt_order" | "no_impression" | "eat";

/** Answers every card of a new batch with `kinds` (cycled); returns the batch and the state after the last card. */
async function answerAll(deps: SwipeDeps, kinds: readonly Answer[]) {
  const first = await getSwipeState(deps);
  if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
  let last: SwipeState = first;
  // Until every card is answered, reading the total from the latest state: an onboarding No impression appends a
  // replacement card (AC-01-24, #250).
  for (let p = 1; last.kind === "batch" && last.swiped < last.total; p += 1) {
    last = await recordSwipe(deps, { batchId: first.batchId, position: p, action: kinds[(p - 1) % kinds.length]!, input: "button" });
  }
  return { first, last };
}

describe("the last card opens the recap; nothing is applied before Done (AC-03-17, AC-03-33)", () => {
  it("the last answer returns the batch with every card answered, not applied; no snapshot, badge or Picks Refreshed event", async () => {
    const { deps, mem, named, badged } = setup();
    const { first, last } = await answerAll(deps, ["would_order"]);
    expect(last.kind).toBe("batch");
    if (last.kind !== "batch") return;
    expect(last.batchId).toBe(first.batchId);
    expect(last.swiped).toBe(last.total);
    expect(last.cards.every((c) => c.action === "would_order")).toBe(true);
    expect(mem.applied).toEqual([]);
    expect(mem.batches[0]!.completedAt).toBeNull();
    expect(badged).toEqual([]);
    expect(named("picks_refreshed_shown")).toEqual([]);
    expect(named("swipe_batch_completed")).toEqual([]);
  });

  it("a later read resumes on the recap (AC-03-05): the same batch, every card answered, still not applied", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["crave", "wouldnt_order"]);
    const again = await getSwipeState(deps);
    expect(again.kind).toBe("batch");
    if (again.kind !== "batch") return;
    expect(again.batchId).toBe(first.batchId);
    expect(again.swiped).toBe(again.total);
    expect(mem.applied).toEqual([]);
  });
});

describe("Done applies the final answers in one update (AC-03-17, AC-03-33, AC-12-08)", () => {
  it("applies once, with a moved answer in place of the swiped one, and returns Picks Refreshed", async () => {
    const { deps, mem, named, badged } = setup();
    const { first } = await answerAll(deps, ["would_order"]);
    const state = await finishBatch(deps, {
      batchId: first.batchId,
      answers: [
        { position: 1, action: "crave" },
        { position: 2, action: "wouldnt_order" },
        { position: 3, action: "no_impression" },
      ],
    });
    expect(state.kind).toBe("applied");
    if (state.kind !== "applied") return;
    expect(state.batchId).toBe(first.batchId);
    expect(state.refresh.lines.length).toBeGreaterThanOrEqual(1);
    expect(state.refresh.lines.length).toBeLessThanOrEqual(2);

    expect(mem.applied).toHaveLength(1);
    const final = mem.applied[0]!.final;
    expect(final.map((f) => f.position)).toEqual(first.cards.map((c) => c.position));
    expect(final.slice(0, 4).map((f) => f.action)).toEqual(["crave", "wouldnt_order", "no_impression", "would_order"]);
    // The replayed rows carry the final answers, so the profile is built from them (AC-12-08).
    const rows = mem.rows().filter((r) => r.undone_at === null);
    expect(rows.find((r) => r.position === 1)?.action).toBe("crave");
    expect(rows.find((r) => r.position === 2)?.action).toBe("wouldnt_order");

    const completed = named("swipe_batch_completed");
    expect(completed).toHaveLength(1);
    expect(completed[0]!.props).toMatchObject({
      counts: { crave: 1, wouldnt_order: 1, no_impression: 1, would_order: first.total - 3 },
    });
    expect(named("picks_refreshed_shown")).toHaveLength(1);
    expect(badged).toEqual([USER]);
  });

  it("Done with no change applies the swiped answers as they are", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["crave", "would_order"]);
    const state = await finishBatch(deps, { batchId: first.batchId, answers: [] });
    expect(state.kind).toBe("applied");
    expect(mem.applied[0]!.final.map((f) => f.action)).toEqual(first.cards.map((_, i) => (i % 2 === 0 ? "crave" : "would_order")));
  });

  it("a second Done for the same batch applies nothing more (stale)", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["would_order"]);
    await finishBatch(deps, { batchId: first.batchId, answers: [] });
    await expect(finishBatch(deps, { batchId: first.batchId, answers: [] })).rejects.toBeInstanceOf(SwipeError);
    expect(mem.applied).toHaveLength(1);
  });

  it("Done before every card is answered applies nothing", async () => {
    const { deps, mem } = setup();
    const first = await getSwipeState(deps);
    if (first.kind !== "batch") throw new Error("expected a batch");
    await recordSwipe(deps, { batchId: first.batchId, position: 1, action: "would_order", input: "button" });
    await expect(finishBatch(deps, { batchId: first.batchId, answers: [] })).rejects.toBeInstanceOf(SwipeError);
    expect(mem.applied).toEqual([]);
  });

  it.each([
    ["a position outside the batch", [{ position: 99, action: "crave" as const }]],
    ["a position twice", [{ position: 1, action: "crave" as const }, { position: 1, action: "would_order" as const }]],
  ])("refuses %s and applies nothing", async (_name, answers) => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["would_order"]);
    await expect(finishBatch(deps, { batchId: first.batchId, answers })).rejects.toBeInstanceOf(SwipeError);
    expect(mem.applied).toEqual([]);
  });

  it("an I'm eating this now card is not in the recap: its answer cannot be changed by Done (03 open question 5)", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["eat", "would_order"]);
    await expect(
      finishBatch(deps, { batchId: first.batchId, answers: [{ position: 1, action: "crave" }] }),
    ).rejects.toBeInstanceOf(SwipeError);
    expect(mem.applied).toEqual([]);
    const state = await finishBatch(deps, { batchId: first.batchId, answers: [{ position: 2, action: "crave" }] });
    expect(state.kind).toBe("applied");
    expect(mem.applied[0]!.final.find((f) => f.position === 1)?.action).toBe("eat");
  });
});

describe("chips map to the engine's events (AC-03-34, AC-12-05)", () => {
  it("only Don't show again excludes the dish: it writes the Not for me signal; Too spicy and Too sweet do not", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    await finishBatch(deps, {
      batchId: first.batchId,
      answers: [
        { position: 1, action: "wouldnt_order", chips: ["dont_show"] },
        { position: 2, action: "wouldnt_order", chips: ["too_spicy", "too_sweet"] },
      ],
    });
    const call = mem.applied[0]!;
    const negatives = call.signals.filter((s) => s.kind === "negative").map((s) => s.dishId);
    expect(negatives).toEqual([first.cards[0]!.dishId]);
    expect(call.final.find((f) => f.position === 1)?.reasons).toEqual(["dont_show"]);
    expect(call.final.find((f) => f.position === 2)?.reasons).toEqual(["too_spicy", "too_sweet"]);
    // Excluded from now on: the next batch never holds the dish (AC-12-05 excluded, AC-07-13).
    const next = await getSwipeState(deps);
    if (next.kind === "batch") expect(next.cards.map((c) => c.dishId)).not.toContain(first.cards[0]!.dishId);
  });

  it("a dish moved out of Wouldn't order keeps no chip, even if the request still carries one (AC-03-33)", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    try {
      await finishBatch(deps, {
        batchId: first.batchId,
        answers: [{ position: 1, action: "would_order", chips: ["dont_show", "too_spicy"] }],
      });
    } catch (error) {
      // Refusing the request is also correct; then nothing is applied.
      expect(error).toBeInstanceOf(SwipeError);
      expect(mem.applied).toEqual([]);
      return;
    }
    const call = mem.applied[0]!;
    expect(call.final.find((f) => f.position === 1)).toMatchObject({ action: "would_order", reasons: [] });
    expect(call.signals.filter((s) => s.kind === "negative")).toEqual([]);
  });

  it("+ Want to eat on a No impression dish adds it to Want to eat with no taste weight (AC-03-34)", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["no_impression"]);
    await finishBatch(deps, { batchId: first.batchId, answers: [{ position: 1, action: "no_impression", wantToEat: true }] });
    const call = mem.applied[0]!;
    expect(call.final.find((f) => f.position === 1)).toMatchObject({ action: "no_impression", wantToEat: true, reasons: [] });
    expect(call.final.filter((f) => f.wantToEat).map((f) => f.position)).toEqual([1]);
    // No taste weight: no taste signal is written for it.
    expect(call.signals.filter((s) => s.dishId === first.cards[0]!.dishId)).toEqual([]);
  });

  it("Want to eat is not stored on any pile but No impression", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["no_impression"]);
    try {
      await finishBatch(deps, { batchId: first.batchId, answers: [{ position: 1, action: "crave", wantToEat: true }] });
    } catch (error) {
      expect(error).toBeInstanceOf(SwipeError);
      return;
    }
    expect(mem.applied[0]!.final.find((f) => f.position === 1)?.wantToEat).toBe(false);
  });

  it("Has something I don't eat: the picked ingredient joins the skip terms at Done, with its chip (03 open question 6)", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    await finishBatch(deps, {
      batchId: first.batchId,
      answers: [
        {
          position: 1,
          action: "wouldnt_order",
          chips: ["has_avoided"],
          skipTerms: [{ term: "peanut", ingredient: "Peanuts" }],
        },
      ],
    });
    expect(mem.applied[0]!.final.find((f) => f.position === 1)).toMatchObject({
      reasons: ["has_avoided"],
      skipTerms: [{ term: "peanut", ingredient: "Peanuts" }],
    });
  });

  it("a skip term whose chip is off (cleared by a move) adds nothing (03 open question 6, AC-12-08)", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    try {
      await finishBatch(deps, {
        batchId: first.batchId,
        answers: [{ position: 1, action: "would_order", skipTerms: [{ term: "peanut", ingredient: "Peanuts" }] }],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(SwipeError);
      return;
    }
    expect(mem.applied[0]!.final.flatMap((f) => f.skipTerms)).toEqual([]);
  });

  it("every field the taste model reads on a final answer is set (CLAUDE.md spec rule 4)", async () => {
    const { deps, mem } = setup();
    const { first } = await answerAll(deps, ["crave", "wouldnt_order", "no_impression"]);
    await finishBatch(deps, { batchId: first.batchId, answers: [{ position: 2, action: "wouldnt_order", chips: ["too_spicy"] }] });
    for (const f of mem.applied[0]!.final) {
      expect(f.position).toBeGreaterThan(0);
      expect(f.action).toBeTruthy();
      expect(Array.isArray(f.reasons)).toBe(true);
      expect(typeof f.wantToEat).toBe("boolean");
      expect(Array.isArray(f.skipTerms)).toBe(true);
    }
    for (const r of mem.rows().filter((x) => x.undone_at === null)) {
      expect(r.version_id).toBeTruthy();
      expect(r.batch_completed_at).toBeTruthy();
    }
  });
});

describe("[safety] after Done, Picks Refreshed names no dish the user's rules refuse (AC-03-18, AC-07-17)", () => {
  it("a Crave on a dish that a rule refuses by Done, or with unknown composition for it, never appears in a change line", async () => {
    // Ten mains, so the first stack (ONBOARDING_CARDS) holds them all; two of them fail pork_free.
    const porky = dish(3, { dietary: { pork_free: "not_compatible" } });
    const unknown = dish(4, { dietary: { pork_free: "unknown" } });
    const dishes = Array.from({ length: 10 }, (_, i) => (i === 3 ? porky : i === 4 ? unknown : dish(i)));
    const rules = { current: makeRules() };
    const { deps } = setup({ dishes, rules });
    const { first } = await answerAll(deps, ["crave"]);
    expect(first.cards.map((c) => c.dishId)).toEqual(expect.arrayContaining([porky.dishId, unknown.dishId]));
    rules.current = makeRules(["pork_free"]);
    const state = await finishBatch(deps, { batchId: first.batchId, answers: [] });
    if (state.kind !== "applied") throw new Error(`expected applied, got ${state.kind}`);
    for (const line of state.refresh.lines) {
      expect(line).not.toContain(porky.canonicalName);
      expect(line).not.toContain(unknown.canonicalName);
    }
  });
});

// Coordinator-confirmed default (2026-12-27, tests.md open question 1): a recap "Not the version I know" pick travels
// with Done (`versionId` on the answer) and is stored only while that chip is still on at Done; the dish then gets no
// answer and the version choice is stored (AC-12-05). The picker offers only versions that pass the rules (AC-12-30).
describe("Not the version I know in the recap: the pick waits for Done (AC-12-05, AC-12-30, default 2026-12-27)", () => {
  /** Every concept R-i has a second version R-i/alt; `alt` overrides that version's fields. */
  function withAlternates(alt: Parameters<typeof makeDish>[0] = {}): Dish[] {
    return Array.from({ length: 16 }, (_, i) => [
      dish(i),
      dish(i, { dishId: `R-${i}/alt`, canonicalName: `Recap dish X${String.fromCharCode(65 + i)} (other)`, ...alt }),
    ]).flat();
  }
  const otherVersionOf = (dishes: readonly Dish[], shown: string) => {
    const concept = dishes.find((d) => d.dishId === shown)!.conceptId;
    return dishes.find((d) => d.conceptId === concept && d.dishId !== shown)!;
  };

  it("with the chip on at Done the version choice is stored and the dish gets no answer: no signal names it", async () => {
    const dishes = withAlternates();
    const { deps, mem } = setup({ dishes });
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    const shown = first.cards[0]!.dishId;
    const other = otherVersionOf(dishes, shown);
    const state = await finishBatch(deps, {
      batchId: first.batchId,
      answers: [{ position: 1, action: "wouldnt_order", chips: ["other_version"], versionId: other.dishId }],
    });
    expect(state.kind).toBe("applied");
    const final = mem.applied[0]!.final.find((f) => f.position === 1)!;
    expect(final.versionChoice).toEqual({ conceptId: other.conceptId, versionId: other.dishId });
    expect(final.reasons).toContain("other_version");
    expect(mem.applied[0]!.signals.filter((s) => s.dishId === shown)).toEqual([]);
  });

  it.each([
    ["the chip is off at Done", { action: "wouldnt_order", chips: [] as string[] }],
    ["the dish was moved to another pile", { action: "would_order", chips: ["other_version"] }],
  ])("no version choice is stored when %s; the dish keeps its answer", async (_name, answer) => {
    const dishes = withAlternates();
    const { deps, mem } = setup({ dishes });
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    const other = otherVersionOf(dishes, first.cards[0]!.dishId);
    try {
      await finishBatch(deps, { batchId: first.batchId, answers: [{ position: 1, ...answer, versionId: other.dishId }] });
    } catch (error) {
      // Refusing the request is also correct; then nothing is applied.
      expect(error).toBeInstanceOf(SwipeError);
      expect(mem.applied).toEqual([]);
      return;
    }
    expect(mem.applied[0]!.final.filter((f) => f.versionChoice !== undefined)).toEqual([]);
    expect(mem.applied[0]!.final.find((f) => f.position === 1)).toMatchObject({ action: answer.action });
    expect(mem.applied[0]!.final.find((f) => f.position === 1)?.reasons ?? []).not.toContain("other_version");
  });

  it.each([
    ["breaks a rule", "not_compatible"],
    ["has unknown composition for a rule", "unknown"],
  ] as const)("[safety] a version that %s is never stored as the choice", async (_name, status) => {
    const dishes = withAlternates();
    const rules = { current: makeRules() };
    const { deps, mem } = setup({ dishes, rules });
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    const card = first.cards[0]!;
    const refused = otherVersionOf(dishes, card.dishId);
    // Before Done the user adds pork_free, which the other version breaks (or is unknown for); the shown one passes.
    // (The catalog holds these same objects, so this is the label the eligibility function reads at Done.)
    (refused as { dietary: Dish["dietary"] }).dietary = { ...refused.dietary, pork_free: status };
    rules.current = makeRules(["pork_free"]);
    try {
      await finishBatch(deps, {
        batchId: first.batchId,
        answers: [{ position: card.position, action: "wouldnt_order", chips: ["other_version"], versionId: refused.dishId }],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(SwipeError);
      expect(mem.applied).toEqual([]);
      return;
    }
    expect(mem.applied[0]!.final.filter((f) => f.versionChoice !== undefined)).toEqual([]);
  });
});

// Round 2 (coordinator default 2026-12-27, AC-03-37; review-correctness finding 1): a version switch replaces the
// dish's answer while Don't show again excludes the dish and its twins, so one dish carries one of them. The client
// turns them off for each other; the server refuses a final answer that still carries both (AC-03-17 failure path).
describe("a final answer with both a version choice and Don't show again is refused (AC-03-37, AC-03-17)", () => {
  function withAlternates(): Dish[] {
    return Array.from({ length: 16 }, (_, i) => [
      dish(i),
      dish(i, { dishId: `R-${i}/alt`, canonicalName: `Recap dish X${String.fromCharCode(65 + i)} (other)` }),
    ]).flat();
  }
  const otherVersionOf = (dishes: readonly Dish[], shown: string) => {
    const concept = dishes.find((d) => d.dishId === shown)!.conceptId;
    return dishes.find((d) => d.conceptId === concept && d.dishId !== shown)!;
  };

  it.each([
    ["other_version first", ["other_version", "dont_show"]],
    ["dont_show first", ["dont_show", "other_version"]],
    ["with has_avoided too", ["has_avoided", "other_version", "dont_show"]],
  ])("refused with nothing stored (%s): no apply, no signal, no snapshot, no event, the batch stays open", async (_name, chips) => {
    const dishes = withAlternates();
    const { deps, mem, named, badged } = setup({ dishes });
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    const other = otherVersionOf(dishes, first.cards[0]!.dishId);
    await expect(
      finishBatch(deps, {
        batchId: first.batchId,
        answers: [
          {
            position: 1,
            action: "wouldnt_order",
            chips,
            versionId: other.dishId,
            skipTerms: [{ term: "peanut", ingredient: "Peanuts" }],
          },
          { position: 2, action: "crave" },
        ],
      }),
    ).rejects.toBeInstanceOf(SwipeError);
    expect(mem.applied).toEqual([]);
    expect(mem.batches[0]!.completedAt).toBeNull();
    expect(badged).toEqual([]);
    expect(named("swipe_batch_completed")).toEqual([]);
    expect(named("picks_refreshed_shown")).toEqual([]);
    // The recap can be sent again (the client kept every pile and chip): a corrected Done then applies.
    const state = await finishBatch(deps, {
      batchId: first.batchId,
      answers: [{ position: 1, action: "wouldnt_order", chips: ["dont_show"] }],
    });
    expect(state.kind).toBe("applied");
  });

  it("Has something I don't eat combines with either: version + ingredient, and Don't show again + ingredient, both apply", async () => {
    const dishes = withAlternates();
    const { deps, mem } = setup({ dishes });
    const { first } = await answerAll(deps, ["wouldnt_order"]);
    const other = otherVersionOf(dishes, first.cards[0]!.dishId);
    const state = await finishBatch(deps, {
      batchId: first.batchId,
      answers: [
        {
          position: 1,
          action: "wouldnt_order",
          chips: ["has_avoided", "other_version"],
          versionId: other.dishId,
          skipTerms: [{ term: "peanut", ingredient: "Peanuts" }],
        },
        {
          position: 2,
          action: "wouldnt_order",
          chips: ["has_avoided", "dont_show"],
          skipTerms: [{ term: "cilantro", ingredient: "Cilantro" }],
        },
      ],
    });
    expect(state.kind).toBe("applied");
    const final = mem.applied[0]!.final;
    expect(final.find((f) => f.position === 1)).toMatchObject({
      versionChoice: { conceptId: other.conceptId, versionId: other.dishId },
      skipTerms: [{ term: "peanut", ingredient: "Peanuts" }],
    });
    expect(final.find((f) => f.position === 1)!.reasons).not.toContain("dont_show");
    expect(final.find((f) => f.position === 2)).toMatchObject({ skipTerms: [{ term: "cilantro", ingredient: "Cilantro" }] });
    expect(final.find((f) => f.position === 2)!.reasons).toEqual(expect.arrayContaining(["has_avoided", "dont_show"]));
    // The version dish gets no answer from this batch: no Not for me signal names it (AC-03-37).
    expect(mem.applied[0]!.signals.filter((s) => s.dishId === first.cards[0]!.dishId)).toEqual([]);
  });
});

// Round 2, review-safety minor 1 (CLAUDE.md "dietary safety is tested on every surface"; AC-07-17, AC-07-18): the
// recap is a surface that shows dishes. It is the page's view of a fully answered batch (src/app/(tabs)/swipe/page.tsx:
// getSwipeState, then swipeView with getEligibleDishes). A dish that breaks a rule added before the recap is shown, or
// whose composition is unknown for that rule, never appears in it.
describe("[safety] the recap never shows a dish that breaks a rule or has unknown composition for it (AC-07-17, AC-03-33)", () => {
  it.each([
    ["breaks the rule", "not_compatible"],
    ["has unknown composition for the rule", "unknown"],
  ] as const)("a swiped dish that %s is left out of the resumed recap", async (_name, status) => {
    const dishes = Array.from({ length: 10 }, (_, i) => dish(i));
    const rules = { current: makeRules() };
    const { deps } = setup({ dishes, rules });
    const { first } = await answerAll(deps, ["would_order", "wouldnt_order", "crave", "no_impression"]);
    const hidden = dishes.find((d) => d.dishId === first.cards[1]!.dishId)!;
    // The catalog holds these same objects, so this is the label the eligibility function reads on the next load.
    (hidden as { dietary: Dish["dietary"] }).dietary = { ...hidden.dietary, pork_free: status };
    rules.current = makeRules(["pork_free"]);

    const state = await getSwipeState(deps);
    if (state.kind !== "batch") throw new Error(`expected the recap, got ${state.kind}`);
    expect(state.swiped).toBe(state.total);
    const view = swipeView(state, await getEligibleDishes(USER, "swipe", deps.eligibility), placeIndex([]));
    if (view.kind !== "batch") throw new Error(`expected the recap view, got ${view.kind}`);
    const ids = view.cards.map((c) => c.dishId);
    const names = view.cards.map((c) => c.card.name);
    expect(ids).not.toContain(hidden.dishId);
    expect(names).not.toContain(hidden.canonicalName);
    // Every other answered dish is still there.
    expect(ids).toEqual(first.cards.map((c) => c.dishId).filter((id) => id !== hidden.dishId));
  });
});
