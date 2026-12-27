import "server-only";

import { HEAT_CEILINGS } from "../../engine/eligibility/limits";
import type { ProfileSignal } from "../../engine/profile/types";
import { homeMatcher, type Segment } from "../../engine/today/rank-today";
import { HEAT_LEVELS, type HeatLevel } from "../../engine/types";
import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "../eligibility/service";
import { logEvent, type EventStore } from "../events/log-event";
import { dishView, type TodayPickView, type TodayUserContext } from "../today/picks";
import { fromStoredTag, type StoredPick, type TodaySessionStore } from "../today/sessions";
import type { SignalInput } from "./signals";

/**
 * The Today card menu's signals (issue #71; docs/features/02-today.md AC-02-26, AC-02-27; 04-feedback.md AC-04-10,
 * AC-04-11, AC-04-13):
 *
 *   POST /api/signals       `{ signal, dishId, segment, slot?, sessionId? }`  store one card signal
 *   POST /api/signals/undo  `{ signalId, slot?, sessionId? }`                 the toast's or caption's Undo
 *
 * Each menu action is one `user_signals` row with source `card` (04 "Engine"):
 *   not_for_me → negative (the Not for me list; the dish is then ineligible everywhere, AC-07-13)
 *   too_spicy  → too_much(chili_heat)    too_sweet → too_much(sweet) (AC-02-26, AC-02-36)
 *   too_mild   → too_little(chili_heat)  too_heavy → too_much(richness)
 *   save       → positive (Save for later → the Want to try list, Q2)
 *
 * Not for me also answers with the card's replacement (AC-02-27). Nothing is ranked here: after the signal is stored
 * the dish is no longer eligible, so reading the session back through the Today session store runs the #75 re-check
 * (src/server/eligibility/recheck.ts), which drops it and refills its slot from the same segment, keeping the Taste of
 * home guarantee. The replacement is that refilled pick, sent only when it is in getEligibleDishes(userId, "today").
 *
 * Undo of a Not for me answers `restored` (issue 227, AC-02-36): the old dish as the slot's pick, built only from
 * getEligibleDishes(userId, "today") read after the undo, or null when it no longer passes the user's rules (a rule
 * added since, or unknown composition for it) [safety]. The card shows `restored`, never a remembered copy.
 *
 * Too mild answers `heatHint` when the dish already sits at the top of the user's heat level, so the toast can point
 * to My rules (AC-04-13). Events `card_signal` / `card_signal_undone` go through logEvent; a lost event never fails
 * the signal.
 */

export const CARD_SIGNALS = ["not_for_me", "too_spicy", "too_sweet", "too_mild", "too_heavy", "save"] as const;
export type CardSignal = (typeof CARD_SIGNALS)[number];

const SIGNAL_OF: Readonly<Record<CardSignal, Omit<SignalInput, "dishId">>> = {
  not_for_me: { kind: "negative", source: "card" },
  too_spicy: { kind: "too_much", dimension: "chili_heat", source: "card" },
  too_sweet: { kind: "too_much", dimension: "sweet", source: "card" },
  too_mild: { kind: "too_little", dimension: "chili_heat", source: "card" },
  too_heavy: { kind: "too_much", dimension: "richness", source: "card" },
  save: { kind: "positive", source: "card" },
};

/** The menu action a stored card signal came from (for card_signal_undone), or null for any other signal. */
export function cardSignalOf(signal: ProfileSignal): CardSignal | null {
  if (signal.source !== "card") return null;
  for (const name of CARD_SIGNALS) {
    const s = SIGNAL_OF[name];
    if (s.kind === signal.kind && (s.dimension ?? null) === (signal.dimension ?? null)) return name;
  }
  return null;
}

export interface CardSignalRequest {
  readonly signal: CardSignal;
  readonly dishId: string;
  readonly segment: Segment;
  /** The card's Today slot (1-6) and session: needed for the Not for me replacement. */
  readonly slot: number | null;
  readonly sessionId: string | null;
}

/** Where card signals are stored: user_signals in the app (./card-signals-deps.ts), memory in tests. */
export interface CardSignalStore {
  record(userId: string, input: SignalInput): Promise<ProfileSignal>;
  /** Null when there is no standing signal of the user's with that id. */
  undo(userId: string, signalId: string): Promise<ProfileSignal | null>;
}

export interface CardSignalDeps {
  readonly eligibility: EligibilityDeps;
  readonly sessions: TodaySessionStore;
  userContext(userId: string): Promise<TodayUserContext>;
  readonly signals: CardSignalStore;
  readonly events: EventStore;
  warn?: (message: string) => void;
}

export interface CardSignalResult {
  readonly signalId: string;
  /** Not for me only: the card's replacement, or null when no eligible dish is left for the slot. */
  readonly replacement?: TodayPickView | null;
  /** Too mild only: the dish is at the user's heat ceiling (show "Want more heat? Change it in My rules."). */
  readonly heatHint?: boolean;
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

/**
 * True when a dish of this chili heat sits in the top band of the user's heat level (above the next lower level's
 * ceiling), so only a higher heat setting in My rules can bring hotter dishes. Never at Extra hot (nothing to raise).
 */
export function heatAtCeiling(chiliHeat: number, level: HeatLevel): boolean {
  const i = HEAT_LEVELS.indexOf(level);
  if (i < 0 || level === "extra_hot" || !Number.isFinite(chiliHeat)) return false;
  const floor = i === 0 ? 0 : HEAT_CEILINGS[HEAT_LEVELS[i - 1]];
  return chiliHeat > floor;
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

/** The pick now in the card's slot, read back through the re-checking session store; null when none fits. */
async function replacementFor(
  userId: string,
  request: CardSignalRequest,
  deps: CardSignalDeps,
): Promise<TodayPickView | null> {
  if (request.slot === null || request.sessionId === null) return null;
  // Read after the signal is stored, so the dish is no longer among the eligible dishes.
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  const session = await deps.sessions.latestSince(userId, new Date(0), eligible);
  if (!session || session.id !== request.sessionId) return null;
  const stored = session.picks.find((p) => p.slot === request.slot);
  if (!stored || stored.dishId === request.dishId || stored.segment !== request.segment) return null;
  return pickView(userId, stored, eligible, deps);
}

/** A stored pick as the card's view; null unless getEligibleDishes handed the dish out (the only way a dish leaves). */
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

async function heatHintFor(userId: string, dishId: string, deps: CardSignalDeps): Promise<boolean> {
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  const entry = eligible.dishById.get(dishId);
  return entry ? heatAtCeiling(entry.dish.flavour.chili_heat as number, eligible.rules.heat) : false;
}

/** Store one card signal and say what the card should do next. */
export async function applyCardSignal(
  userId: string,
  request: CardSignalRequest,
  deps: CardSignalDeps,
): Promise<CardSignalResult> {
  const stored = await deps.signals.record(userId, {
    ...SIGNAL_OF[request.signal],
    dishId: request.dishId,
  });
  await safeLog(deps, userId, "card_signal", {
    dish_id: request.dishId,
    signal: request.signal,
    segment: request.segment,
  });
  if (request.signal === "not_for_me") {
    return {
      signalId: stored.id,
      replacement: await replacementFor(userId, request, deps),
    };
  }
  if (request.signal === "too_mild")
    return {
      signalId: stored.id,
      heatHint: await heatHintFor(userId, request.dishId, deps),
    };
  return {
    signalId: stored.id,
    ...(request.signal === "too_spicy" ? { heatHint: false } : {}),
  };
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
    const undone = await deps.signals.undo(userId, signalId);
    if (!undone) return json({ error: "not_found" }, 404);
    const signal = cardSignalOf(undone);
    await safeLog(deps, userId, "card_signal_undone", {
      dish_id: undone.dishId,
      signal,
    });
    if (signal !== "not_for_me") return json({ signalId: undone.id } satisfies CardSignalUndoResult);
    const restored = await restoredPick(userId, undone.dishId, slot as number | null, sessionId as string | null, deps);
    return json({ signalId: undone.id, restored } satisfies CardSignalUndoResult);
  } catch (err) {
    console.error("card signal undo failed", err instanceof Error ? err.message : err);
    return json({ error: "signal_unavailable" }, 503);
  }
}
