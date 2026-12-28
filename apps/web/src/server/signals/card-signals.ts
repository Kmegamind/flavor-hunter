import "server-only";

import type { Segment } from "../../engine/today/rank-today";
import { recheckTodayPicks } from "../eligibility/recheck";
import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "../eligibility/service";
import { logEvent, type EventStore } from "../events/log-event";
import { eligiblePickView } from "../today/pick-view";
import type { TodayPickView, TodayUserContext } from "../today/picks";
import type { StoredPick, TodaySession, TodaySessionStore } from "../today/sessions";

/**
 * The Today card menu's signals on the shared answer scale (issue 251; docs/features/02-today.md AC-02-26, AC-02-27,
 * AC-02-36, AC-02-42, AC-02-43; 04-feedback.md AC-04-10, AC-04-11; 07 AC-07-18; 11 AC-11-58; 12 AC-12-05, AC-12-08):
 *
 *   POST /api/signals       `{ signal, dishId, segment, slot?, sessionId?, shown? }`  store one card answer or save;
 *                           `shown` = `{ slot, dishId }[]`, every card as the screen shows it (swaps, version switches)
 *   POST /api/signals/undo  `{ signalId, slot?, sessionId? }`                 the toast's or caption's Undo
 *
 * What each menu item stores (source `card`, on the card's shown version):
 *   not_for_me   Wouldn't order + chip dont_show (`user_signals`) and a live Not for me row (`user_dish_lists`); a live
 *                Liked or Want to eat row of the version is ended as a `move` first (one live row per version)
 *   too_spicy    Wouldn't order + chip too_spicy        too_sweet  Wouldn't order + chip too_sweet
 *   has_avoided  Wouldn't order + chip has_avoided, sent after the picker route stored the skip term(s) (AC-07-26)
 *   save         a live Want to eat row (AC-02-42), no answer; nothing when the version already has a live
 *                Want to eat or Liked row (`already`)
 * "Not the version I know" is not a signal: the picker route stores the version choice (AC-02-36).
 *
 * Nothing is ranked or filtered here. Not for me and has_avoided make dishes ineligible; reading the Today session back
 * through the session store runs the #75 re-check (src/server/eligibility/recheck.ts), which drops every stored pick
 * that getEligibleDishes no longer returns and refills its slot from the same segment, keeping the Taste of home
 * guarantee. A pick leaves the server only when it is in getEligibleDishes(userId, "today").
 *
 * Undo takes a `user_signals` id (the answer; a Not for me row is then ended with `removal_reason` `undo`) or a
 * `user_dish_lists` id (a save, ended with `undo`). The skip term of has_avoided stays (AC-12-08). Undo of a Not for me
 * answers `restored` (issue 227, AC-02-36): the old dish as the slot's pick, built only from
 * getEligibleDishes(userId, "today") read after the undo, or null when it no longer passes the user's rules (a rule
 * added since, or unknown composition for it) [safety]. The card shows `restored`, never a remembered copy. Events
 * `card_signal` / `card_signal_undone` go through logEvent; a lost event never fails the signal.
 */

export const CARD_SIGNALS = ["not_for_me", "too_spicy", "too_sweet", "has_avoided", "save"] as const;
export type CardSignal = (typeof CARD_SIGNALS)[number];

/** The shared reason chip each answer carries (12, AC-12-05). */
export type CardChip = "dont_show" | "too_spicy" | "too_sweet" | "has_avoided";

const CHIP_OF: Readonly<Record<Exclude<CardSignal, "save">, CardChip>> = {
  not_for_me: "dont_show",
  too_spicy: "too_spicy",
  too_sweet: "too_sweet",
  has_avoided: "has_avoided",
};

/** The menu item a stored chip came from (for card_signal_undone). */
function signalOfChip(chip: string | null | undefined): CardSignal | null {
  for (const [signal, c] of Object.entries(CHIP_OF)) if (c === chip) return signal as CardSignal;
  return null;
}

export interface CardSignalRequest {
  readonly signal: CardSignal;
  readonly dishId: string;
  readonly segment: Segment;
  /** The card's Today slot (1-6) and session: needed for replacements. */
  readonly slot: number | null;
  readonly sessionId: string | null;
  /**
   * Every card as the Today screen shows it now, after swaps and version switches (AC-02-27, AC-07-18); null when the
   * client sent none. It only widens what is re-checked and what is never offered; it never makes a dish eligible.
   * Checked for shape (at most six cards, distinct slots 1-6, dish id format, the tapped card's dish in its slot); a
   * dish id the catalog does not hold is not refused: getEligibleDishes never returns it, so its slot is refilled
   * (a dish that left the catalog mid-session) and nothing about it is ever sent back.
   */
  readonly shown: readonly ShownCard[] | null;
}

/** One card on the Today screen: its slot and the dish (version) it shows. */
export interface ShownCard {
  readonly slot: number;
  readonly dishId: string;
}

/** At most one card per Today slot. */
const MAX_SHOWN = 6;

/** One card answer as `user_signals` stores it. */
export interface CardSignalInput {
  readonly kind: "wouldnt_order";
  readonly dishId: string;
  /** The card's shown version (AC-12-02). */
  readonly versionId: string;
  readonly chip: CardChip;
  readonly source: "card";
}

/** A stored card answer, as the store answers an undo. */
export interface StoredCardSignal {
  readonly id: string;
  readonly dishId: string;
  readonly versionId?: string | null;
  readonly chip?: string | null;
}

/** Where card answers are stored: user_signals in the app (./card-signals-deps.ts), memory in tests. */
export interface CardSignalStore {
  record(userId: string, input: CardSignalInput): Promise<{ readonly id: string }>;
  /** Sets undone_at; null when there is no standing signal of the user's with that id. */
  undo(userId: string, signalId: string): Promise<StoredCardSignal | null>;
  /**
   * The user's card signal with this id when it is already undone, else null (AC-02-44): lets a repeated Undo (a retry,
   * a double tap, a retry whose first answer was lost) be answered as already undone instead of 404.
   */
  undone(userId: string, signalId: string): Promise<StoredCardSignal | null>;
  /**
   * True when the user has a live (not undone) card signal with this chip on this version (AC-02-44): a repeated Not
   * for me Undo finishes a half-landed list step only while no newer live Not for me stands for the dish.
   */
  liveChip(userId: string, versionId: string, chip: CardChip): Promise<boolean>;
}

export type CardList = "liked" | "want_to_eat" | "not_for_me";

/** The user's My dishes list rows (`user_dish_lists`; one live row per version). */
export interface CardListStore {
  /** The live row of this version, or null. */
  live(userId: string, versionId: string): Promise<{ readonly id: string; readonly list: CardList } | null>;
  /**
   * `movedFrom` (issue 340, `user_dish_lists.moved_from`): on a Not for me row, the id of the Liked or Want to eat row it
   * ended as `move`; Undo of the Not for me row restores exactly that row.
   */
  add(
    userId: string,
    row: {
      readonly list: CardList;
      readonly dishId: string;
      readonly versionId: string;
      readonly source: "card";
      readonly movedFrom?: string | null;
    },
  ): Promise<{ readonly id: string }>;
  /**
   * Ends a live row of the user's with this reason (AC-11-58); false when there is none with that id. Undo of a Not for
   * me row also restores the row named by its `moved_from` (issue 340), when that row was ended as `move` and no other row
   * of the version is live.
   */
  end(userId: string, rowId: string, reason: "move" | "undo"): Promise<boolean>;
  /** True when the user's card row with this id was ended as `undo` (a Save already undone; AC-02-44). */
  undone(userId: string, rowId: string): Promise<boolean>;
  /**
   * Puts back a row of the user's that was ended as `move` (clears `removed_at` and `removal_reason` of that id); false
   * when there is no such ended row.
   */
  restore(userId: string, rowId: string): Promise<boolean>;
  /**
   * A Today card's Not for me list rows in one transaction (issue 352, `not_for_me_list`): a live Liked or Want to eat
   * row of the version is ended as `move` and a live card Not for me row with `moved_from` = it is written; with no
   * live row, the Not for me row alone. Both ids null when the version is already on Not for me (nothing written).
   */
  notForMe(
    userId: string,
    row: { readonly dishId: string; readonly versionId: string },
  ): Promise<{ readonly notForMeId: string | null; readonly movedFromId: string | null }>;
  /**
   * Reverses `notForMe` in one transaction (issue 352, `undo_not_for_me_list`): ends the live card Not for me row as
   * `undo` and puts back its `moved_from` row (only one ended as `move`, only with no other live row of the version);
   * false, with nothing changed, when there is no such live row.
   */
  undoNotForMe(userId: string, notForMeId: string): Promise<boolean>;
}

export interface CardSignalDeps {
  readonly eligibility: EligibilityDeps;
  readonly sessions: TodaySessionStore;
  userContext(userId: string): Promise<TodayUserContext>;
  readonly signals: CardSignalStore;
  readonly lists: CardListStore;
  readonly events: EventStore;
  warn?: (message: string) => void;
}

/** A slot the new skip term changed (has_avoided): its new pick, or null when nothing eligible is left. */
export interface SlotReplacement {
  readonly slot: number;
  readonly pick: TodayPickView | null;
}

export interface CardSignalResult {
  /** What Undo takes: the answer's `user_signals` id, or the Want to eat row's id for a save. Absent with `already`. */
  readonly signalId?: string;
  /** Not for me only: the card's replacement, or null when no eligible dish is left for the slot (AC-02-43). */
  readonly replacement?: TodayPickView | null;
  /**
   * has_avoided only: every shown slot whose pick changed with the new skip term (AC-02-36, AC-07-18), and the tapped
   * slot when its dish stays (with its new "Skip the ..." note, AC-07-12).
   */
  readonly replacements?: readonly SlotReplacement[];
  /** Save only: the version already has a live row on this list; nothing was written (AC-02-42). */
  readonly already?: "want_to_eat" | "liked";
}

/** What POST /api/signals/undo answers (issue 227). */
export interface CardSignalUndoResult {
  readonly signalId: string;
  /**
   * Not for me only: the old dish as the slot's pick, re-checked against the user's rules now, or null when it no
   * longer passes them (or the slot or session is unknown). Absent for every other signal.
   */
  readonly restored?: TodayPickView | null;
  /**
   * Set on the answer to a repeated Undo (AC-02-44): the signal or save was already undone, nothing was changed now.
   * For a Not for me, `restored` is still read fresh from getEligibleDishes, never a remembered copy [safety].
   */
  readonly alreadyUndone?: true;
}

const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const HEX = /^[0-9a-f]+$/i;
/** A UUID in its 8-4-4-4-12 text form. */
const isUuid = (value: string) =>
  value.split("-").map((part) => (HEX.test(part) ? part.length : -1)).join(",") === "8,4,4,4,12";

/** The request body, or null when it is not one. */
export function parseCardSignalRequest(body: unknown): CardSignalRequest | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { signal, dishId, segment, slot = null, sessionId = null, shown = null } = body as Record<string, unknown>;
  if (typeof signal !== "string" || !(CARD_SIGNALS as readonly string[]).includes(signal)) return null;
  if (typeof dishId !== "string" || !DISH_ID.test(dishId)) return null;
  if (segment !== "cook" && segment !== "eat") return null;
  if (slot !== null && !isSlot(slot)) return null;
  if (sessionId !== null && (typeof sessionId !== "string" || !isUuid(sessionId))) return null;
  const cards = shown === null ? null : parseShown(shown);
  if (cards === undefined) return null;
  // The tapped card is one of the shown cards: a different dish in its slot is a bad request, never ignored.
  if (cards?.some((c) => c.slot === slot && c.dishId !== dishId)) return null;
  return {
    signal: signal as CardSignal,
    dishId,
    segment,
    slot: slot as number | null,
    sessionId: sessionId as string | null,
    shown: cards,
  };
}

const isSlot = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 6;

/** The `shown` cards, or undefined when the value is not a list of at most six cards with distinct slots. */
function parseShown(value: unknown): ShownCard[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_SHOWN) return undefined;
  const out: ShownCard[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
    const { slot, dishId } = entry as Record<string, unknown>;
    if (!isSlot(slot) || typeof dishId !== "string" || !DISH_ID.test(dishId)) return undefined;
    if (out.some((c) => c.slot === slot)) return undefined;
    out.push({ slot, dishId });
  }
  return out;
}

async function safeLog(deps: CardSignalDeps, userId: string, eventName: string, props: Record<string, unknown>) {
  try {
    await logEvent(deps.events, { userId, eventName, props });
  } catch (error) {
    (deps.warn ?? ((m: string) => console.warn(m)))(
      `${eventName} not logged: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** A stored pick as the card shows it; null unless its dish is in the eligible dishes (only those may leave). */
async function pickView(
  userId: string,
  stored: Pick<StoredPick, "slot" | "segment" | "dishId" | "tag">,
  eligible: EligibleDishes,
  deps: CardSignalDeps,
): Promise<TodayPickView | null> {
  if (!eligible.dishById.has(stored.dishId)) return null;
  return eligiblePickView(stored, eligible, await deps.userContext(userId));
}

/**
 * The old dish back in its slot after Undo of Not for me (AC-02-36), read after the undo so the dish is eligible again
 * unless a rule now refuses it [safety]. The segment is the slot's; the old dish's tag is not stored, so it has none.
 */
async function restoredPick(
  userId: string,
  dishId: string,
  slot: number | null,
  sessionId: string | null,
  deps: CardSignalDeps,
): Promise<TodayPickView | null> {
  if (slot === null || sessionId === null) return null;
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  if (!eligible.dishById.has(dishId)) return null;
  const session = await deps.sessions.latestSince(userId, new Date(0), eligible);
  if (!session || session.id !== sessionId) return null;
  const segment = session.picks.find((p) => p.slot === slot)?.segment ?? (slot <= 3 ? "cook" : "eat");
  return pickView(userId, { slot, segment, dishId, tag: null }, eligible, deps);
}

/** The session of the request when it is still the user's latest; null for a stale screen or no session. */
const ownSession = (session: TodaySession | null, request: CardSignalRequest) =>
  session !== null && request.sessionId !== null && session.id === request.sessionId ? session : null;

/**
 * The refill seed of one action: FNV-1a over the session, slot and dish, so the same action on the same board always
 * answers the same replacement (a retry does not reshuffle the card).
 */
function actionSeed(request: CardSignalRequest): number {
  let hash = 0x811c9dc5;
  for (const ch of `${request.sessionId ?? ""}|${request.slot ?? 0}|${request.dishId}|${request.signal}`) {
    hash ^= ch.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * The board after Not for me or has_avoided made dishes ineligible (AC-02-27, AC-02-36, AC-07-18) [safety].
 *
 * The board the user sees is the request's session as stored before this action (`before`, null when the screen's
 * session is not the latest), overlaid with the cards the client says it shows (`shown`: swapped-in dishes, switched
 * versions) and the tapped card. `shown` only adds dishes to re-check and dishes not to offer; it never makes a dish
 * eligible: every dish placed comes from `eligible`, which is getEligibleDishes(userId, "today") read after the
 * action (AC-07-17).
 *
 * Every board slot whose dish `eligible` no longer holds is refilled: first with the slot's pick in the re-checked
 * session (`now`, which the store has just saved, so a reload shows the same dish) when it fits; otherwise with the
 * #75 refill (recheckTodayPicks: same segment, Taste of home guarantee) over the board. Never offered: the excluded
 * dish, a dish the user moved away from in any slot (a swap's original, the version shown before a switch), or a dish
 * of a concept already on the board. Answers the new pick (or null: nothing eligible left) of every refilled slot.
 */
async function refillBoard(
  userId: string,
  request: CardSignalRequest,
  deps: CardSignalDeps,
  before: TodaySession | null,
  now: TodaySession | null,
  eligible: EligibleDishes,
): Promise<{ board: Map<number, StoredPick>; changed: Map<number, StoredPick | null> }> {
  const segmentOf = (slot: number): Segment =>
    slot === request.slot
      ? request.segment
      : (before?.picks.find((p) => p.slot === slot)?.segment ??
        now?.picks.find((p) => p.slot === slot)?.segment ??
        (slot <= 3 ? "cook" : "eat"));

  const board = new Map<number, StoredPick>();
  for (const p of before?.picks ?? []) board.set(p.slot, p);
  const show = (slot: number, dishId: string) => {
    const stored = board.get(slot);
    board.set(slot, stored?.dishId === dishId ? stored : { slot, segment: segmentOf(slot), dishId, tag: null });
  };
  for (const card of request.shown ?? []) show(card.slot, card.dishId);
  if (request.slot !== null) show(request.slot, request.dishId);

  // Dishes never offered as a replacement.
  const excluded = new Set<string>([request.dishId, ...[...board.values()].map((p) => p.dishId)]);
  for (const p of before?.picks ?? []) if (board.get(p.slot)?.dishId !== p.dishId) excluded.add(p.dishId);

  const dropped = [...board.values()].filter((p) => !eligible.dishById.has(p.dishId)).map((p) => p.slot).sort((a, b) => a - b);
  const changed = new Map<number, StoredPick | null>();
  if (dropped.length === 0) return { board, changed };

  const conceptOf = (dishId: string) => eligible.dishById.get(dishId)?.dish.conceptId;
  const used = new Set([...board.values()].map((p) => conceptOf(p.dishId)).filter((c): c is string => c !== undefined));
  const refill: number[] = [];
  for (const slot of dropped) {
    const saved = ownSession(now, request)?.picks.find((p) => p.slot === slot);
    const concept = saved ? conceptOf(saved.dishId) : undefined;
    if (saved && concept !== undefined && !excluded.has(saved.dishId) && !used.has(concept) && saved.segment === segmentOf(slot)) {
      used.add(concept);
      board.set(slot, saved);
      changed.set(slot, saved);
    } else refill.push(slot);
  }

  if (refill.length > 0) {
    // Narrowing only: the candidates are the eligible dishes minus the excluded ones; `dishById` stays the strict one.
    const candidates: EligibleDishes = { ...eligible, dishes: eligible.dishes.filter((d) => !excluded.has(d.dish.dishId)) };
    const context = await deps.userContext(userId);
    const hunger = now?.hunger ?? before?.hunger ?? "hungry";
    const { picks } = recheckTodayPicks([...board.values()], candidates, { hunger, context, seed: actionSeed(request) });
    for (const slot of refill) {
      const pick = picks.find((p) => p.slot === slot) ?? null;
      const fits = pick !== null && eligible.dishById.has(pick.dishId) && !excluded.has(pick.dishId);
      changed.set(slot, fits ? pick : null);
      if (fits) board.set(slot, pick);
    }
  }
  return { board, changed };
}

/**
 * Not for me's replacement (AC-02-27): the next best eligible dish for the tapped slot, or null when none is left
 * (AC-02-43, then AC-02-30). `before` is the session read before the answer was stored, null when the screen's session
 * is not the latest: the board is then the cards the client shows (`shown`), as for has_avoided (issue 341), and the
 * replacement still comes only from the #75 refill over getEligibleDishes (AC-07-17), keeping the Taste of home
 * guarantee (PRD rule 6).
 */
async function replacementFor(
  userId: string,
  request: CardSignalRequest,
  deps: CardSignalDeps,
  before: TodaySession | null,
): Promise<TodayPickView | null> {
  if (request.slot === null || request.sessionId === null) return null;
  // Read after the answer is stored, so the dish is no longer among the eligible dishes.
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  const latest = await deps.sessions.latestSince(userId, new Date(0), eligible);
  const stored = ownSession(latest, request)?.picks.find((p) => p.slot === request.slot);
  if (stored && stored.segment !== request.segment) return null;
  const { changed } = await refillBoard(userId, request, deps, before, latest, eligible);
  const pick = changed.get(request.slot) ?? null;
  return pick === null ? null : pickView(userId, pick, eligible, deps);
}

/**
 * has_avoided: every card on the board the user sees that the new skip term made ineligible (AC-02-36, AC-07-18), and
 * the tapped card when its dish stays (with its new "Skip the ..." note, AC-07-12). The skip term is already stored, so
 * the session as last stored is read first through a view that keeps every stored catalog pick (nothing from that read
 * leaves the server); then the strict read re-checks and saves the session. With a stale session the board is the
 * cards the client shows. Every pick sent is checked against the strict eligible dishes again in pickView.
 */
async function replacementsFor(
  userId: string,
  request: CardSignalRequest,
  deps: CardSignalDeps,
): Promise<SlotReplacement[]> {
  const [eligible, snapshot] = await Promise.all([
    getEligibleDishes(userId, "today", deps.eligibility),
    deps.eligibility.catalog(),
  ]);
  const keepStored: EligibleDishes = {
    ...eligible,
    dishById: new Map(snapshot.dishes.map((dish) => [dish.dishId, { dish, notes: [] }])),
  };
  const before = ownSession(await deps.sessions.latestSince(userId, new Date(0), keepStored), request);
  const now = await deps.sessions.latestSince(userId, new Date(0), eligible);
  const { board, changed } = await refillBoard(userId, request, deps, before, now, eligible);

  const out: SlotReplacement[] = [];
  for (const [slot, pick] of changed) {
    out.push({ slot, pick: pick === null ? null : await pickView(userId, pick, eligible, deps) });
  }
  const tapped = request.slot === null ? undefined : board.get(request.slot);
  if (tapped && !changed.has(tapped.slot)) out.push({ slot: tapped.slot, pick: await pickView(userId, tapped, eligible, deps) });
  return out.sort((a, b) => a.slot - b.slot);
}

/** Save to Want to eat (AC-02-42). */
async function save(userId: string, request: CardSignalRequest, deps: CardSignalDeps): Promise<CardSignalResult> {
  const live = await deps.lists.live(userId, request.dishId);
  if (live && (live.list === "want_to_eat" || live.list === "liked")) return { already: live.list };
  // A dish on Not for me is never a Today pick (AC-02-07); a stale card is refused rather than moved off that list.
  if (live) throw new Error("the version is on Not for me");
  const row = await deps.lists.add(userId, {
    list: "want_to_eat",
    dishId: request.dishId,
    versionId: request.dishId,
    source: "card",
  });
  return { signalId: row.id };
}

/**
 * Not for me: the version's list rows, then the answer (AC-02-27, AC-04-11, AC-12-05). The list rows are one database
 * transaction (issue 352, `lists.notForMe`): when it fails, nothing was written. When the answer write fails after it,
 * the rows this request wrote are reversed by one `lists.undoNotForMe` with the id it answered (none when it wrote
 * nothing, so a double tap's second request never undoes the first one's row), so a failed Not for me leaves the same
 * Liked or Want to eat row live and no standing dont_show signal without its Undo (PRD rule 4); the error then reaches
 * the client (503). A `notForMe` that commits but loses its reply cannot be reversed by id (docs/known-issues.md).
 */
async function notForMe(userId: string, request: CardSignalRequest, deps: CardSignalDeps): Promise<CardSignalResult> {
  // The board as stored before the answer: tells a swap's original or the version shown before apart (AC-02-27).
  let before: TodaySession | null = null;
  if (request.slot !== null && request.sessionId !== null) {
    const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
    before = ownSession(await deps.sessions.latestSince(userId, new Date(0), eligible), request);
  }
  const written = await deps.lists.notForMe(userId, { dishId: request.dishId, versionId: request.dishId });
  let stored: { readonly id: string };
  try {
    stored = await recordAnswer(userId, request, deps);
  } catch (error) {
    // The original error is the one the client gets, even when the rollback fails.
    if (written.notForMeId !== null) {
      try {
        await deps.lists.undoNotForMe(userId, written.notForMeId);
      } catch (undoError) {
        const warn = deps.warn ?? ((m: string) => console.warn(m));
        warn(`Not for me list rows not rolled back: ${undoError instanceof Error ? undoError.message : String(undoError)}`);
      }
    }
    throw error;
  }
  await logAnswer(userId, request, deps);
  return { signalId: stored.id, replacement: await replacementFor(userId, request, deps, before) };
}

/** One Wouldn't order answer with the menu item's chip, on the card's shown version (AC-04-10, AC-12-05). */
function recordAnswer(userId: string, request: CardSignalRequest, deps: CardSignalDeps) {
  return deps.signals.record(userId, {
    kind: "wouldnt_order",
    dishId: request.dishId,
    versionId: request.dishId,
    chip: CHIP_OF[request.signal as Exclude<CardSignal, "save">],
    source: "card",
  });
}

const logAnswer = (userId: string, request: CardSignalRequest, deps: CardSignalDeps) =>
  safeLog(deps, userId, "card_signal", { dish_id: request.dishId, signal: request.signal, segment: request.segment });

/** Store one card signal and say what the card should do next. */
export async function applyCardSignal(
  userId: string,
  request: CardSignalRequest,
  deps: CardSignalDeps,
): Promise<CardSignalResult> {
  if (request.signal === "save") {
    const result = await save(userId, request, deps);
    if (result.signalId) {
      await safeLog(deps, userId, "card_signal", { dish_id: request.dishId, signal: "save", segment: request.segment });
    }
    return result;
  }
  if (request.signal === "not_for_me") return notForMe(userId, request, deps);
  const stored = await recordAnswer(userId, request, deps);
  await logAnswer(userId, request, deps);
  if (request.signal === "has_avoided") return { signalId: stored.id, replacements: await replacementsFor(userId, request, deps) };
  return { signalId: stored.id };
}

/**
 * Undo one card signal or save (PRD rule 4). Null when nothing of the user's is left to undo. For a Not for me, `where`
 * is the card's slot and session; the answer's `restored` is the old dish re-checked now, or null (AC-02-36) [safety].
 */
export async function undoCardSignal(
  userId: string,
  id: string,
  deps: CardSignalDeps,
  where: { readonly slot: number | null; readonly sessionId: string | null } = { slot: null, sessionId: null },
): Promise<CardSignalUndoResult | null> {
  const undone = await deps.signals.undo(userId, id);
  if (!undone) {
    // A save: its id is the Want to eat row's (AC-02-42, AC-11-58).
    if (await deps.lists.end(userId, id, "undo")) {
      await safeLog(deps, userId, "card_signal_undone", { signal: "save" });
      return { signalId: id };
    }
    return alreadyUndone(userId, id, deps, where);
  }
  const signal = signalOfChip(undone.chip);
  await safeLog(deps, userId, "card_signal_undone", { dish_id: undone.dishId, signal });
  if (signal !== "not_for_me") return { signalId: undone.id };
  const versionId = undone.versionId ?? undone.dishId;
  const live = await deps.lists.live(userId, versionId);
  // One transaction ends the card's Not for me row and puts back the row it moved off (issue 352).
  if (live?.list === "not_for_me") await deps.lists.undoNotForMe(userId, live.id);
  // The old card comes back only as the shared eligibility function returns it now (AC-02-36).
  return { signalId: undone.id, restored: await restoredPick(userId, undone.dishId, where.slot, where.sessionId, deps) };
}

/**
 * A repeated Undo (AC-02-44): the signal or save of the user's is already undone, so no second event is logged and the
 * answer says so instead of 404; only a Not for me whose list step did not land is finished here. For a Not for me the old dish is re-checked through
 * getEligibleDishes now (restoredPick), never taken from the first answer [safety]. Null when the id is none of the
 * user's (still 404).
 */
async function alreadyUndone(
  userId: string,
  id: string,
  deps: CardSignalDeps,
  where: { readonly slot: number | null; readonly sessionId: string | null },
): Promise<CardSignalUndoResult | null> {
  const signal = await deps.signals.undone(userId, id);
  if (signal) {
    if (signalOfChip(signal.chip) !== "not_for_me") return { signalId: signal.id, alreadyUndone: true };
    // The first request may have set undone_at and then failed in its list step (a 503 the client retries): finish
    // that step once, while the card's Not for me row is still live and no newer Not for me stands for the dish
    // (PRD rule 4). No second event: the answer was undone by the first request.
    const versionId = signal.versionId ?? signal.dishId;
    const live = await deps.lists.live(userId, versionId);
    if (live?.list === "not_for_me" && !(await deps.signals.liveChip(userId, versionId, "dont_show"))) {
      await deps.lists.undoNotForMe(userId, live.id);
    }
    const restored = await restoredPick(userId, signal.dishId, where.slot, where.sessionId, deps);
    return { signalId: signal.id, restored, alreadyUndone: true };
  }
  if (await deps.lists.undone(userId, id)) return { signalId: id, alreadyUndone: true };
  return null;
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function bodyOf(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/** POST /api/signals. 401 signed out, 400 bad body, 503 when the signal cannot be stored (no internals). */
export async function cardSignalResponse(request: Request, deps: CardSignalDeps): Promise<Response> {
  const userId = await deps.eligibility.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const parsed = parseCardSignalRequest(await bodyOf(request));
  if (!parsed) return json({ error: "bad_request" }, 400);
  try {
    return json(await applyCardSignal(userId, parsed, deps));
  } catch (err) {
    console.error("card signal failed", err instanceof Error ? err.message : err);
    return json({ error: "signal_unavailable" }, 503);
  }
}

/**
 * POST /api/signals/undo. 401 signed out, 400 bad body, 404 no signal or save of the user's with that id; a repeated
 * Undo answers 200 with `alreadyUndone` (AC-02-44).
 */
export async function undoCardSignalResponse(request: Request, deps: CardSignalDeps): Promise<Response> {
  const userId = await deps.eligibility.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await bodyOf(request);
  const fields = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const { signalId, slot = null, sessionId = null } = fields;
  // Both ids Undo takes (`user_signals.id`, `user_dish_lists.id`) are UUIDs; anything else never reaches the store.
  if (typeof signalId !== "string" || !isUuid(signalId)) return json({ error: "bad_request" }, 400);
  if (slot !== null && (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > 6))
    return json({ error: "bad_request" }, 400);
  if (sessionId !== null && (typeof sessionId !== "string" || !isUuid(sessionId))) return json({ error: "bad_request" }, 400);
  try {
    const undone = await undoCardSignal(userId, signalId, deps, {
      slot: slot as number | null,
      sessionId: sessionId as string | null,
    });
    return undone ? json(undone) : json({ error: "not_found" }, 404);
  } catch (err) {
    console.error("card signal undo failed", err instanceof Error ? err.message : err);
    return json({ error: "signal_unavailable" }, 503);
  }
}
