import "server-only";

import type { ProfileSignal } from "../../engine/profile/types";
import { LEDGER_LISTS, type LedgerList } from "../../features/ledger/model";
import { ledgerEntries } from "./ledger";
import type { MyDishEntry } from "./my-dishes";

/**
 * Ledger row actions on the server (issue 103; docs/features/05-my-taste.md AC-05-19 to AC-05-21; PRD rule 4).
 *
 * - Remove (Loved, Want to try): undoes every standing `positive` signal on the dish, whatever its source, so the dish
 *   leaves the list and does not reappear on the other one (a Loved dish saved earlier would otherwise fall back to
 *   Want to try). Logs `ledger_item_removed` with `list`, `dish_id`.
 * - Undo (Not for me): undoes every standing `negative` signal on the dish, so the dish is eligible again at the next
 *   refresh (getEligibleDishes reads Not for me from standing negative signals). Logs `not_for_me_undone` with
 *   `dish_id`, `source: "ledger"` and `days_since_signal` (whole days since the newest of those signals).
 * - Restore (the toast's Undo): clears `undone_at` on exactly the signals the action undid, only when they were undone
 *   in the last RESTORE_WINDOW_MS, so the row comes back with its original date and order.
 *
 * Signals are never deleted (an undo sets `undone_at`). The action only runs when the dish is on that list now, which
 * `ledgerEntries` (the one place with the list rules) decides; otherwise nothing changes.
 */

/** How long after an action its toast's Undo may restore it; the toast lasts 5 s, the rest is slack for the network. */
export const RESTORE_WINDOW_MS = 120_000;
/** At most this many signal ids per restore (one dish rarely has more than a few). */
const MAX_RESTORE_IDS = 50;
const DAY_MS = 86_400_000;

export interface LedgerActionDeps {
  /** The verified signed-in user's id, or null. */
  sessionUserId(): Promise<string | null>;
  /**
   * The user's standing entries an action can undo: old-scale `positive` / `negative` signals, and (issue 253) each
   * live list row as a `positive` (Liked, Want to eat) or `negative` (Not for me) entry under the row's id.
   */
  signals(userId: string): Promise<readonly ProfileSignal[]>;
  /** The My dishes lists (issue 253, ./my-dishes.ts): when given, they decide whether a dish is on a list. */
  lists?(userId: string): Promise<Readonly<Record<LedgerList, readonly MyDishEntry[]>>>;
  /**
   * Issue 253: records that a Liked or Want to eat entry with nothing left to undo (an answer stored only in an
   * applied Swipe batch, which is never updated, AC-03-14) was removed: a list row created at the entry's time and
   * removed now with `removal_reason` `remove`, which withdraws that answer (AC-11-58, src/server/taste/taste-input.ts).
   * Its id, for the toast's Undo.
   */
  markRemoved?(userId: string, entry: { list: Exclude<LedgerList, "not_for_me">; entry: MyDishEntry }): Promise<string>;
  /**
   * Issue 253 star toggle: moves a Liked dish to Crave or Would order by replacing its live list row with a new Liked
   * row (source `my_taste`), so the answer is replaced (AC-05-19, AC-05-30, AC-12-08).
   */
  setCrave?(userId: string, dishId: string, crave: boolean): Promise<void>;
  /** Sets `undone_at` on these standing signals of the user; the ids it changed. */
  undoSignals(userId: string, ids: readonly string[]): Promise<string[]>;
  /** Clears `undone_at` on these signals of the user that were undone at or after `since`; the ids it changed. */
  restoreSignals(userId: string, ids: readonly string[], since: Date): Promise<string[]>;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
  now?: () => Date;
}

async function safeLog(deps: LedgerActionDeps, userId: string, eventName: string, props: Record<string, unknown>) {
  try {
    await deps.logEvent(userId, eventName, props);
  } catch (err) {
    console.error(`${eventName} event failed`, err instanceof Error ? err.name : "unknown");
  }
}

/** The signals an action on `list` undoes for `dishId`: negatives for Not for me, every positive otherwise. */
function targets(signals: readonly ProfileSignal[], list: LedgerList, dishId: string): ProfileSignal[] {
  const kind = list === "not_for_me" ? "negative" : "positive";
  return signals.filter((s) => s.undoneAt === null && s.dishId === dishId && s.kind === kind);
}

/**
 * Remove `dishId` from `list` (Remove on Loved / Want to try, Undo on Not for me). The undone signal ids, for the
 * toast's Undo; null when the dish is not on that list (nothing changes).
 */
export async function removeFromLedger(
  deps: LedgerActionDeps,
  userId: string,
  list: LedgerList,
  dishId: string,
): Promise<{ signalIds: string[] } | null> {
  const [signals, lists] = await Promise.all([deps.signals(userId), deps.lists?.(userId)]);
  const entry = (lists ?? ledgerEntries(signals))[list].find((e) => e.dishId === dishId);
  // An onboarding favourite on Liked is display only (AC-05-17): no Remove path exists for it.
  if (!entry || entry.favourite) return null;
  const chosen = targets(signals, list, dishId);
  const signalIds = chosen.length > 0 ? await deps.undoSignals(userId, chosen.map((s) => s.id)) : [];
  if (lists && list !== "not_for_me" && deps.markRemoved) {
    // Still on the list (its answer lives only in a Swipe row): withdraw it with a removed list row.
    const after = await deps.lists!(userId);
    const still = after[list].find((e) => e.dishId === dishId);
    // What is left is the onboarding favourite (AC-05-17): never withdrawn, so no removed row is written for it; the
    // row turns into its display-only "Favourite" row and the toast's Undo restores exactly the answer (PRD rule 4).
    if (still && !still.favourite) signalIds.push(await deps.markRemoved(userId, { list, entry: still }));
  }
  if (signalIds.length === 0) return null;

  if (list === "not_for_me") {
    const newest = chosen.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
    const now = (deps.now ?? (() => new Date()))();
    await safeLog(deps, userId, "not_for_me_undone", {
      dish_id: dishId,
      source: "ledger",
      days_since_signal: Math.max(0, Math.floor((now.getTime() - Date.parse(newest.createdAt)) / DAY_MS)),
    });
  } else {
    await safeLog(deps, userId, "ledger_item_removed", { list, dish_id: dishId });
  }
  return { signalIds };
}

/** The toast's Undo: puts back the signals an action undid a moment ago. */
export async function restoreToLedger(
  deps: LedgerActionDeps,
  userId: string,
  signalIds: readonly string[],
): Promise<{ restored: string[] }> {
  const now = (deps.now ?? (() => new Date()))();
  const restored = await deps.restoreSignals(userId, signalIds, new Date(now.getTime() - RESTORE_WINDOW_MS));
  return { restored };
}

// --- Route handlers -------------------------------------------------------------------------------------------------

/** Same shape check as user_signals.dish_id. */
const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * POST /api/ledger/remove with `{ list, dishId }`. 401 signed out, 400 bad body, 404 when the dish is not on that
 * list, 503 when the signals cannot be changed (no internals); 200 `{ signalIds }`.
 */
export async function ledgerRemoveResponse(request: Request, deps: LedgerActionDeps): Promise<Response> {
  const userId = await deps.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await bodyOf(request);
  const list = body?.list;
  const dishId = body?.dishId;
  if (!(LEDGER_LISTS as readonly unknown[]).includes(list) || typeof dishId !== "string" || !DISH_ID.test(dishId)) {
    return json({ error: "bad_request" }, 400);
  }
  try {
    const result = await removeFromLedger(deps, userId, list as LedgerList, dishId);
    if (!result) return json({ error: "not_found" }, 404);
    // Remove on an answered onboarding favourite leaves the favourite on Liked (AC-05-17): say so, so the row turns
    // into its "Favourite" row instead of leaving the list.
    return (await stillFavourite(deps, userId, list as LedgerList, dishId)) ? json({ ...result, stillFavourite: true }) : json(result);
  } catch (err) {
    console.error("ledger remove failed", err instanceof Error ? err.message : err);
    return json({ error: "ledger_unavailable" }, 503);
  }
}

/** Whether the dish is still on Liked as an onboarding favourite after a Remove; false when the lists cannot be read. */
async function stillFavourite(deps: LedgerActionDeps, userId: string, list: LedgerList, dishId: string): Promise<boolean> {
  if (list !== "loved" || !deps.lists) return false;
  try {
    return (await deps.lists(userId)).loved.some((e) => e.dishId === dishId && e.favourite);
  } catch {
    return false;
  }
}

/**
 * POST /api/ledger/restore with `{ signalIds }`: the toast's Undo. 401 signed out, 400 bad body, 404 when nothing could
 * be restored (unknown ids, or the undo is too old), 503 on a store failure; 200 `{ restored }`.
 */
export async function ledgerRestoreResponse(request: Request, deps: LedgerActionDeps): Promise<Response> {
  const userId = await deps.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const ids = (await bodyOf(request))?.signalIds;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_RESTORE_IDS ||
    !ids.every((id) => typeof id === "string" && UUID.test(id))
  ) {
    return json({ error: "bad_request" }, 400);
  }
  try {
    const result = await restoreToLedger(deps, userId, ids as string[]);
    return result.restored.length > 0 ? json(result) : json({ error: "not_found" }, 404);
  } catch (err) {
    console.error("ledger restore failed", err instanceof Error ? err.message : err);
    return json({ error: "ledger_unavailable" }, 503);
  }
}

/**
 * POST /api/ledger/crave with `{ dishId, crave }`: the star toggle on a Liked row (issue 253; AC-05-19, AC-05-30,
 * AC-12-08). 401 signed out, 400 bad body, 404 when the dish is not on Liked (nothing is written), 503 when the lists
 * cannot be read or changed; 200 `{ crave }`. Tapping the star again is the undo (PRD rule 4).
 */
export async function ledgerCraveResponse(request: Request, deps: LedgerActionDeps): Promise<Response> {
  const userId = await deps.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await bodyOf(request);
  const dishId = body?.dishId;
  const crave = body?.crave;
  if (typeof dishId !== "string" || !DISH_ID.test(dishId) || typeof crave !== "boolean") {
    return json({ error: "bad_request" }, 400);
  }
  if (!deps.lists || !deps.setCrave) return json({ error: "ledger_unavailable" }, 503);
  try {
    const lists = await deps.lists(userId);
    // An onboarding favourite on Liked has no star (AC-05-17): not a Crave target.
    if (!lists.loved.some((e) => e.dishId === dishId && !e.favourite)) return json({ error: "not_found" }, 404);
    await deps.setCrave(userId, dishId, crave);
    await safeLog(deps, userId, "list_moved", {
      dish_id: dishId,
      from: crave ? "would_order" : "crave",
      to: crave ? "crave" : "would_order",
    });
    return json({ crave });
  } catch (err) {
    console.error("ledger crave failed", err instanceof Error ? err.message : err);
    return json({ error: "ledger_unavailable" }, 503);
  }
}
