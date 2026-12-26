import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { homeMatcher, type Segment, type TodayPick, type TodayResult } from "../../engine/today/rank-today";
import { familyLookup, swapScores } from "../../engine/today/slots";
import { SWAP_KINDS, swapOptions, type CardRef, type SwapKind } from "../../engine/today/swaps";
import { contextTag } from "../../engine/today/tags";
import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "../eligibility/service";
import { logEvent, type EventStore } from "../events/log-event";
import { EMPTY_TASTE_ROWS, engineCatalog, tasteEvents, type TasteRows } from "../taste/taste-input";
import { dishView, type TodayPickView, type TodayUserContext } from "../today/picks";
import { fromStoredTag, type StoredPick, type TodaySessionStore } from "../today/sessions";

/**
 * Swaps on Today cards (issue #84; docs/features/02-today.md AC-02-20 to AC-02-22).
 *
 *   chips, when picks are built      src/server/today/picks.ts puts them on each pick
 *   POST /api/swaps                  `{ sessionId, slot, dishId, kind }`  swap the card's original pick
 *   POST /api/swaps/revert           `{ swapId }`                          "Back to {original}"
 *
 * A chip carries only its kind and label. The dish behind it is chosen on the server when the chip is tapped, from
 * `getEligibleDishes(userId, "swap")` (never from the catalog), with `swapOptions` on the board as stored: the
 * session's picks read through the re-checking session store (issue #75) with the other cards' active swaps applied.
 * Swaps are one level deep from the original (AC-02-21): tapping another chip reverts the slot's active swap and
 * swaps the original again; Back reverts it and answers with the slot's pick as re-checked now.
 *
 * Ranking (issue 286): the alternatives and their order come from the taste model, as on Today: `swapScores`
 * (src/engine/today/slots.ts) replays the user's rows (`tasteRows`) and applies the same versions, roles and filters
 * as buildToday (AC-12-12, AC-12-15, AC-12-24, AC-02-05) with the eligibility verdict above as the dietary floor,
 * and ranks by the AC-12-13 score. As on Today, a swap keeps P(eaten) >= P_FLOOR and the families of the other
 * shown picks distinct (AC-12-16, AC-12-23), and it never re-offers a dish swapped out of another slot in the same
 * session (AC-02-21; Q4, coordinator default 2026-12-26).
 *
 * Safety (AC-07-18, AC-05-15): every read of `public.swaps` goes through `recheckSwaps`, so a swapped-in dish that
 * the user's current rules no longer allow is dropped on every read, and the slot falls back to its re-checked pick.
 */

export interface SwapChipView {
  readonly kind: SwapKind;
  readonly label: string;
}

/** One row of `public.swaps` (reverted rows are never read back). */
export interface SwapRow {
  readonly id: string;
  readonly sessionId: string;
  readonly slot: number;
  readonly fromDishId: string;
  readonly kind: SwapKind;
  readonly toDishId: string;
}

export type NewSwap = Omit<SwapRow, "id">;

/** Where swaps live: Supabase in the app (below), memory in unit tests. */
export interface SwapStore {
  /** The session's swaps that are not reverted, newest last. Re-checked: see `recheckSwaps`. */
  active(userId: string, sessionId: string, eligible: EligibleDishes): Promise<SwapRow[]>;
  insert(userId: string, swap: NewSwap): Promise<SwapRow>;
  /** Marks every active swap of one slot reverted (another chip replaces the swap). */
  revertSlot(userId: string, sessionId: string, slot: number): Promise<void>;
  /** Marks one swap reverted; null when it is not the user's or is already reverted. */
  revert(userId: string, swapId: string): Promise<SwapRow | null>;
}

export interface SwapDeps {
  readonly eligibility: EligibilityDeps;
  readonly sessions: TodaySessionStore;
  userContext(userId: string): Promise<TodayUserContext>;
  readonly events: EventStore;
  readonly swaps: SwapStore;
  warn?: (message: string) => void;
  /**
   * The user's rows the taste model replays (src/server/taste/taste-input.ts), as on TodayPicksDeps (issue 286). The
   * app always passes it; without it the user reads as having no rows.
   */
  tasteRows?: (userId: string) => Promise<TasteRows>;
}

export interface SwapRequest {
  readonly sessionId: string;
  readonly slot: number;
  /** The card's original dish: the swap is refused when the slot holds another dish now. */
  readonly dishId: string;
  readonly kind: SwapKind;
}

export interface SwapResult {
  readonly swapId: string;
  readonly kind: SwapKind;
  /** The swapped-in dish as a card in the original's slot. */
  readonly pick: TodayPickView;
  /** "Your taste of home pick is now in …" when the guarantee moves to the other segment (AC-02-22), else null. */
  readonly toast: string | null;
}

export interface RevertResult {
  /** The slot's pick as re-checked now (the original, or its refill when a rule removed it); null when none fits. */
  readonly pick: TodayPickView | null;
}

/**
 * Pure re-check of stored swaps against the dishes getEligibleDishes handed out (issue #75 for swaps): a swap whose
 * swapped-in dish is not eligible now is dropped, and of the rest only the newest per slot is kept.
 */
export function recheckSwaps(rows: readonly SwapRow[], eligible: EligibleDishes): SwapRow[] {
  const bySlot = new Map<number, SwapRow>();
  for (const row of rows) if (eligible.dishById.has(row.toDishId)) bySlot.set(row.slot, row);
  return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
}

/**
 * The board as stored: the re-checked picks, the other slots' active swaps applied, as a `TodayResult` for
 * `swapOptions`. Only dishes in `eligible` are on it. The Taste of home guarantee sits on the swapped card when it is
 * a home pick, otherwise on the first home pick.
 */
function storedBoard(
  picks: readonly StoredPick[],
  active: readonly SwapRow[],
  slot: number,
  eligible: EligibleDishes,
  context: TodayUserContext,
): { today: TodayResult; card: CardRef } | null {
  const catalog = eligible.dishes.map((d) => d.dish);
  const isHome = context.homes.length > 0 ? homeMatcher(context.homes, catalog) : () => false;
  const swapBySlot = new Map(active.map((s) => [s.slot, s]));
  const segments: Record<Segment, TodayPick[]> = { cook: [], eat: [] };
  let card: CardRef | null = null;
  for (const p of [...picks].sort((a, b) => a.slot - b.slot)) {
    const swapped = p.slot === slot ? undefined : swapBySlot.get(p.slot);
    const entry = eligible.dishById.get(swapped ? swapped.toDishId : p.dishId);
    if (!entry) continue;
    if (p.slot === slot) card = { segment: p.segment, index: segments[p.segment].length };
    segments[p.segment].push({ dish: entry.dish, segment: p.segment, isHomePick: isHome(entry.dish), notes: entry.notes });
  }
  if (!card) return null;
  const cardPick = segments[card.segment][card.index];
  let homeSlot: TodayResult["homeSlot"] = cardPick.isHomePick ? card : null;
  for (const segment of ["cook", "eat"] as const) {
    const index = segments[segment].findIndex((p) => p.isHomePick);
    if (!homeSlot && index >= 0) homeSlot = { segment, index };
  }
  return {
    card,
    today: {
      cook: segments.cook,
      eat: segments.eat,
      homeSlot,
      home: { status: homeSlot ? "guaranteed" : context.homes.length > 0 ? "no_eligible_home_dish" : "no_home", note: null },
      complete: segments.cook.length === 3 && segments.eat.length === 3,
      nEligible: eligible.dishes.length,
      engineVersion: eligible.engineVersion,
    },
  };
}

function pickView(
  slot: number,
  segment: Segment,
  dishId: string,
  eligible: EligibleDishes,
  context: TodayUserContext,
): TodayPickView | null {
  // Only a dish the entry point handed out may leave the server.
  const entry = eligible.dishById.get(dishId);
  if (!entry) return null;
  const isHomePick =
    context.homes.length > 0 &&
    homeMatcher(
      context.homes,
      eligible.dishes.map((d) => d.dish),
    )(entry.dish);
  const pick: TodayPick = { dish: entry.dish, segment, isHomePick, notes: entry.notes };
  return {
    slot,
    segment,
    tag: contextTag(pick, context.history),
    isHomePick,
    dietaryRules: eligible.rules.dietary,
    notes: entry.notes,
    dish: dishView(entry.dish),
  };
}

export class SwapUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SwapUnavailableError";
  }
}

async function safeLog(deps: SwapDeps, userId: string, eventName: string, props: Record<string, unknown>, engineVersion?: string) {
  try {
    await logEvent(deps.events, { userId, eventName, props, ...(engineVersion ? { engineVersion } : {}) });
  } catch (error) {
    // A lost event never keeps the user from their swap.
    (deps.warn ?? ((m: string) => console.warn(m)))(
      `${eventName} not logged: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Swap one card's original pick for the best eligible dish of `kind`. Throws SwapUnavailableError when none is. */
export async function applySwap(userId: string, request: SwapRequest, deps: SwapDeps): Promise<SwapResult> {
  // Eligibility first: it also checks that the signed-in user is `userId` before anything of theirs is read.
  const eligible = await getEligibleDishes(userId, "swap", deps.eligibility);
  const session = await deps.sessions.latestSince(userId, new Date(0), eligible);
  if (!session || session.id !== request.sessionId) throw new SwapUnavailableError("not the current Today session");
  const original = session.picks.find((p) => p.slot === request.slot);
  if (!original || original.dishId !== request.dishId) throw new SwapUnavailableError("the slot holds another dish");

  const [context, active, catalog, rows] = await Promise.all([
    deps.userContext(userId),
    deps.swaps.active(userId, session.id, eligible),
    deps.eligibility.catalog(),
    (deps.tasteRows ?? (async () => EMPTY_TASTE_ROWS))(userId),
  ]);
  const board = storedBoard(session.picks, active, request.slot, eligible, context);
  if (!board) throw new SwapUnavailableError("the slot's pick is not eligible");
  const engine = engineCatalog(catalog).rows;
  const scores = swapScores({
    hunger: session.hunger,
    homes: context.homes.map((h) => ({ country: h.countryCode, cuisine_region: h.cuisineRegion })),
    events: tasteEvents(rows, catalog),
    catalog: engine,
    isEligible: (row) => eligible.dishById.has(row.version_id),
  });
  // Q4 (AC-02-21): a dish swapped out of another slot in this session is never offered again.
  for (const swap of active) if (swap.slot !== request.slot) scores.delete(swap.fromDishId);
  const option = swapOptions(board.card, request.kind, {
    catalog: eligible.dishes.map((d) => d.dish),
    rules: eligible.rules,
    profile: context.profile,
    hunger: session.hunger,
    config: eligible.engineConfig,
    today: board.today,
    history: context.history,
    scores,
    familyOf: familyLookup(engine),
  });
  if (!option) throw new SwapUnavailableError(`no ${request.kind} swap`);
  const pick = pickView(original.slot, original.segment, option.dish.dishId, eligible, context);
  if (!pick) throw new Error("swapOptions returned a dish that is not eligible");

  await deps.swaps.revertSlot(userId, session.id, original.slot);
  const row = await deps.swaps.insert(userId, {
    sessionId: session.id,
    slot: original.slot,
    fromDishId: original.dishId,
    kind: request.kind,
    toDishId: option.dish.dishId,
  });
  await safeLog(
    deps,
    userId,
    "swap_applied",
    { dish_id: original.dishId, kind: request.kind, to_dish_id: option.dish.dishId, home_moved: option.toast !== null },
    eligible.engineVersion,
  );
  return { swapId: row.id, kind: request.kind, pick, toast: option.toast };
}

/** "Back to {original}": revert one swap and answer with the slot's pick as re-checked now. Null when not found. */
export async function revertSwap(userId: string, swapId: string, deps: SwapDeps): Promise<RevertResult | null> {
  const eligible = await getEligibleDishes(userId, "swap", deps.eligibility);
  const row = await deps.swaps.revert(userId, swapId);
  if (!row) return null;
  await safeLog(deps, userId, "swap_reverted", { dish_id: row.fromDishId }, eligible.engineVersion);
  const session = await deps.sessions.latestSince(userId, new Date(0), eligible);
  if (!session || session.id !== row.sessionId) return { pick: null };
  const stored = session.picks.find((p) => p.slot === row.slot);
  if (!stored) return { pick: null };
  const context = await deps.userContext(userId);
  const pick = pickView(stored.slot, stored.segment, stored.dishId, eligible, context);
  // The stored tag is the one the card was shown with; keep it when the dish is unchanged.
  return { pick: pick && stored.dishId === row.fromDishId ? { ...pick, tag: fromStoredTag(stored.tag) ?? pick.tag } : pick };
}

const KINDS: ReadonlySet<string> = new Set(SWAP_KINDS);
const HEX = /^[0-9a-f]+$/i;
/** A UUID in its 8-4-4-4-12 text form. */
const isUuid = (value: string) =>
  value.split("-").map((part) => (HEX.test(part) ? part.length : -1)).join(",") === "8,4,4,4,12";

/** The POST /api/swaps body, or null when it is not one. */
export function parseSwapRequest(body: unknown): SwapRequest | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { sessionId, slot, dishId, kind } = body as Record<string, unknown>;
  if (typeof sessionId !== "string" || !isUuid(sessionId)) return null;
  if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > 6) return null;
  if (typeof dishId !== "string" || dishId.trim() === "" || dishId.length > 100) return null;
  if (typeof kind !== "string" || !KINDS.has(kind)) return null;
  return { sessionId, slot, dishId, kind: kind as SwapKind };
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function bodyOf(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/** POST /api/swaps. 401 signed out, 400 bad body, 409 no such swap now, 503 when it cannot be stored. */
export async function swapResponse(request: Request, deps: SwapDeps): Promise<Response> {
  const userId = await deps.eligibility.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const parsed = parseSwapRequest(await bodyOf(request));
  if (!parsed) return json({ error: "bad_request" }, 400);
  try {
    return json(await applySwap(userId, parsed, deps));
  } catch (err) {
    if (err instanceof SwapUnavailableError) return json({ error: "swap_unavailable" }, 409);
    console.error("swap failed", err instanceof Error ? err.message : err);
    return json({ error: "swap_failed" }, 503);
  }
}

/** POST /api/swaps/revert. 401 signed out, 400 bad body, 404 no active swap of the user's, 503 on failure. */
export async function revertSwapResponse(request: Request, deps: SwapDeps): Promise<Response> {
  const userId = await deps.eligibility.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await bodyOf(request);
  const swapId = typeof body === "object" && body !== null ? (body as Record<string, unknown>).swapId : null;
  if (typeof swapId !== "string" || !isUuid(swapId)) return json({ error: "bad_request" }, 400);
  try {
    const result = await revertSwap(userId, swapId, deps);
    return result ? json(result) : json({ error: "not_found" }, 404);
  } catch (err) {
    console.error("swap revert failed", err instanceof Error ? err.message : err);
    return json({ error: "swap_failed" }, 503);
  }
}

interface SwapDbRow {
  id: string;
  session_id: string;
  slot: number;
  from_dish_id: string;
  kind: SwapKind;
  to_dish_id: string;
}

const COLUMNS = "id, session_id, slot, from_dish_id, kind, to_dish_id";

const fromRow = (r: SwapDbRow): SwapRow => ({
  id: r.id,
  sessionId: r.session_id,
  slot: r.slot,
  fromDishId: r.from_dish_id,
  kind: r.kind,
  toDishId: r.to_dish_id,
});

/**
 * The store on a Supabase client acting as the signed-in user (row level security limits every read and write to
 * the caller's own swaps). `active` re-checks what it reads, so no swapped-in dish is read back unchecked.
 */
export function supabaseSwapStore(client: SupabaseClient): SwapStore {
  return {
    async active(userId, sessionId, eligible) {
      const { data, error } = await client
        .from("swaps")
        .select(COLUMNS)
        .eq("user_id", userId)
        .eq("session_id", sessionId)
        .is("reverted_at", null)
        .order("created_at", { ascending: true });
      if (error) throw new Error(`reading swaps failed: ${error.message}`);
      return recheckSwaps(((data ?? []) as SwapDbRow[]).map(fromRow), eligible);
    },
    async insert(userId, swap) {
      const { data, error } = await client
        .from("swaps")
        .insert({
          user_id: userId,
          session_id: swap.sessionId,
          slot: swap.slot,
          from_dish_id: swap.fromDishId,
          kind: swap.kind,
          to_dish_id: swap.toDishId,
        })
        .select(COLUMNS)
        .single();
      if (error) throw new Error(`saving the swap failed: ${error.message}`);
      return fromRow(data as SwapDbRow);
    },
    async revertSlot(userId, sessionId, slot) {
      const { error } = await client
        .from("swaps")
        .update({ reverted_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("session_id", sessionId)
        .eq("slot", slot)
        .is("reverted_at", null);
      if (error) throw new Error(`reverting swaps failed: ${error.message}`);
    },
    async revert(userId, swapId) {
      const { data, error } = await client
        .from("swaps")
        .update({ reverted_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("id", swapId)
        .is("reverted_at", null)
        .select(COLUMNS)
        .maybeSingle();
      if (error) throw new Error(`reverting the swap failed: ${error.message}`);
      return data ? fromRow(data as SwapDbRow) : null;
    },
  };
}
