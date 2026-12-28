/**
 * The Today card menu on the server, on the shared answer scale (issue #251; docs/features/02-today.md AC-02-26,
 * AC-02-27, AC-02-36; 04-feedback.md AC-04-10, AC-04-11; 07 AC-07-18; 11 AC-11-58; 12 AC-12-05, AC-12-08; PRD rule 6).
 * Replaces the issue #71 tests of the retired old-scale menu (Too mild, Too heavy, Save for later; AC-04-13 retired
 * 2026-12-23).
 *
 * In-memory fakes for the catalog, the rules (read live from the stored list rows and skip terms, as getUserRules
 * does), Today sessions (which run the real #75 re-check on every read), signals, list rows and events.
 *
 * Interface these tests expect (proposed by the test writer; a rename goes through a test change request):
 *   POST /api/signals `{ signal, dishId, segment, slot?, sessionId? }`, signal one of
 *     not_for_me, too_spicy, too_sweet, has_avoided, save. "Not the version I know" is not a signal: the picker route
 *     stores the version choice (AC-02-36: no answer is recorded). "Has something I don't eat" is sent after the
 *     picker route stored the skip term(s) (AC-07-26), so the server re-checks the shown picks with the new term.
 *   CardSignalResult: `signalId` (the id POST /api/signals/undo takes; for Save it is the list row's id, as the ledger
 *     undo already takes a user_signals or a user_dish_lists id), `replacement` (Not for me: the slot's new pick or
 *     null), `replacements` (has_avoided: `{ slot, pick }` for every shown slot whose pick the new skip term made
 *     ineligible, pick null when nothing eligible is left), `already` (Save: "want_to_eat" or "liked" when the dish
 *     already has a live row; nothing written).
 *   CardSignalDeps gains `lists: CardListStore` (below): `live(userId, versionId)`, `add(userId, row)`,
 *     `end(userId, rowId, reason)`; the signal store's `record` input gains `chip` and `versionId`.
 *
 * Coordinator defaults pending (spec.md open questions 1 and 2): Save writes a want_to_eat row (source card) with Undo,
 * and "Already in ..." with nothing written; Not for me with no eligible replacement answers `replacement: null`.
 * Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { ProfileSignal } from "../../engine/profile/types";
import type { Dish, FlavourGrammar, UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import { todayRecheck } from "../eligibility/recheck";
import type { AppEventRow, EventStore } from "../events/log-event";
import type { TodayPickView, TodayUserContext } from "../today/picks";
import type { StoredPick, TodaySession, TodaySessionStore } from "../today/sessions";
import { cardSignalResponse, parseCardSignalRequest, undoCardSignalResponse, type CardSignalDeps } from "./card-signals";

const USER = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";

type ListName = "liked" | "want_to_eat" | "not_for_me";
type Reason = "remove" | "move" | "undo";

/** A `user_dish_lists` row as the fake keeps it. */
interface ListRow {
  id: string;
  list: ListName;
  dishId: string;
  versionId: string;
  source: string;
  removedAt: string | null;
  removalReason: Reason | null;
  /** `user_dish_lists.moved_from` (#340): on a Not for me row, the id of the row it moved off; else null. */
  movedFrom?: string | null;
}

/** What one stored card signal carried (a `user_signals` row). */
interface SignalRow {
  id: string;
  kind: string;
  dishId: string;
  versionId: string | null;
  chip: string | null;
  source: string;
  undoneAt: string | null;
}

const grammar = (...items: { ingredient: string; optional?: boolean }[]): FlavourGrammar => ({
  base: [],
  body: items.map((i) => ({ ingredient: i.ingredient, prominence: 0.8, drives: [], ...(i.optional ? { optional: true } : {}) })),
  accent: [],
});

function dish(id: string, extra: Parameters<typeof makeDish>[0] = {}): Dish {
  return makeDish({
    dishId: `${id}/ref`,
    conceptId: id,
    canonicalName: id,
    countryCode: "NL",
    region: "Testregion",
    flavourGrammar: grammar({ ingredient: "rice" }),
    ...extra,
  });
}
const withPork = (id: string, extra: Parameters<typeof makeDish>[0] = {}) =>
  dish(id, { flavourGrammar: grammar({ ingredient: "rice" }, { ingredient: "pork belly" }), ...extra });
const withOptionalPork = (id: string) =>
  dish(id, { flavourGrammar: grammar({ ingredient: "rice" }, { ingredient: "pork floss", optional: true }) });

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

/**
 * Fake row ids are UUIDs, as `user_signals.id` and `user_dish_lists.id` are, so the undo route may refuse a non-UUID
 * id before it reaches the store (round 2, review-correctness finding 7). Prefixes keep the three kinds apart.
 */
const fakeUuid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;

function memorySignals() {
  const rows: SignalRow[] = [];
  return {
    rows,
    async record(_userId: string, input: Record<string, unknown>): Promise<ProfileSignal> {
      const row: SignalRow = {
        id: fakeUuid("5160a100", rows.length + 1),
        kind: String(input.kind),
        dishId: String(input.dishId),
        versionId: (input.versionId as string | undefined) ?? null,
        chip: (input.chip as string | undefined) ?? null,
        source: String(input.source),
        undoneAt: null,
      };
      rows.push(row);
      return { ...row, createdAt: new Date().toISOString() } as unknown as ProfileSignal;
    },
    async undo(_userId: string, id: string): Promise<ProfileSignal | null> {
      const row = rows.find((r) => r.id === id && r.undoneAt === null);
      if (!row) return null;
      row.undoneAt = new Date().toISOString();
      return { ...row, createdAt: row.undoneAt } as unknown as ProfileSignal;
    },
    /**
     * #358 (AC-02-44, proposed by the test writer): the user's signal with this id when it is already undone, else null.
     * Lets a repeated Undo be answered as already undone instead of 404.
     */
    async undone(_userId: string, id: string) {
      const row = rows.find((r) => r.id === id && r.undoneAt !== null);
      return row ? { id: row.id, dishId: row.dishId, versionId: row.versionId, chip: row.chip } : null;
    },
    /**
     * #358 round 2 (AC-02-44, proposed by the test writer): true when the user has a live (not undone) card signal with
     * this chip on this version. Lets a repeated Not for me Undo finish a half-landed list step only when no newer live
     * Not for me stands for the dish.
     */
    async liveChip(_userId: string, versionId: string, chip: string) {
      return rows.some((r) => r.undoneAt === null && r.chip === chip && (r.versionId ?? r.dishId) === versionId);
    },
  };
}

/** The proposed `CardListStore`: the user's `user_dish_lists` rows (one live row per version, AC-12-08). */
function memoryLists(initial: Omit<ListRow, "id" | "removedAt" | "removalReason">[] = []) {
  const rows: ListRow[] = initial.map((r, i) => ({ ...r, id: fakeUuid("5eed0000", i + 1), removedAt: null, removalReason: null }));
  return {
    rows,
    async live(_userId: string, versionId: string) {
      const row = rows.find((r) => r.versionId === versionId && r.removedAt === null);
      return row ? { id: row.id, list: row.list } : null;
    },
    async add(
      _userId: string,
      row: { list: ListName; dishId: string; versionId: string; source?: string; movedFrom?: string | null },
    ) {
      if (rows.some((r) => r.versionId === row.versionId && r.removedAt === null))
        throw new Error("one live row per (user_id, version_id)");
      const stored: ListRow = {
        id: fakeUuid("1157a000", rows.length + 1),
        list: row.list,
        dishId: row.dishId,
        versionId: row.versionId,
        source: row.source ?? "card",
        removedAt: null,
        removalReason: null,
        movedFrom: row.movedFrom ?? null,
      };
      rows.push(stored);
      return { id: stored.id };
    },
    /** #358 (AC-02-44, proposed): true when the user's row with this id was ended as `undo` (a Save already undone). */
    async undone(_userId: string, rowId: string) {
      return rows.some((r) => r.id === rowId && r.removedAt !== null && r.removalReason === "undo");
    },
    async end(_userId: string, rowId: string, reason: Reason) {
      const row = rows.find((r) => r.id === rowId && r.removedAt === null);
      if (!row) return false;
      row.removedAt = new Date().toISOString();
      row.removalReason = reason;
      return true;
    },
    /** As the real store: clears removedAt / removalReason on this one row, only if it was ended as `move`;
     * refused (as the one-live-row index does) while another row of the version is live. */
    async restore(_userId: string, rowId: string) {
      const row = rows.find((r) => r.id === rowId && r.removedAt !== null && r.removalReason === "move");
      if (!row) return false;
      if (rows.some((r) => r.versionId === row.versionId && r.removedAt === null))
        throw new Error("one live row per (user_id, version_id)");
      row.removedAt = null;
      row.removalReason = null;
      return true;
    },
    /**
     * Issue #352 (coordinator design): the RPC `not_for_me_list` behind one store call, all or nothing. A live Liked or
     * Want to eat row is ended as `move` and a card Not for me row with movedFrom = it is written; no live row: the Not
     * for me row with movedFrom null; already on Not for me: nothing, both ids null. Pinned on the local stack in
     * tests/db/not-for-me-list.test.ts.
     */
    async notForMe(_userId: string, row: { dishId: string; versionId: string }) {
      const live = rows.find((r) => r.versionId === row.versionId && r.removedAt === null);
      if (live?.list === "not_for_me") return { notForMeId: null, movedFromId: null };
      if (live) {
        live.removedAt = new Date().toISOString();
        live.removalReason = "move";
      }
      const stored: ListRow = {
        id: fakeUuid("1157a000", rows.length + 1),
        list: "not_for_me",
        dishId: row.dishId,
        versionId: row.versionId,
        source: "card",
        removedAt: null,
        removalReason: null,
        movedFrom: live?.id ?? null,
      };
      rows.push(stored);
      return { notForMeId: stored.id, movedFromId: live?.id ?? null };
    },
    /**
     * Issue #352: the RPC `undo_not_for_me_list` behind one store call, all or nothing: ends the live card Not for me
     * row as `undo` and restores its movedFrom row (only one ended as `move`, only with no other live row of the
     * version); false and nothing changed when there is no such Not for me row.
     */
    async undoNotForMe(_userId: string, notForMeId: string) {
      const row = rows.find((r) => r.id === notForMeId && r.removedAt === null && r.list === "not_for_me" && r.source === "card");
      if (!row) return false;
      row.removedAt = new Date().toISOString();
      row.removalReason = "undo";
      const moved = rows.find((r) => r.id === row.movedFrom && r.removedAt !== null && r.removalReason === "move");
      if (moved && !rows.some((r) => r.versionId === moved.versionId && r.removedAt === null)) {
        moved.removedAt = null;
        moved.removalReason = null;
      }
      return true;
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
    ctx?: Partial<TodayUserContext>;
    base?: UserRules;
    lists?: Omit<ListRow, "id" | "removedAt" | "removalReason">[];
  } = {},
) {
  const signals = memorySignals();
  const lists = memoryLists(options.lists);
  const events = memoryEvents();
  /** The user's skip terms (`user_skip_terms`); the ingredient picker route adds to them (AC-07-26). */
  const skipTerms: string[] = [];
  // Rules as the app reads them (getUserRules): Not for me = the live not_for_me list rows (dish and version ids).
  const userRules = async (): Promise<UserRules> => ({
    ...(options.base ?? makeRules()),
    skipTerms: [...skipTerms],
    notForMe: lists.rows
      .filter((r) => r.list === "not_for_me" && r.removedAt === null)
      .flatMap((r) => [r.dishId, r.versionId]),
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
  const deps = { eligibility, sessions, userContext, events, signals, lists, warn: () => {} } as unknown as CardSignalDeps;
  const eligibleIds = async () => new Set((await getEligibleDishes(USER, "today", eligibility)).dishById.keys());
  return { deps, signals, lists, events, sessions, skipTerms, eligibleIds };
}

const post = (url: string, body: unknown) => new Request(url, { method: "POST", body: JSON.stringify(body) });

async function send(deps: CardSignalDeps, body: Record<string, unknown>) {
  const response = await cardSignalResponse(post("http://test/api/signals", body), deps);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function undo(deps: CardSignalDeps, id: unknown) {
  const response = await undoCardSignalResponse(post("http://test/api/signals/undo", { signalId: id }), deps);
  return response.status;
}

const at = (slot: number, segment: "cook" | "eat" = slot <= 3 ? "cook" : "eat") => ({
  segment,
  slot,
  sessionId: SESSION,
});

const BOARD = ["C1/ref", "C2/ref", "C3/ref", "E1/ref", "E2/ref", "E3/ref"];
const boardDishes = () => ["C1", "C2", "C3", "E1", "E2", "E3"].map((id) => dish(id));

type Replacement = { slot: number; pick: TodayPickView | null };

describe("parseCardSignalRequest: the menu's signals on the shared scale (AC-02-26)", () => {
  it("accepts Not for me, Too spicy, Too sweet, Has something I don't eat and Save to Want to eat", () => {
    for (const signal of ["not_for_me", "too_spicy", "too_sweet", "has_avoided", "save"]) {
      expect(parseCardSignalRequest({ signal, dishId: "X/ref", segment: "cook" }), signal).not.toBeNull();
    }
  });

  it("refuses the retired items (Too mild, Too heavy; AC-04-13 retired) and the version chip, which is no answer", () => {
    for (const signal of ["too_mild", "too_heavy", "other_version", "dont_show", "loved"]) {
      expect(parseCardSignalRequest({ signal, dishId: "X/ref", segment: "cook" }), signal).toBeNull();
    }
    expect(parseCardSignalRequest({ signal: "save", dishId: "", segment: "cook" })).toBeNull();
    expect(parseCardSignalRequest({ signal: "save", dishId: "X/ref", segment: "lunch" })).toBeNull();
    expect(parseCardSignalRequest(null)).toBeNull();
  });
});

describe("Too spicy and Too sweet: Wouldn't order with that chip, the card stays (AC-02-26, AC-02-36, AC-04-10)", () => {
  it.each(["too_spicy", "too_sweet"])("%s stores one wouldnt_order signal with the chip, source card, on the shown version", async (chip) => {
    const { deps, signals, lists, sessions } = setup([...boardDishes(), dish("SPARE")], BOARD);
    const r = await send(deps, { signal: chip, dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(200);
    expect(signals.rows).toHaveLength(1);
    expect(signals.rows[0]).toMatchObject({ kind: "wouldnt_order", dishId: "C2/ref", versionId: "C2/ref", chip, source: "card" });
    expect(r.body.signalId).toBe(signals.rows[0]!.id);
    // The card stays: no replacement, no list row, the session keeps the dish.
    expect(r.body.replacement ?? null).toBeNull();
    expect(lists.rows).toHaveLength(0);
    expect(sessions.current.picks.map((p) => p.dishId)).toEqual(BOARD);
  });

  it("logs card_signal with the dish, chip and segment", async () => {
    const { deps, events } = setup(boardDishes(), BOARD);
    await send(deps, { signal: "too_sweet", dishId: "E1/ref", ...at(4) });
    const logged = events.rows.filter((e) => e.event_name === "card_signal");
    expect(logged).toHaveLength(1);
    expect(logged[0]!.props).toMatchObject({ dish_id: "E1/ref", signal: "too_sweet", segment: "eat" });
  });

  // Revised for #358 (AC-02-44): a second Undo of the same signal is answered as already undone (200), not 404.
  it("Undo sets undone_at on that signal; a second Undo is answered as already undone, not 404 (PRD rule 4, AC-02-44)", async () => {
    const { deps, signals } = setup(boardDishes(), BOARD);
    const r = await send(deps, { signal: "too_spicy", dishId: "C3/ref", ...at(3) });
    expect(await undo(deps, r.body.signalId)).toBe(200);
    expect(signals.rows[0]!.undoneAt).not.toBeNull();
    expect(await undo(deps, r.body.signalId)).toBe(200);
  });

  it("answers 401 when signed out and 400 for a bad body, storing nothing", async () => {
    const { deps, signals, lists } = setup(boardDishes(), BOARD);
    expect((await send(deps, { signal: "too_mild", dishId: "C1/ref", segment: "cook" })).status).toBe(400);
    const signedOut = { ...deps, eligibility: { ...deps.eligibility, sessionUserId: async () => null } } as CardSignalDeps;
    expect((await send(signedOut, { signal: "too_spicy", dishId: "C1/ref", segment: "cook" })).status).toBe(401);
    expect(signals.rows).toHaveLength(0);
    expect(lists.rows).toHaveLength(0);
  });
});

describe("Not for me = Wouldn't order + Don't show again (AC-02-27, AC-04-11, AC-12-05)", () => {
  it("stores a wouldnt_order signal with chip dont_show (source card) and a live Not for me list row (source card)", async () => {
    const { deps, signals, lists } = setup([...boardDishes(), dish("SPARE")], BOARD);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(200);
    expect(signals.rows).toHaveLength(1);
    expect(signals.rows[0]).toMatchObject({ kind: "wouldnt_order", dishId: "C2/ref", chip: "dont_show", source: "card" });
    const live = lists.rows.filter((row) => row.removedAt === null);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ list: "not_for_me", dishId: "C2/ref", versionId: "C2/ref", source: "card" });
  });

  it("the dish is excluded afterwards (ineligible for this user)", async () => {
    const { deps, eligibleIds } = setup([...boardDishes(), dish("SPARE")], BOARD);
    expect((await eligibleIds()).has("C2/ref")).toBe(true);
    await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect((await eligibleIds()).has("C2/ref")).toBe(false);
  });

  it("returns the next best eligible dish for the same slot and segment, never the dish or one already shown", async () => {
    const { deps, sessions } = setup([...boardDishes(), dish("SPARE-A"), dish("SPARE-B")], BOARD);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    const replacement = r.body.replacement as TodayPickView;
    expect(replacement.slot).toBe(2);
    expect(replacement.segment).toBe("cook");
    expect(["SPARE-A/ref", "SPARE-B/ref"]).toContain(replacement.dish.dishId);
    expect(sessions.current.picks.find((p) => p.slot === 2)?.dishId).toBe(replacement.dish.dishId);
  });

  it("[safety] the replacement comes only from the eligible dishes: a rule-breaking or unknown dish is never sent", async () => {
    const breaks = dish("BREAKS", { dietary: { dairy_free: "not_compatible" } });
    const unknown = dish("UNKNOWN", { dietary: { dairy_free: "unknown" } });
    const { deps, sessions } = setup([...boardDishes(), breaks, unknown, dish("SPARE")], BOARD, {
      base: makeRules(["dairy_free"]),
    });
    const r = await send(deps, { signal: "not_for_me", dishId: "C1/ref", ...at(1) });
    expect(r.status).toBe(200);
    expect((r.body.replacement as TodayPickView | null)?.dish.dishId).toBe("SPARE/ref");
    const sent = JSON.stringify(r.body);
    expect(sent).not.toContain("BREAKS/ref");
    expect(sent).not.toContain("UNKNOWN/ref");
    expect(sessions.current.picks.map((p) => p.dishId)).not.toContain("BREAKS/ref");
    expect(sessions.current.picks.map((p) => p.dishId)).not.toContain("UNKNOWN/ref");
  });

  it("keeps the Taste of home guarantee (PRD rule 6): the only home pick is replaced by a home dish", async () => {
    const home = (id: string) => dish(id, { countryCode: "JP", region: "East Asia" });
    const dishes = [home("H1"), ...boardDishes().slice(1), dish("SPARE-A"), dish("SPARE-B"), home("H2")];
    const board = ["H1/ref", ...BOARD.slice(1)];
    const { deps } = setup(dishes, board, { ctx: { homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }] } });
    const r = await send(deps, { signal: "not_for_me", dishId: "H1/ref", ...at(1) });
    const replacement = r.body.replacement as TodayPickView;
    expect(replacement.dish.dishId).toBe("H2/ref");
    expect(replacement.isHomePick).toBe(true);
  });

  it("[coordinator default pending, Q2] no eligible dish left: replacement is null, the signal and list row are still stored", async () => {
    const { deps, signals, lists } = setup(boardDishes(), BOARD);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(200);
    expect(r.body.replacement).toBeNull();
    expect(signals.rows).toHaveLength(1);
    expect(lists.rows.filter((row) => row.list === "not_for_me" && row.removedAt === null)).toHaveLength(1);
  });

  // The round-1 test "sends no replacement for an older session" is replaced by the #341 block at the end of this file
  // (coordinator chat ruling 2026-12-27: a stale screen's card is still replaced, AC-02-27).

  it("Undo undoes the answer and ends the Not for me row with removal_reason undo; the dish is eligible again (AC-11-58)", async () => {
    const { deps, signals, lists, eligibleIds } = setup([...boardDishes(), dish("SPARE")], BOARD);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(await undo(deps, r.body.signalId)).toBe(200);
    expect(signals.rows[0]!.undoneAt).not.toBeNull();
    const row = lists.rows.find((x) => x.list === "not_for_me")!;
    expect(row.removedAt).not.toBeNull();
    expect(row.removalReason).toBe("undo");
    expect((await eligibleIds()).has("C2/ref")).toBe(true);
  });
});

describe("[safety] Has something I don't eat re-checks every shown pick (AC-02-36, AC-07-18, AC-07-26)", () => {
  // The ingredient picker route has already stored the skip term when the menu sends has_avoided.
  const dishes = () => [
    withPork("C1"),
    withPork("C2"),
    dish("C3"),
    withOptionalPork("E1"),
    withPork("E2"),
    dish("E3"),
    dish("SPARE-C1"),
    dish("SPARE-C2"),
    dish("SPARE-E1"),
    withPork("SPARE-PORK"),
  ];
  const porky = new Set(["C1/ref", "C2/ref", "E2/ref", "SPARE-PORK/ref"]);

  it("stores a wouldnt_order signal with chip has_avoided (source card) and writes no list row", async () => {
    const { deps, signals, lists, skipTerms } = setup(dishes(), BOARD);
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(200);
    expect(signals.rows).toHaveLength(1);
    expect(signals.rows[0]).toMatchObject({ kind: "wouldnt_order", dishId: "C2/ref", chip: "has_avoided", source: "card" });
    expect(lists.rows).toHaveLength(0);
  });

  it("the tapped card and every other shown pick the new term makes ineligible are replaced; no replacement holds the term", async () => {
    const { deps, sessions, skipTerms } = setup(dishes(), BOARD);
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "C2/ref", ...at(2) });
    const replacements = r.body.replacements as Replacement[];
    expect(Array.isArray(replacements), "the answer lists the replaced slots").toBe(true);
    // Slots 1, 2 (cook) and 5 (eat) held a dish with pork as a non-optional ingredient.
    expect(replacements.map((x) => x.slot).sort()).toEqual([1, 2, 5]);
    for (const { slot, pick } of replacements) {
      if (pick === null) continue;
      expect(porky.has(pick.dish.dishId), `slot ${slot} got ${pick.dish.dishId}`).toBe(false);
      expect(pick.slot).toBe(slot);
      expect(pick.segment).toBe(slot <= 3 ? "cook" : "eat");
    }
    // What the server keeps for the session holds no dish with the term either.
    for (const p of sessions.current.picks) expect(porky.has(p.dishId), p.dishId).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain("SPARE-PORK/ref");
  });

  it("an optional ingredient keeps its card (07 AC-07-12): E1 with optional pork is not replaced", async () => {
    const { deps, sessions, skipTerms } = setup(dishes(), BOARD);
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "E1/ref", ...at(4) });
    expect(r.status).toBe(200);
    const replacements = r.body.replacements as Replacement[];
    expect(Array.isArray(replacements), "the answer lists the replaced slots").toBe(true);
    const own = replacements.find((x) => x.slot === 4);
    // Either no entry for the slot, or the same dish (with its "Skip the ..." note).
    if (own) expect(own.pick?.dish.dishId).toBe("E1/ref");
    expect(sessions.current.picks.find((p) => p.slot === 4)?.dishId).toBe("E1/ref");
  });

  it("keeps the Taste of home guarantee (PRD rule 6): a dropped home pick is replaced by an eligible home dish", async () => {
    const home = (id: string, pork: boolean) =>
      (pork ? withPork : dish)(id, { countryCode: "JP", region: "East Asia" });
    const all = [home("H1", true), ...dishes().slice(1), home("H2", false)];
    const board = ["H1/ref", ...BOARD.slice(1)];
    const { deps, skipTerms } = setup(all, board, { ctx: { homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }] } });
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "C2/ref", ...at(2) });
    const slot1 = (r.body.replacements as Replacement[]).find((x) => x.slot === 1);
    expect(slot1?.pick?.dish.dishId).toBe("H2/ref");
    expect(slot1?.pick?.isHomePick).toBe(true);
  });

  it("[safety] a rule-breaking or unknown dish never fills a dropped slot", async () => {
    const breaks = dish("BREAKS", { dietary: { dairy_free: "not_compatible" } });
    const unknown = dish("UNKNOWN", { dietary: { dairy_free: "unknown" } });
    const { deps, sessions, skipTerms } = setup([...dishes(), breaks, unknown], BOARD, { base: makeRules(["dairy_free"]) });
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.replacements), "the answer lists the replaced slots").toBe(true);
    const sent = JSON.stringify(r.body);
    expect(sent).not.toContain("BREAKS/ref");
    expect(sent).not.toContain("UNKNOWN/ref");
    for (const p of sessions.current.picks) expect(["BREAKS/ref", "UNKNOWN/ref"]).not.toContain(p.dishId);
  });

  it("Undo removes the answer and its chip but keeps the skip term: a replaced dish does not come back (AC-12-08)", async () => {
    const { deps, signals, sessions, skipTerms, eligibleIds } = setup(dishes(), BOARD);
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "C2/ref", ...at(2) });
    expect(await undo(deps, r.body.signalId)).toBe(200);
    expect(signals.rows[0]!.undoneAt).not.toBeNull();
    expect(skipTerms).toEqual(["pork"]);
    expect((await eligibleIds()).has("C2/ref")).toBe(false);
    const again = await sessions.latestSince(USER, new Date(0), await getEligibleDishes(USER, "today", deps.eligibility));
    for (const p of again!.picks) expect(porky.has(p.dishId), p.dishId).toBe(false);
  });
});

describe("[coordinator default pending, Q1] Save to Want to eat (AC-02-26)", () => {
  it("adds a live want_to_eat row (source card, the shown version); the card stays; no answer is stored", async () => {
    const { deps, lists, signals, sessions } = setup(boardDishes(), BOARD);
    const r = await send(deps, { signal: "save", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(200);
    const live = lists.rows.filter((row) => row.removedAt === null);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ list: "want_to_eat", dishId: "C2/ref", versionId: "C2/ref", source: "card" });
    expect(signals.rows.filter((s) => s.kind === "wouldnt_order")).toHaveLength(0);
    expect(r.body.replacement ?? null).toBeNull();
    expect(r.body.already ?? null).toBeNull();
    expect(sessions.current.picks.map((p) => p.dishId)).toEqual(BOARD);
  });

  it("Undo ends that row with removal_reason undo (AC-11-58)", async () => {
    const { deps, lists } = setup(boardDishes(), BOARD);
    const r = await send(deps, { signal: "save", dishId: "C2/ref", ...at(2) });
    expect(typeof r.body.signalId).toBe("string");
    expect(await undo(deps, r.body.signalId)).toBe(200);
    expect(lists.rows[0]).toMatchObject({ list: "want_to_eat", removalReason: "undo" });
    expect(lists.rows[0]!.removedAt).not.toBeNull();
  });

  it.each([
    ["want_to_eat", "want_to_eat"],
    ["liked", "liked"],
  ] as const)("a dish already on %s: nothing is written and the answer says already %s", async (list, already) => {
    const { deps, lists, signals } = setup(boardDishes(), BOARD, {
      lists: [{ list, dishId: "C2/ref", versionId: "C2/ref", source: "swipe" }],
    });
    const r = await send(deps, { signal: "save", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(200);
    expect(r.body.already).toBe(already);
    expect(lists.rows).toHaveLength(1);
    expect(lists.rows[0]!.removedAt).toBeNull();
    expect(signals.rows).toHaveLength(0);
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

// ------------------------------------------------------------------------------------------------ round 2
//
// Today batch round 2 (review-correctness 1, 2; review-safety 2; coordinator 2026-12-27). The board the user sees can
// differ from the stored session: a swap (public.swaps) or a version switch ("Not the version I know") shows another
// dish in a slot, and another tab can start a newer session. The server must act on what the user SEES.
//
// Interface pinned here (proposed by the test writer; a rename goes through a test change request):
//   POST /api/signals takes `shown: { slot, dishId }[]`: every card as the Today screen shows it now, both segments,
//   after swaps and version switches. The tapped card is `{ slot, dishId }` of the request itself.
//   - has_avoided: every shown dish that getEligibleDishes no longer returns is listed in `replacements` (AC-07-18),
//     whatever the stored session holds, and also when `sessionId` is not the latest session.
//   - not_for_me: the replacement is the next best eligible dish of the segment; never the shown dish the user
//     excluded, and never the dish the user moved away from in that slot (the swap's original, or the version shown
//     before the switch) (AC-02-27).
// Every pick sent is still built only from getEligibleDishes(userId, "today") (AC-07-17).

/** The board as the screen shows it: `ids[i]` in slot i + 1. */
const shownOf = (ids: readonly string[]) => ids.map((dishId, i) => ({ slot: i + 1, dishId }));
/** BOARD with one slot showing another dish. */
const boardWith = (slot: number, dishId: string) => BOARD.map((id, i) => (i + 1 === slot ? dishId : id));

describe("[safety] round 2: Has something I don't eat acts on the board the user sees (AC-02-36, AC-07-17, AC-07-18)", () => {
  it("on a swapped card: the swapped-in dish holding the term is replaced, never by itself or a dish with the term", async () => {
    // The session holds C2 in slot 2; the user swapped it for SWAP (pork belly) and taps the swapped card.
    const dishes = [...boardDishes(), withPork("SWAP"), dish("SPARE-A"), dish("SPARE-B"), withPork("SPARE-PORK")];
    const { deps, signals, skipTerms } = setup(dishes, BOARD);
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "SWAP/ref", ...at(2), shown: shownOf(boardWith(2, "SWAP/ref")) });
    expect(r.status).toBe(200);
    expect(signals.rows[0]).toMatchObject({ dishId: "SWAP/ref", versionId: "SWAP/ref", chip: "has_avoided" });
    const own = (r.body.replacements as Replacement[] | undefined)?.find((x) => x.slot === 2);
    expect(own, "the tapped swapped card's slot is listed").toBeTruthy();
    expect(own!.pick?.dish.dishId).not.toBe("SWAP/ref");
    expect(["SWAP/ref", "SPARE-PORK/ref"]).not.toContain(own!.pick?.dish.dishId);
    expect(JSON.stringify(r.body)).not.toContain("SPARE-PORK/ref");
  });

  it("on another card: a swapped-in dish elsewhere on the board that holds the term is replaced too", async () => {
    // Slot 1 (C1) holds pork; slot 2 shows the swapped-in SWAP with pork, while the session still holds C2 (no pork).
    const dishes = [withPork("C1"), ...boardDishes().slice(1), withPork("SWAP"), dish("SPARE-A"), dish("SPARE-B")];
    const { deps, skipTerms } = setup(dishes, BOARD);
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "C1/ref", ...at(1), shown: shownOf(boardWith(2, "SWAP/ref")) });
    expect(r.status).toBe(200);
    const replacements = (r.body.replacements as Replacement[] | undefined) ?? [];
    expect(replacements.map((x) => x.slot).sort(), "slots 1 and 2 are replaced").toEqual([1, 2]);
    for (const { pick } of replacements) expect(["C1/ref", "SWAP/ref"]).not.toContain(pick?.dish.dishId);
  });

  it("on a version-switched card: the picked version holding the term is replaced, never by itself", async () => {
    // The session holds PHO/beef in slot 2; "Not the version I know" switched the card to PHO/pork.
    const beef = dish("PHO", { dishId: "PHO/beef", conceptId: "PHO", flavourGrammar: grammar({ ingredient: "beef" }) });
    const porkVersion = withPork("PHO", { dishId: "PHO/pork", conceptId: "PHO" });
    const dishes = [...boardDishes(), beef, porkVersion, dish("SPARE-A"), dish("SPARE-B")];
    const board = boardWith(2, "PHO/beef");
    const { deps, skipTerms } = setup(dishes, board);
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "PHO/pork", ...at(2), shown: shownOf(boardWith(2, "PHO/pork")) });
    expect(r.status).toBe(200);
    const own = (r.body.replacements as Replacement[] | undefined)?.find((x) => x.slot === 2);
    expect(own, "the switched card's slot is listed").toBeTruthy();
    expect(own!.pick?.dish.dishId).not.toBe("PHO/pork");
  });

  it("on another card: a version-switched card elsewhere that holds the term is replaced too", async () => {
    const beef = dish("PHO", { dishId: "PHO/beef", conceptId: "PHO", flavourGrammar: grammar({ ingredient: "beef" }) });
    const porkVersion = withPork("PHO", { dishId: "PHO/pork", conceptId: "PHO" });
    const dishes = [withPork("C1"), ...boardDishes().slice(1), beef, porkVersion, dish("SPARE-A"), dish("SPARE-B")];
    const { deps, skipTerms } = setup(dishes, boardWith(2, "PHO/beef"));
    skipTerms.push("pork");
    const r = await send(deps, { signal: "has_avoided", dishId: "C1/ref", ...at(1), shown: shownOf(boardWith(2, "PHO/pork")) });
    const replacements = (r.body.replacements as Replacement[] | undefined) ?? [];
    expect(replacements.map((x) => x.slot).sort(), "slots 1 and 2 are replaced").toEqual([1, 2]);
    for (const { pick } of replacements) expect(["C1/ref", "PHO/pork"]).not.toContain(pick?.dish.dishId);
  });

  it("with a session that is no longer the latest (another tab refreshed): every shown card holding the term is still listed (review-safety 2)", async () => {
    const dishes = [withPork("C1"), withPork("C2"), dish("C3"), dish("E1"), withPork("E2"), dish("E3"), dish("SPARE-A"), dish("SPARE-E")];
    const porky = ["C1/ref", "C2/ref", "E2/ref"];
    const { deps, skipTerms } = setup(dishes, BOARD);
    skipTerms.push("pork");
    const stale = "33333333-3333-4333-8333-333333333333";
    const r = await send(deps, { signal: "has_avoided", dishId: "C2/ref", segment: "cook", slot: 2, sessionId: stale, shown: shownOf(BOARD) });
    expect(r.status).toBe(200);
    const replacements = (r.body.replacements as Replacement[] | undefined) ?? [];
    expect(replacements.map((x) => x.slot).sort(), "every shown slot with pork is listed").toEqual([1, 2, 5]);
    for (const { slot, pick } of replacements) {
      if (pick === null) continue;
      expect(porky, `slot ${slot}`).not.toContain(pick.dish.dishId);
    }
  });
});

describe("round 2: Not for me acts on the shown dish; the replacement is the next best, not the dish moved away from (AC-02-27, AC-02-36)", () => {
  it("[safety] on a swapped card: the swapped-in dish is the one excluded and never comes back; the swap's original is not the replacement", async () => {
    const dishes = [...boardDishes(), dish("SWAP"), dish("SPARE-A"), dish("SPARE-B")];
    const { deps, signals, lists } = setup(dishes, BOARD);
    const r = await send(deps, { signal: "not_for_me", dishId: "SWAP/ref", ...at(2), shown: shownOf(boardWith(2, "SWAP/ref")) });
    expect(r.status).toBe(200);
    expect(signals.rows[0]).toMatchObject({ dishId: "SWAP/ref", chip: "dont_show" });
    expect(lists.rows.filter((x) => x.removedAt === null)).toEqual([expect.objectContaining({ list: "not_for_me", dishId: "SWAP/ref" })]);
    const replacement = r.body.replacement as TodayPickView | null;
    expect(replacement, "a spare is left, so the card is replaced").not.toBeNull();
    expect(replacement!.dish.dishId).not.toBe("SWAP/ref");
    expect(replacement!.dish.dishId, "not the dish the user swapped away from").not.toBe("C2/ref");
    expect(["SPARE-A/ref", "SPARE-B/ref"]).toContain(replacement!.dish.dishId);
    expect(replacement).toMatchObject({ slot: 2, segment: "cook" });
  });

  it("on a version-switched card: the replacement is the next best eligible dish, not the version shown before", async () => {
    const before = dish("PHO", { dishId: "PHO/beef", conceptId: "PHO", flavourGrammar: grammar({ ingredient: "beef" }) });
    const picked = dish("PHO", { dishId: "PHO/chicken", conceptId: "PHO", flavourGrammar: grammar({ ingredient: "chicken" }) });
    const dishes = [...boardDishes(), before, picked, dish("SPARE-A"), dish("SPARE-B")];
    const { deps, signals } = setup(dishes, boardWith(2, "PHO/beef"));
    const shown = boardWith(2, "PHO/chicken");
    const r = await send(deps, { signal: "not_for_me", dishId: "PHO/chicken", ...at(2), shown: shownOf(shown) });
    expect(r.status).toBe(200);
    expect(signals.rows[0]).toMatchObject({ dishId: "PHO/chicken", versionId: "PHO/chicken" });
    const replacement = r.body.replacement as TodayPickView | null;
    expect(replacement, "a spare is left, so the card is replaced").not.toBeNull();
    // Any eligible dish may be the next best (seed-independent, test change request R2-2), but never the excluded
    // dish, the version shown before the switch, or a dish already on screen.
    expect(["PHO/chicken", "PHO/beef"]).not.toContain(replacement!.dish.dishId);
    expect(shown).not.toContain(replacement!.dish.dishId);
    const allowed = dishes.map((d) => d.dishId).filter((id) => !id.startsWith("PHO/") && !shown.includes(id));
    expect(allowed).toContain(replacement!.dish.dishId);
    expect(replacement).toMatchObject({ slot: 2, segment: "cook" });
  });

  it("[safety] the replacement is never a dish already shown elsewhere on the board (a swapped-in one included)", async () => {
    // Slot 3 shows the swapped-in SPARE-A; Not for me on slot 2 must not answer SPARE-A (it is on screen already).
    const dishes = [...boardDishes(), dish("SPARE-A"), dish("SPARE-B")];
    const { deps } = setup(dishes, BOARD);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2), shown: shownOf(boardWith(3, "SPARE-A/ref")) });
    const replacement = r.body.replacement as TodayPickView | null;
    expect(replacement?.dish.dishId).toBe("SPARE-B/ref");
  });
});

describe("round 2: the undo route answers 400 or 404 for an id that is not a UUID (review-correctness 7)", () => {
  it("an id the uuid columns cannot hold is refused as a bad request or not found, never 503", async () => {
    const { deps } = setup(boardDishes(), BOARD);
    // As Postgres does: a non-UUID compared with a uuid column raises 22P02.
    const uuidError = () => Object.assign(new Error('invalid input syntax for type uuid: "not-a-uuid"'), { code: "22P02" });
    const strict = {
      ...deps,
      signals: { ...deps.signals, undo: async () => Promise.reject(uuidError()) },
      lists: { ...deps.lists, end: async () => Promise.reject(uuidError()) },
    } as CardSignalDeps;
    expect([400, 404]).toContain(await undo(strict, "not-a-uuid"));
  });
});

/**
 * Blocking fixes #339 and #341 (coordinator chat ruling 2026-12-27: data loss and a user-visible bug in the batch's own
 * feature). Synthetic data only.
 */
describe("#339 [data loss] Not for me is all-or-nothing: on any failure nothing changes (AC-04-11, AC-11-58, PRD rule 4)", () => {
  /**
   * A list store whose one Not for me write (#352: `notForMe`, the RPC `not_for_me_list`) fails; the database rolls the
   * whole call back, so nothing of it is written.
   */
  function failingNotForMe(deps: CardSignalDeps): CardSignalDeps {
    return {
      ...deps,
      lists: {
        ...deps.lists,
        notForMe: async () => {
          throw new Error("not_for_me_list failed: connection reset");
        },
      },
    } as unknown as CardSignalDeps;
  }

  it.each(["liked", "want_to_eat"] as const)(
    "the dish's %s row stays live when the Not for me write fails; no standing answer; the error reaches the client",
    async (list) => {
      const { deps, signals, lists, sessions, eligibleIds } = setup([...boardDishes(), dish("SPARE")], BOARD, {
        lists: [{ list, dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
      });
      const oldRow = lists.rows[0]!;
      const r = await send(failingNotForMe(deps), { signal: "not_for_me", dishId: "C2/ref", ...at(2), shown: shownOf(BOARD) });
      // The user gets the error; the client keeps the card unchanged (today-card-menu.test.tsx "Couldn't save").
      expect(r.status).toBe(503);
      expect(r.body.replacement).toBeUndefined();
      expect(signals.rows.filter((s) => s.undoneAt === null), "no standing dont_show answer").toHaveLength(0);
      const live = lists.rows.filter((x) => x.versionId === "C2/ref" && x.removedAt === null);
      expect(live, `the ${list} row is still live`).toEqual([expect.objectContaining({ id: oldRow.id, list })]);
      expect(oldRow.removalReason, "the old row was never left ended").toBeNull();
      expect(lists.rows.filter((x) => x.list === "not_for_me"), "no Not for me row").toHaveLength(0);
      // Nothing changed on Today: the dish is still eligible and still in its slot.
      expect((await eligibleIds()).has("C2/ref")).toBe(true);
      expect(sessions.current.picks.map((p) => p.dishId)).toEqual(BOARD);
    },
  );

  it("with no earlier list row: the Not for me write fails, so no answer stands and no row is written", async () => {
    const { deps, signals, lists } = setup([...boardDishes(), dish("SPARE")], BOARD);
    const r = await send(failingNotForMe(deps), { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(503);
    expect(signals.rows.filter((s) => s.undoneAt === null)).toHaveLength(0);
    expect(lists.rows.filter((x) => x.removedAt === null)).toHaveLength(0);
  });
});

describe("#341 Not for me on a card from an outdated session is still replaced (AC-02-27, AC-02-43, AC-02-30, AC-07-17)", () => {
  /** The screen's session; the user's latest session (another tab or device refreshed the picks) is SESSION. */
  const STALE = "33333333-3333-4333-8333-333333333333";
  /** The refreshed picks the latest session holds; the stale screen still shows BOARD. */
  const REFRESHED = ["N1/ref", "N2/ref", "N3/ref", "N4/ref", "N5/ref", "N6/ref"];
  const refreshedDishes = () => ["N1", "N2", "N3", "N4", "N5", "N6"].map((id) => dish(id));

  it("the tapped card is replaced by an eligible dish in its slot and segment: never the excluded dish or one on screen", async () => {
    const dishes = [...boardDishes(), ...refreshedDishes(), dish("SPARE-A"), dish("SPARE-B")];
    const { deps, signals, lists, eligibleIds } = setup(dishes, REFRESHED);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2), sessionId: STALE, shown: shownOf(BOARD) });
    expect(r.status).toBe(200);
    expect(signals.rows[0]).toMatchObject({ dishId: "C2/ref", chip: "dont_show" });
    expect(lists.rows.filter((x) => x.removedAt === null)).toEqual([expect.objectContaining({ list: "not_for_me", dishId: "C2/ref" })]);
    const replacement = r.body.replacement as TodayPickView | null;
    expect(replacement, "eligible dishes are left, so the card is replaced").not.toBeNull();
    expect(replacement).toMatchObject({ slot: 2, segment: "cook" });
    expect(replacement!.dish.dishId, "never the excluded dish").not.toBe("C2/ref");
    expect(BOARD, "never a dish already on screen").not.toContain(replacement!.dish.dishId);
    expect((await eligibleIds()).has(replacement!.dish.dishId), "built from the shared eligibility function").toBe(true);
  });

  it("[safety] a dish that breaks a rule or has unknown composition for it never replaces the stale card", async () => {
    const breaks = dish("BREAKS", { dietary: { dairy_free: "not_compatible" } });
    const unknown = dish("UNKNOWN", { dietary: { dairy_free: "unknown" } });
    const dishes = [...boardDishes(), breaks, unknown, dish("SPARE")];
    // The latest session holds the board too, so the only dishes off screen are BREAKS, UNKNOWN and SPARE.
    const { deps } = setup(dishes, BOARD, { base: makeRules(["dairy_free"]) });
    const r = await send(deps, { signal: "not_for_me", dishId: "C1/ref", ...at(1), sessionId: STALE, shown: shownOf(BOARD) });
    expect(r.status).toBe(200);
    expect((r.body.replacement as TodayPickView | null)?.dish.dishId).toBe("SPARE/ref");
    const sent = JSON.stringify(r.body);
    expect(sent).not.toContain("BREAKS/ref");
    expect(sent).not.toContain("UNKNOWN/ref");
  });

  it("keeps the Taste of home guarantee (PRD rule 6): the stale screen's only home pick is replaced by a home dish", async () => {
    const home = (id: string) => dish(id, { countryCode: "JP", region: "East Asia" });
    const dishes = [home("H1"), ...boardDishes().slice(1), ...refreshedDishes(), dish("SPARE-A"), home("H2")];
    const shown = ["H1/ref", ...BOARD.slice(1)];
    const { deps } = setup(dishes, REFRESHED, { ctx: { homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }] } });
    const r = await send(deps, { signal: "not_for_me", dishId: "H1/ref", ...at(1), sessionId: STALE, shown: shownOf(shown) });
    const replacement = r.body.replacement as TodayPickView | null;
    expect(replacement?.dish.dishId).toBe("H2/ref");
    expect(replacement?.isHomePick).toBe(true);
  });

  it("no eligible dish left: replacement is null as for a fresh session (AC-02-43, then AC-02-30); the answer and row are stored", async () => {
    const { deps, signals, lists } = setup(boardDishes(), BOARD);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2), sessionId: STALE, shown: shownOf(BOARD) });
    expect(r.status).toBe(200);
    expect(r.body.replacement).toBeNull();
    expect(signals.rows).toHaveLength(1);
    expect(lists.rows.filter((row) => row.list === "not_for_me" && row.removedAt === null)).toHaveLength(1);
  });
});

/**
 * Issue #340 (data loss; PRD rule 4, AC-11-58, AC-02-27): the Not for me row records the id of the row it moved off
 * (`movedFrom`, column `user_dish_lists.moved_from`), so its Undo restores exactly that row; the store side is tested
 * on the local stack in tests/db/not-for-me-list.test.ts. The #346 lost-reply tests of the old multi-step path were
 * replaced by the #352 block (one RPC-backed store call). Synthetic data only.
 */
describe("#340 [data loss] Not for me knows the row it moved off by id (PRD rule 4, AC-11-58, AC-02-27)", () => {
  it.each(["liked", "want_to_eat"] as const)(
    "#340: the Not for me row written after ending the %s row carries movedFrom = that row's id",
    async (list) => {
      const { deps, lists } = setup([...boardDishes(), dish("SPARE")], BOARD, {
        lists: [{ list, dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
      });
      const oldRow = lists.rows[0]!;
      const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
      expect(r.status).toBe(200);
      expect(oldRow.removalReason).toBe("move");
      const notForMe = lists.rows.filter((x) => x.list === "not_for_me" && x.removedAt === null);
      expect(notForMe).toHaveLength(1);
      expect(notForMe[0]!.movedFrom, "the add passed movedFrom = the ended row's id").toBe(oldRow.id);
    },
  );

  it("#340: with no earlier list row, the Not for me row carries no movedFrom", async () => {
    const { deps, lists } = setup([...boardDishes(), dish("SPARE")], BOARD);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(200);
    const notForMe = lists.rows.filter((x) => x.list === "not_for_me" && x.removedAt === null);
    expect(notForMe).toHaveLength(1);
    expect(notForMe[0]!.movedFrom ?? null).toBeNull();
  });
});

/**
 * Issue #352 (data loss; PRD rule 4, AC-02-27, AC-04-11, AC-11-58): Not for me's list writes are one database
 * transaction (coordinator design: the RPC `not_for_me_list` behind `CardListStore.notForMe(userId, { dishId,
 * versionId })`, answering `{ notForMeId, movedFromId }`, both null when the version was already on Not for me), and
 * so is their rollback and the Undo (`undo_not_for_me_list` behind `CardListStore.undoNotForMe(userId, notForMeId)`,
 * answering true when it ended the row). notForMe makes no separate `end` / `add` list writes and rolls back with no
 * `endWrittenFor` / `restore`: one undo call with the id the write answered, or none when this request wrote nothing
 * (so a double tap's second request never undoes the first request's row). The store side is pinned on the local
 * stack in tests/db/not-for-me-list.test.ts. Method names are the test writer's; a rename goes through a test change
 * request. Synthetic data only.
 */
describe("#352 [data loss] Not for me's list writes and their rollback are one store call each (PRD rule 4, AC-11-58)", () => {
  type Lists = ReturnType<typeof memoryLists>;
  const OLD_CALLS = ["end", "add", "endWrittenFor", "restore"] as const;

  /** deps whose list store records every call (the fake's behaviour is unchanged), optionally with overrides. */
  function spied(deps: CardSignalDeps, over: Partial<Record<keyof Lists, (...args: never[]) => unknown>> = {}) {
    const base = deps.lists as unknown as Lists;
    const calls: { name: string; args: unknown[] }[] = [];
    const wrapped: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(base)) {
      if (typeof value !== "function") continue;
      const impl = (over[name as keyof Lists] ?? value) as (...args: unknown[]) => unknown;
      wrapped[name] = (...args: unknown[]) => {
        calls.push({ name, args });
        return impl(...args);
      };
    }
    const named = (name: string) => calls.filter((c) => c.name === name);
    return { deps: { ...deps, lists: { ...base, ...wrapped } } as unknown as CardSignalDeps, calls, named };
  }
  /** A signal store whose answer write fails (the write after the list writes). */
  const failingRecord = (deps: CardSignalDeps): CardSignalDeps =>
    ({
      ...deps,
      signals: {
        ...deps.signals,
        record: async () => {
          throw new Error("recording the card answer failed: connection reset");
        },
      },
    }) as CardSignalDeps;

  it.each([["liked"], ["want_to_eat"], ["none"]] as const)(
    "with a live row of %s: one notForMe store call writes the list rows; no separate end or add",
    async (list) => {
      const { deps, lists } = setup([...boardDishes(), dish("SPARE")], BOARD, {
        lists: list === "none" ? [] : [{ list, dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
      });
      const old = lists.rows[0];
      const spy = spied(deps);
      const r = await send(spy.deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
      expect(r.status).toBe(200);
      expect(spy.named("notForMe").map((c) => c.args), "one RPC-backed call").toEqual([
        [USER, expect.objectContaining({ dishId: "C2/ref", versionId: "C2/ref" })],
      ]);
      for (const name of OLD_CALLS) expect(spy.named(name), `no ${name} call`).toEqual([]);
      const live = lists.rows.filter((x) => x.versionId === "C2/ref" && x.removedAt === null);
      expect(live).toEqual([expect.objectContaining({ list: "not_for_me", source: "card", movedFrom: old?.id ?? null })]);
    },
  );

  it.each(["liked", "want_to_eat"] as const)(
    "the answer write fails: the %s row is live again through at most one undoNotForMe call with the written id; no end, add, endWrittenFor or restore; 503",
    async (list) => {
      const { deps, signals, lists } = setup([...boardDishes(), dish("SPARE")], BOARD, {
        lists: [{ list, dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
      });
      const old = lists.rows[0]!;
      const spy = spied(failingRecord(deps));
      const r = await send(spy.deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
      expect(r.status).toBe(503);
      expect(signals.rows.filter((s) => s.undoneAt === null), "no standing answer").toHaveLength(0);
      expect(lists.rows.filter((x) => x.versionId === "C2/ref" && x.removedAt === null), `the same ${list} row is live`).toEqual([
        expect.objectContaining({ id: old.id, list }),
      ]);
      expect(old.removalReason).toBeNull();
      for (const name of OLD_CALLS) expect(spy.named(name), `no ${name} call`).toEqual([]);
      // Whether the list write ran before the answer or not: every Not for me row it wrote is undone in one call.
      const written = lists.rows.filter((x) => x.list === "not_for_me").map((x) => x.id);
      expect(spy.named("undoNotForMe").map((c) => c.args)).toEqual(written.map((id) => [USER, id]));
      for (const id of written) expect(lists.rows.find((x) => x.id === id)).toMatchObject({ removalReason: "undo" });
    },
  );

  it("the answer write fails after notForMe wrote: exactly one undoNotForMe call with that id", async () => {
    const { deps, lists } = setup([...boardDishes(), dish("SPARE")], BOARD, {
      lists: [{ list: "liked", dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
    });
    const old = lists.rows[0]!;
    // The answer write fails only once the list rows are written (the order the coordinator's design names).
    let wrote = false;
    const base = deps.lists as unknown as Lists;
    const spy = spied(
      {
        ...deps,
        signals: {
          ...deps.signals,
          record: async (...args: Parameters<CardSignalDeps["signals"]["record"]>) => {
            if (wrote) throw new Error("recording the card answer failed: connection reset");
            return deps.signals.record(...args);
          },
        },
      } as CardSignalDeps,
      {
        notForMe: (async (userId: string, row: { dishId: string; versionId: string }) => {
          const answer = await base.notForMe(userId, row);
          wrote = true;
          return answer;
        }) as never,
      },
    );
    const r = await send(spy.deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(spy.named("notForMe"), "the list rows were written through the RPC-backed call").toHaveLength(1);
    for (const name of OLD_CALLS) expect(spy.named(name), `no ${name} call`).toEqual([]);
    if (r.status === 200) {
      // The answer was written before the list rows: no later write failed, so nothing is rolled back.
      expect(spy.named("undoNotForMe")).toEqual([]);
      return;
    }
    expect(r.status).toBe(503);
    const nfm = lists.rows.find((x) => x.list === "not_for_me")!;
    expect(spy.named("undoNotForMe").map((c) => c.args)).toEqual([[USER, nfm.id]]);
    expect(lists.rows.filter((x) => x.removedAt === null)).toEqual([expect.objectContaining({ id: old.id, list: "liked" })]);
    for (const name of OLD_CALLS) expect(spy.named(name), `no ${name} call`).toEqual([]);
  });

  it("[issue item 1] a second request on a version already on Not for me writes nothing, and its failed answer never undoes the first request's row", async () => {
    const { deps, lists } = setup([...boardDishes(), dish("SPARE")], BOARD, {
      lists: [{ list: "liked", dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
    });
    // Request A: Not for me succeeds (Liked moved, Not for me row live).
    const a = spied(deps);
    expect((await send(a.deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) })).status).toBe(200);
    expect(a.named("notForMe"), "request A used the RPC-backed call").toHaveLength(1);
    const aRow = lists.rows.find((x) => x.list === "not_for_me" && x.removedAt === null)!;
    // Request B (the double tap): its answer write fails.
    const b = spied(failingRecord(deps));
    expect((await send(b.deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) })).status).toBe(503);
    expect(b.named("undoNotForMe"), "B wrote nothing, so it undoes nothing").toEqual([]);
    for (const name of OLD_CALLS) expect(b.named(name), `no ${name} call`).toEqual([]);
    expect(lists.rows.filter((x) => x.versionId === "C2/ref" && x.removedAt === null), "A's Not for me row stays live").toEqual([
      expect.objectContaining({ id: aRow.id, list: "not_for_me" }),
    ]);
  });

  it("the notForMe call itself fails (rolled back in the database): no undo call, no standing answer, the Liked row live, 503", async () => {
    const { deps, signals, lists } = setup([...boardDishes(), dish("SPARE")], BOARD, {
      lists: [{ list: "liked", dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
    });
    const old = lists.rows[0]!;
    const spy = spied(deps, {
      notForMe: (async () => {
        throw new Error("not_for_me_list failed: connection refused");
      }) as never,
    });
    const r = await send(spy.deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(503);
    expect(spy.named("notForMe"), "the RPC-backed call was the list write").toHaveLength(1);
    expect(spy.named("undoNotForMe")).toEqual([]);
    for (const name of OLD_CALLS) expect(spy.named(name), `no ${name} call`).toEqual([]);
    expect(signals.rows.filter((s) => s.undoneAt === null)).toHaveLength(0);
    expect(lists.rows.filter((x) => x.removedAt === null)).toEqual([expect.objectContaining({ id: old.id, list: "liked" })]);
  });

  it("the rollback's undoNotForMe fails: the original error still reaches the client (503) and no answer stands", async () => {
    const { deps, signals } = setup([...boardDishes(), dish("SPARE")], BOARD, {
      lists: [{ list: "liked", dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
    });
    const spy = spied(failingRecord(deps), {
      undoNotForMe: (async () => {
        throw new Error("undo_not_for_me_list failed: connection reset");
      }) as never,
    });
    const r = await send(spy.deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(r.status).toBe(503);
    expect(signals.rows.filter((s) => s.undoneAt === null)).toHaveLength(0);
    for (const name of OLD_CALLS) expect(spy.named(name), `no ${name} call`).toEqual([]);
  });

  it.each(["liked", "want_to_eat"] as const)(
    "Undo of the Not for me uses the same undoNotForMe call: the Not for me row ends as undo and the %s row is live again",
    async (list) => {
      const { deps, lists, signals } = setup([...boardDishes(), dish("SPARE")], BOARD, {
        lists: [{ list, dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
      });
      const old = lists.rows[0]!;
      const sent = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
      expect(sent.status).toBe(200);
      const nfm = lists.rows.find((x) => x.list === "not_for_me" && x.removedAt === null)!;
      const spy = spied(deps);
      expect(await undo(spy.deps, sent.body.signalId)).toBe(200);
      expect(signals.rows[0]!.undoneAt).not.toBeNull();
      expect(spy.named("undoNotForMe").map((c) => c.args), "one RPC-backed undo").toEqual([[USER, nfm.id]]);
      for (const name of OLD_CALLS) expect(spy.named(name), `no ${name} call`).toEqual([]);
      expect(nfm.removalReason).toBe("undo");
      expect(lists.rows.filter((x) => x.removedAt === null)).toEqual([expect.objectContaining({ id: old.id, list })]);
    },
  );
});

// ------------------------------------------------------------------------------------------------ #358
//
// AC-02-44 [safety] (coordinator default pending): two Undo requests for the same signal or save (a retry, a double
// tap, a retry whose first request landed but whose answer was lost) both reach the server: it is undone once, nothing
// else is undone, and the second is answered as already undone (HTTP 200), not as an error. For Not for me the old
// dish comes back only as getEligibleDishes returns it at the time of that answer, never from a remembered copy.
//
// Interface proposed here (a rename goes through a test change request):
//   - CardSignalUndoResult gains `alreadyUndone?: true`, set on the answer to a repeated Undo (absent on the first).
//   - CardSignalStore gains `undone(userId, id): Promise<StoredCardSignal | null>` (the user's signal with that id that
//     is already undone); CardListStore gains `undone(userId, rowId): Promise<boolean>` (a row of the user's ended as
//     `undo`). An id of another user's, or one never stored, still answers 404.

async function undoBody(deps: CardSignalDeps, body: Record<string, unknown>) {
  const response = await undoCardSignalResponse(post("http://test/api/signals/undo", body), deps);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("#358 [safety] a repeated Undo lands once and is answered as already undone (AC-02-44, PRD rule 4)", () => {
  it.each(["too_spicy", "too_sweet"])("%s: the second Undo answers 200 with alreadyUndone, the signal is undone once", async (chip) => {
    const { deps, signals, events } = setup(boardDishes(), BOARD);
    const r = await send(deps, { signal: chip, dishId: "C3/ref", ...at(3) });
    const first = await undoBody(deps, { signalId: r.body.signalId });
    expect(first.status).toBe(200);
    expect(first.body.alreadyUndone).toBeUndefined();
    const undoneAt = signals.rows[0]!.undoneAt;
    const second = await undoBody(deps, { signalId: r.body.signalId });
    expect(second.status, "a repeated Undo is not an error").toBe(200);
    expect(second.body).toMatchObject({ signalId: r.body.signalId, alreadyUndone: true });
    expect(signals.rows[0]!.undoneAt, "undone once: undone_at is not rewritten").toBe(undoneAt);
    expect(events.rows.filter((e) => e.event_name === "card_signal_undone"), "one undo event").toHaveLength(1);
  });

  it("two Undo requests at the same time: both answer 200, exactly one of them is the first undo", async () => {
    const { deps, signals, events } = setup(boardDishes(), BOARD);
    const r = await send(deps, { signal: "too_spicy", dishId: "C3/ref", ...at(3) });
    const [a, b] = await Promise.all([
      undoBody(deps, { signalId: r.body.signalId }),
      undoBody(deps, { signalId: r.body.signalId }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.alreadyUndone, b.body.alreadyUndone].filter((x) => x === true)).toHaveLength(1);
    expect(signals.rows.filter((s) => s.undoneAt !== null)).toHaveLength(1);
    expect(events.rows.filter((e) => e.event_name === "card_signal_undone")).toHaveLength(1);
  });

  it("nothing else is undone: a repeated Undo of the newer signal never undoes an older one", async () => {
    const { deps, signals } = setup(boardDishes(), BOARD);
    const older = await send(deps, { signal: "too_sweet", dishId: "C1/ref", ...at(1) });
    const newer = await send(deps, { signal: "too_spicy", dishId: "C3/ref", ...at(3) });
    await undoBody(deps, { signalId: newer.body.signalId });
    const second = await undoBody(deps, { signalId: newer.body.signalId });
    expect(second.status).toBe(200);
    expect(signals.rows.find((s) => s.id === older.body.signalId)!.undoneAt, "the older signal stays").toBeNull();
  });

  it("Save: the second Undo answers 200 with alreadyUndone; the Want to eat row is ended once and no other row changes", async () => {
    const { deps, lists, events } = setup(boardDishes(), BOARD, {
      lists: [{ list: "liked", dishId: "E1/ref", versionId: "E1/ref", source: "swipe" }],
    });
    const r = await send(deps, { signal: "save", dishId: "C2/ref", ...at(2) });
    expect((await undoBody(deps, { signalId: r.body.signalId })).status).toBe(200);
    const ended = lists.rows.find((x) => x.id === r.body.signalId)!;
    const removedAt = ended.removedAt;
    const second = await undoBody(deps, { signalId: r.body.signalId });
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ signalId: r.body.signalId, alreadyUndone: true });
    expect(ended.removedAt).toBe(removedAt);
    expect(ended.removalReason).toBe("undo");
    expect(lists.rows.find((x) => x.dishId === "E1/ref")).toMatchObject({ removedAt: null });
    expect(events.rows.filter((e) => e.event_name === "card_signal_undone")).toHaveLength(1);
  });

  it("an id never stored for this user still answers 404", async () => {
    const { deps } = setup(boardDishes(), BOARD);
    expect((await undoBody(deps, { signalId: fakeUuid("5160a100", 99) })).status).toBe(404);
  });

  it("Not for me: the second Undo answers 200 with alreadyUndone and the old dish re-checked now; list rows are reversed once", async () => {
    const { deps, lists, signals } = setup([...boardDishes(), dish("SPARE")], BOARD, {
      lists: [{ list: "liked", dishId: "C2/ref", versionId: "C2/ref", source: "swipe" }],
    });
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    const first = await undoBody(deps, { signalId: r.body.signalId, slot: 2, sessionId: SESSION });
    expect(first.status).toBe(200);
    expect(first.body.restored).toMatchObject({ slot: 2, dish: { dishId: "C2/ref" } });
    const snapshot = JSON.stringify(lists.rows);
    const second = await undoBody(deps, { signalId: r.body.signalId, slot: 2, sessionId: SESSION });
    expect(second.status).toBe(200);
    expect(second.body.alreadyUndone).toBe(true);
    expect(second.body.restored, "the old dish, as the eligibility function returns it now").toMatchObject({
      slot: 2,
      dish: { dishId: "C2/ref" },
    });
    expect(JSON.stringify(lists.rows), "no list row changes on the repeated Undo").toBe(snapshot);
    expect(lists.rows.filter((x) => x.dishId === "C2/ref" && x.removedAt === null)).toEqual([
      expect.objectContaining({ list: "liked" }),
    ]);
    expect(signals.rows.filter((s) => s.undoneAt !== null)).toHaveLength(1);
  });

  it.each([
    ["breaks a rule added between the two Undo requests", "not_compatible"],
    ["has unknown composition for a rule added between the two Undo requests", "unknown"],
  ] as const)("[safety] Not for me: the repeated Undo never answers the old dish when it now %s (no remembered copy)", async (_name, status) => {
    const dishes = [
      ...boardDishes().map((d) => (d.dishId === "C2/ref" ? dish("C2", { dietary: { dairy_free: status } }) : d)),
      dish("SPARE"),
    ];
    const options: { base?: UserRules } = { base: makeRules() };
    const { deps } = setup(dishes, BOARD, options);
    const r = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    const first = await undoBody(deps, { signalId: r.body.signalId, slot: 2, sessionId: SESSION });
    expect(first.body.restored).toMatchObject({ dish: { dishId: "C2/ref" } });
    // The first answer was lost; the user adds No dairy, then the retry reaches the server.
    options.base = makeRules(["dairy_free"]);
    const second = await undoBody(deps, { signalId: r.body.signalId, slot: 2, sessionId: SESSION });
    expect(second.status).toBe(200);
    expect(second.body.alreadyUndone).toBe(true);
    expect(second.body).toHaveProperty("restored", null);
    expect(JSON.stringify(second.body)).not.toContain("C2/ref");
  });
});

// ------------------------------------------------------------------------------------------------ #358 round 2
//
// AC-02-44 [safety], review-correctness High: a Not for me Undo whose first request set undone_at but whose list step
// (`undoNotForMe`, the RPC `undo_not_for_me_list`) failed answered 503. The retry (the toast's Try again, answered as
// already undone) must finish that list step: when the version's live row is still the card's Not for me row and no
// newer live Not for me signal stands for the dish, it calls `undoNotForMe` once, so the Not for me row ends as `undo`
// and the row it moved off is live again. No second `card_signal_undone` event. When a newer live Not for me stands
// (the user sent Not for me again meanwhile), the retry leaves that row alone.
// Interface proposed here: `CardSignalStore.liveChip(userId, versionId, chip): Promise<boolean>` (see memorySignals);
// a rename goes through a test change request.

describe("#358 round 2 [safety] a half-landed Not for me Undo is finished by the retry (AC-02-44, PRD rule 4)", () => {
  /** deps whose `undoNotForMe` throws for the first `failures` calls (the RPC timing out), then behaves as stored. */
  function flakyUndoNotForMe(deps: CardSignalDeps, failures = 1) {
    const base = deps.lists as unknown as ReturnType<typeof memoryLists>;
    const calls: string[] = [];
    const lists = {
      ...base,
      async undoNotForMe(userId: string, id: string) {
        calls.push(id);
        if (calls.length <= failures) throw new Error("undo_not_for_me_list timed out");
        return base.undoNotForMe(userId, id);
      },
    };
    return { deps: { ...deps, lists } as unknown as CardSignalDeps, calls };
  }

  it.each(["liked", "want_to_eat"] as const)(
    "the first Undo's list step fails (503); the retry answers alreadyUndone and ends the Not for me row as undo, the %s row is live again, one event",
    async (list) => {
      const { deps, lists, signals, events } = setup([...boardDishes(), dish("SPARE")], BOARD, {
        lists: [{ list, dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
      });
      const old = lists.rows[0]!;
      const sent = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
      expect(sent.status).toBe(200);
      const nfm = lists.rows.find((x) => x.list === "not_for_me" && x.removedAt === null)!;
      const flaky = flakyUndoNotForMe(deps);

      const first = await undoBody(flaky.deps, { signalId: sent.body.signalId, slot: 2, sessionId: SESSION });
      expect(first.status, "the list step failed").toBe(503);
      expect(signals.rows[0]!.undoneAt, "undone_at was set before the list step").not.toBeNull();
      expect(nfm.removedAt, "the Not for me row is still live after the failed step").toBeNull();

      const retry = await undoBody(flaky.deps, { signalId: sent.body.signalId, slot: 2, sessionId: SESSION });
      expect(retry.status).toBe(200);
      expect(retry.body.alreadyUndone).toBe(true);
      expect(flaky.calls, "the retry finishes the list step with the Not for me row's id").toEqual([nfm.id, nfm.id]);
      expect(nfm).toMatchObject({ removalReason: "undo" });
      expect(nfm.removedAt).not.toBeNull();
      expect(old).toMatchObject({ removedAt: null, removalReason: null });
      expect(lists.rows.filter((x) => x.versionId === "C2/ref" && x.removedAt === null)).toEqual([
        expect.objectContaining({ id: old.id, list }),
      ]);
      expect(retry.body.restored, "the old dish, re-checked now").toMatchObject({ slot: 2, dish: { dishId: "C2/ref" } });
      expect(events.rows.filter((e) => e.event_name === "card_signal_undone"), "no second undo event").toHaveLength(1);
    },
  );

  it("no row it moved off: the retry still ends the card's Not for me row as undo", async () => {
    const { deps, lists } = setup([...boardDishes(), dish("SPARE")], BOARD);
    const sent = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    const nfm = lists.rows.find((x) => x.list === "not_for_me" && x.removedAt === null)!;
    const flaky = flakyUndoNotForMe(deps);
    expect((await undoBody(flaky.deps, { signalId: sent.body.signalId, slot: 2, sessionId: SESSION })).status).toBe(503);
    const retry = await undoBody(flaky.deps, { signalId: sent.body.signalId, slot: 2, sessionId: SESSION });
    expect(retry.status).toBe(200);
    expect(retry.body.alreadyUndone).toBe(true);
    expect(nfm).toMatchObject({ removalReason: "undo" });
    expect(lists.rows.filter((x) => x.versionId === "C2/ref" && x.removedAt === null)).toEqual([]);
  });

  it("a newer live Not for me for the dish stands (sent again after the failed Undo): the retry leaves the Not for me row live", async () => {
    const { deps, lists, signals, events } = setup([...boardDishes(), dish("SPARE")], BOARD, {
      lists: [{ list: "liked", dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
    });
    const sent = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    const nfm = lists.rows.find((x) => x.list === "not_for_me" && x.removedAt === null)!;
    const flaky = flakyUndoNotForMe(deps);
    expect((await undoBody(flaky.deps, { signalId: sent.body.signalId, slot: 2, sessionId: SESSION })).status).toBe(503);
    // The user sends Not for me on the dish again (another card or device): a new live signal, the row already stands.
    const again = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    expect(again.status).toBe(200);
    expect(signals.rows.filter((r) => r.undoneAt === null && r.chip === signals.rows[0]!.chip)).toHaveLength(1);

    const retry = await undoBody(flaky.deps, { signalId: sent.body.signalId, slot: 2, sessionId: SESSION });
    expect(retry.status).toBe(200);
    expect(retry.body.alreadyUndone).toBe(true);
    expect(flaky.calls, "no second list undo while a newer Not for me stands").toEqual([nfm.id]);
    expect(nfm.removedAt, "the dish stays on Not for me").toBeNull();
    expect(events.rows.filter((e) => e.event_name === "card_signal_undone")).toHaveLength(1);
  });

  it("[safety] the retry's restored dish still comes only from the eligibility function now: a rule added between the two requests gives restored null", async () => {
    const dishes = [
      ...boardDishes().map((d) => (d.dishId === "C2/ref" ? dish("C2", { dietary: { dairy_free: "not_compatible" } }) : d)),
      dish("SPARE"),
    ];
    const options: { base?: UserRules; lists?: Omit<ListRow, "id" | "removedAt" | "removalReason">[] } = {
      base: makeRules(),
      lists: [{ list: "liked", dishId: "C2/ref", versionId: "C2/ref", source: "card" }],
    };
    const { deps, lists } = setup(dishes, BOARD, options);
    const sent = await send(deps, { signal: "not_for_me", dishId: "C2/ref", ...at(2) });
    const flaky = flakyUndoNotForMe(deps);
    expect((await undoBody(flaky.deps, { signalId: sent.body.signalId, slot: 2, sessionId: SESSION })).status).toBe(503);
    options.base = makeRules(["dairy_free"]);
    const retry = await undoBody(flaky.deps, { signalId: sent.body.signalId, slot: 2, sessionId: SESSION });
    expect(retry.status).toBe(200);
    expect(retry.body).toHaveProperty("restored", null);
    expect(JSON.stringify(retry.body)).not.toContain("C2/ref");
    // The list step is still finished (the Liked row is back), even though the card does not come back.
    expect(lists.rows.filter((x) => x.versionId === "C2/ref" && x.removedAt === null)).toEqual([
      expect.objectContaining({ list: "liked" }),
    ]);
  });
});
