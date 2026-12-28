import "server-only";

import type { FavouriteCard } from "../../features/onboarding/favourites/card";
import { logEvent, type EventStore } from "../events/log-event";
import { MAX_FAVOURITES } from "../favourites/favourites";
import { OnboardingInputError, type Favourite, type FavouriteRow } from "../repos/onboarding";

/**
 * Editing onboarding favourites from My Taste (issue 309; docs/features/05-my-taste.md AC-05-41 to AC-05-43).
 *
 * Every add, remove or Undo is one single-row write to `user_favourites` (one insert or one delete), never the
 * onboarding whole-list save, so a failure never leaves part of a change stored (AC-05-42). An add takes the lowest
 * free position 1..MAX_FAVOURITES; Undo puts a removed favourite back at its old position (the lowest free one when
 * that is taken meanwhile). Positions may have gaps; every reader orders by position (AC-05-43). Nothing else is
 * written: no answer, list row, signal, meal, stamp, snapshot or custom dish (a removed looked-up favourite keeps its
 * `custom_dishes` row). Favourites are taste signals only and are not filtered by dietary rules (01 AC-01-16); every
 * recommending surface goes through getEligibleDishes. `favourites_changed` logs the action, the source and the count
 * after the change, never a dish id (05 Analytics); a lost event never fails the save. Row level security keeps every
 * read and write to the caller's own rows (AC-05-43, 09 AC-09-07).
 */

/** One stored favourite and its position. */
export type FavouriteSlot = FavouriteRow;

/** `user_favourites` only, one row per write (AC-05-42). */
export interface MyFavouritesStore {
  /** The user's favourites in position order (gaps allowed). */
  getFavouriteRows(userId: string): Promise<FavouriteSlot[]>;
  insertFavouriteRow(userId: string, position: number, favourite: Favourite): Promise<void>;
  /** Deletes the position only while it holds `favourite`; false when it was already gone. */
  deleteFavouriteRow(userId: string, position: number, favourite: Favourite): Promise<boolean>;
}

export type FavouriteEditAction = "add" | "remove" | "undo";

export type SaveMyFavouriteInput =
  | { readonly action: "add" | "remove"; readonly favourite: Favourite }
  | { readonly action: "undo"; readonly favourite: Favourite; readonly position: number };

export type SaveMyFavouriteResult =
  | { readonly ok: true; readonly favourites: FavouriteSlot[] }
  | { readonly ok: false; readonly errorCode: "invalid_input" | "save_failed" };

// Same shapes as the user_favourites checks (src/server/repos/onboarding.ts).
const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

function parseFavourite(value: unknown): Favourite | null {
  if (typeof value !== "object" || value === null) return null;
  const { dishId, customDishId } = value as { dishId?: unknown; customDishId?: unknown };
  if (typeof dishId === "string" && DISH_ID.test(dishId)) return { dishId };
  if (typeof customDishId === "string" && UUID.test(customDishId)) return { customDishId };
  return null;
}

/** The checked input, or null. */
export function parseSaveMyFavourite(raw: unknown): SaveMyFavouriteInput | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { action, favourite, position } = raw as { action?: unknown; favourite?: unknown; position?: unknown };
  const parsed = parseFavourite(favourite);
  if (!parsed) return null;
  if (action === "add" || action === "remove") return { action, favourite: parsed };
  if (action === "undo" && typeof position === "number" && Number.isInteger(position) && position >= 1 && position <= MAX_FAVOURITES) {
    return { action, favourite: parsed, position };
  }
  return null;
}

const keyOf = (f: Favourite) => ("dishId" in f ? `d:${f.dishId}` : `c:${f.customDishId.toLowerCase()}`);
const sourceOf = (f: Favourite) => ("dishId" in f ? "catalog" : "lookup");
const ordered = (rows: readonly FavouriteSlot[]) => [...rows].sort((a, b) => a.position - b.position);

/** The lowest position 1..MAX_FAVOURITES no row holds, or null when all are taken. */
function freePosition(rows: readonly FavouriteSlot[], preferred?: number): number | null {
  const taken = new Set(rows.map((r) => r.position));
  if (preferred !== undefined && !taken.has(preferred)) return preferred;
  for (let p = 1; p <= MAX_FAVOURITES; p += 1) if (!taken.has(p)) return p;
  return null;
}

/**
 * Saves one favourite change (AC-05-41, AC-05-42) and answers the stored list after it, in position order. Refused
 * with nothing written (`invalid_input`): a malformed request, a 4th favourite, a dish already a favourite, a dish no
 * user may see. A failed write answers `save_failed` (the screen reverts and shows its inline error).
 */
export async function saveMyFavourite(
  store: MyFavouritesStore,
  events: EventStore,
  userId: string,
  raw: unknown,
): Promise<SaveMyFavouriteResult> {
  const input = parseSaveMyFavourite(raw);
  if (!input) return { ok: false, errorCode: "invalid_input" };
  const key = keyOf(input.favourite);
  let after: FavouriteSlot[];
  try {
    const rows = await store.getFavouriteRows(userId);
    const held = rows.find((r) => keyOf(r.favourite) === key);
    if (input.action === "remove") {
      // Already gone (a double tap, or removed on another device): nothing to write.
      if (!held) return { ok: true, favourites: ordered(rows) };
      // Matched on the dish too: another device may have removed it and put another dish at that position since
      // the read. Nothing deleted means it is already gone, which is the outcome asked for: answered as the list read
      // without it (no second read; the screen picks up the other device's change on its next load). No event.
      if (!(await store.deleteFavouriteRow(userId, held.position, input.favourite))) {
        return { ok: true, favourites: ordered(rows.filter((r) => r !== held)) };
      }
      after = rows.filter((r) => r !== held);
    } else {
      // Never the same dish twice (AC-05-41). A repeated Undo of a favourite already back is answered as is.
      if (held) return input.action === "undo" ? { ok: true, favourites: ordered(rows) } : { ok: false, errorCode: "invalid_input" };
      const position = freePosition(rows, input.action === "undo" ? input.position : undefined);
      if (position === null) return { ok: false, errorCode: "invalid_input" };
      await store.insertFavouriteRow(userId, position, input.favourite);
      after = [...rows, { position, favourite: input.favourite }];
    }
  } catch (err) {
    if (err instanceof OnboardingInputError) return { ok: false, errorCode: "invalid_input" };
    console.error("the favourite was not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
  try {
    await logEvent(events, {
      userId,
      eventName: "favourites_changed",
      props: { action: input.action, source: sourceOf(input.favourite), n_favourites: after.length },
    });
  } catch (err) {
    console.error("favourites_changed was not recorded:", err instanceof Error ? err.message : err);
  }
  return { ok: true, favourites: ordered(after) };
}

/** One favourite as the Favourites screen and row show it: the onboarding step-2 row and its stored position. */
export type MyFavouriteRow = FavouriteCard & { readonly position: number };

export interface LoadMyFavouritesDeps {
  /** The user's `user_favourites` rows (getFavouriteRows). */
  slots(userId: string): Promise<FavouriteSlot[]>;
  /** The rows for these favourites, in order; null where the dish cannot be found (favouriteCards). */
  cards(userId: string, favourites: readonly Favourite[]): Promise<(FavouriteCard | null)[]>;
}

/**
 * The user's favourites in position order (gaps allowed), each named from `dishes` or the user's own `custom_dishes`
 * (AC-05-43). A favourite whose dish cannot be found is left out, so no row is ever nameless (allowed null rate 0).
 * Throws when a read fails: the screen shows its load error.
 */
export async function loadMyFavourites(deps: LoadMyFavouritesDeps, userId: string): Promise<MyFavouriteRow[]> {
  const slots = ordered(await deps.slots(userId));
  if (slots.length === 0) return [];
  const cards = await deps.cards(
    userId,
    slots.map((s) => s.favourite),
  );
  return slots.flatMap((slot, i) => {
    const card = cards[i];
    return card && card.name ? [{ ...card, position: slot.position }] : [];
  });
}
