import "server-only";

import { homeMatcher, type Segment } from "../../engine/today/rank-today";
import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "../eligibility/service";
import { logEvent, type EventStore } from "../events/log-event";
import { dishView, type TodayPickView, type TodayUserContext } from "../today/picks";
import { fromStoredTag, type StoredPick, type TodaySessionStore } from "../today/sessions";

/**
 * The Today card menu's signals on the shared answer scale (issue 251; docs/features/02-today.md AC-02-26, AC-02-27,
 * AC-02-36, AC-02-42, AC-02-43; 04-feedback.md AC-04-10, AC-04-11; 07 AC-07-18; 11 AC-11-58; 12 AC-12-05, AC-12-08):
 *
 *   POST /api/signals       `{ signal, dishId, segment, slot?, sessionId? }`  store one card answer or save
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
}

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
}

export type CardList = "liked" | "want_to_eat" | "not_for_me";

/** The user's My dishes list rows (`user_dish_lists`; one live row per version). */
export interface CardListStore {
  /** The live row of this version, or null. */
  live(userId: string, versionId: string): Promise<{ readonly id: string; readonly list: CardList } | null>;
  add(
    userId: string,
    row: { readonly list: CardList; readonly dishId: string; readonly versionId: string; readonly source: "card" },
  ): Promise<{ readonly id: string }>;
  /** Ends a live row of the user's with this reason (AC-11-58); false when there is none with that id. */
  end(userId: string, rowId: string, reason: "move" | "undo"): Promise<boolean>;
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
}

const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const HEX = /^[0-9a-f]+$/i;
/** A UUID in its 8-4-4-4-12 text form. */
const isUuid = (value: string) =>
  value.split("-").map((part) => (HEX.test(part) ? part.length : -1)).join(",") === "8,4,4,4,12";

/** The request body, or null when it is not one. */
export function parseCardSignalRequest(body: unknown): CardSignalRequest | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { signal, dishId, segment, slot = null, sessionId = null } = body as Record<string, unknown>;
  if (typeof signal !== "string" || !(CARD_SIGNALS as readonly string[]).includes(signal)) return null;
  if (typeof dishId !== "string" || !DISH_ID.test(dishId)) return null;
  if (segment !== "cook" && segment !== "eat") return null;
  if (slot !== null && (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > 6)) return null;
  if (sessionId !== null && (typeof sessionId !== "string" || !isUuid(sessionId))) return null;
  return {
    signal: signal as CardSignal,
    dishId,
    segment,
    slot: slot as number | null,
    sessionId: sessionId as string | null,
  };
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
  const entry = eligible.dishById.get(stored.dishId);
  if (!entry) return null;
  const context = await deps.userContext(userId);
  const isHome =
    context.homes.length > 0 &&
    homeMatcher(
      context.homes,
      eligible.dishes.map((d) => d.dish),
    )(entry.dish);
  return {
    slot: stored.slot,
    segment: stored.segment,
    tag: fromStoredTag(stored.tag),
    isHomePick: isHome,
    dietaryRules: eligible.rules.dietary,
    notes: entry.notes,
    dish: dishView(entry.dish),
  };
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

/** The pick now in the card's slot, read back through the re-checking session store; null when none fits. */
async function replacementFor(
  userId: string,
  request: CardSignalRequest,
  deps: CardSignalDeps,
): Promise<TodayPickView | null> {
  if (request.slot === null || request.sessionId === null) return null;
  // Read after the answer is stored, so the dish is no longer among the eligible dishes.
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  const session = await deps.sessions.latestSince(userId, new Date(0), eligible);
  if (!session || session.id !== request.sessionId) return null;
  const stored = session.picks.find((p) => p.slot === request.slot);
  if (!stored || stored.dishId === request.dishId || stored.segment !== request.segment) return null;
  return pickView(userId, stored, eligible, deps);
}

/**
 * has_avoided: every slot of the card's session the new skip term changed (AC-02-36, AC-07-18). The skip term is
 * already stored, so the board as last shown is read first through a view that keeps every stored catalog pick (no
 * pick is dropped, and a slot that has to be refilled is refilled only from the strictly eligible dishes); then the
 * session is read with the strict eligible dishes, which drops and refills every pick holding the term. Only the
 * second read's picks leave the server, each checked against the strict eligible dishes again in pickView.
 */
async function replacementsFor(
  userId: string,
  request: CardSignalRequest,
  deps: CardSignalDeps,
): Promise<SlotReplacement[]> {
  if (request.sessionId === null) return [];
  const [eligible, snapshot] = await Promise.all([
    getEligibleDishes(userId, "today", deps.eligibility),
    deps.eligibility.catalog(),
  ]);
  const keepStored: EligibleDishes = {
    ...eligible,
    dishById: new Map(snapshot.dishes.map((dish) => [dish.dishId, { dish, notes: [] }])),
  };
  const shown = await deps.sessions.latestSince(userId, new Date(0), keepStored);
  if (!shown || shown.id !== request.sessionId) return [];
  const now = await deps.sessions.latestSince(userId, new Date(0), eligible);
  if (!now || now.id !== request.sessionId) return [];

  const out: SlotReplacement[] = [];
  for (const before of shown.picks) {
    const after = now.picks.find((p) => p.slot === before.slot) ?? null;
    const tapped = before.slot === request.slot && before.dishId === request.dishId;
    if (after !== null && after.dishId === before.dishId && !tapped) continue;
    out.push({ slot: before.slot, pick: after === null ? null : await pickView(userId, after, eligible, deps) });
  }
  return out;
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

/** Not for me: the answer, then the version's Not for me row (AC-02-27, AC-04-11, AC-12-05). */
async function notForMe(userId: string, request: CardSignalRequest, deps: CardSignalDeps, signalId: string) {
  const live = await deps.lists.live(userId, request.dishId);
  if (live?.list !== "not_for_me") {
    if (live) await deps.lists.end(userId, live.id, "move");
    await deps.lists.add(userId, { list: "not_for_me", dishId: request.dishId, versionId: request.dishId, source: "card" });
  }
  return { signalId, replacement: await replacementFor(userId, request, deps) };
}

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
  const stored = await deps.signals.record(userId, {
    kind: "wouldnt_order",
    dishId: request.dishId,
    versionId: request.dishId,
    chip: CHIP_OF[request.signal],
    source: "card",
  });
  await safeLog(deps, userId, "card_signal", {
    dish_id: request.dishId,
    signal: request.signal,
    segment: request.segment,
  });
  if (request.signal === "not_for_me") return notForMe(userId, request, deps, stored.id);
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
    if (!(await deps.lists.end(userId, id, "undo"))) return null;
    await safeLog(deps, userId, "card_signal_undone", { signal: "save" });
    return { signalId: id };
  }
  const signal = signalOfChip(undone.chip);
  await safeLog(deps, userId, "card_signal_undone", { dish_id: undone.dishId, signal });
  if (signal !== "not_for_me") return { signalId: undone.id };
  const versionId = undone.versionId ?? undone.dishId;
  const live = await deps.lists.live(userId, versionId);
  if (live?.list === "not_for_me") await deps.lists.end(userId, live.id, "undo");
  // The old card comes back only as the shared eligibility function returns it now (AC-02-36).
  return { signalId: undone.id, restored: await restoredPick(userId, undone.dishId, where.slot, where.sessionId, deps) };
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

/** POST /api/signals/undo. 401 signed out, 400 bad body, 404 nothing of the user's left to undo. */
export async function undoCardSignalResponse(request: Request, deps: CardSignalDeps): Promise<Response> {
  const userId = await deps.eligibility.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await bodyOf(request);
  const fields = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const { signalId, slot = null, sessionId = null } = fields;
  if (typeof signalId !== "string" || signalId.length === 0 || signalId.length > 64)
    return json({ error: "bad_request" }, 400);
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
