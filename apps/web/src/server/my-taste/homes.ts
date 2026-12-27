import "server-only";

import type { MyTastePlace } from "../../features/my-taste/model";
import { logEvent, type EventStore } from "../events/log-event";
import type { OnboardingStore } from "../onboarding/flow";
import type { PlaceIndex } from "../places/places";
import { OnboardingInputError } from "../repos/onboarding";
import { placeHitOf } from "../search/places";

/**
 * Editing home countries from My Taste (issue 288; docs/features/05-my-taste.md AC-05-32 to AC-05-35, AC-05-38).
 *
 * Every add, remove, Undo or reorder sends the whole new order, which is stored at once in `user_homes` only, as
 * `position` 1..n (AC-05-34, AC-05-35; 12 AC-12-01), through the same repository as onboarding step 1. Nothing else is
 * written: no answer, list row, signal, favourite, meal, stamp or snapshot (AC-05-37). The next picks build and Swipe
 * batch read the new homes (AC-05-37). `homes_changed` logs the action and the number of homes after it, never a
 * place code (05 Analytics); a lost event never fails the save. Row level security keeps every read and write to the
 * caller's own rows (AC-05-38, 09 AC-09-07).
 */

export const HOME_ACTIONS = ["add", "remove", "undo", "reorder"] as const;
export type HomeAction = (typeof HOME_ACTIONS)[number];

export interface SaveMyHomesInput {
  readonly homes: string[];
  readonly action: HomeAction;
}

export type SaveMyHomesResult =
  | { readonly ok: true; readonly homes: string[] }
  | { readonly ok: false; readonly errorCode: "invalid_input" | "save_failed" };

/** user_homes only (AC-05-35). */
export type MyHomesStore = Pick<OnboardingStore, "getHomes" | "saveHomes">;

const PLACE_CODE = /^[A-Z]{2}$/;

/** The input's shape only: distinct ISO alpha-2 codes and a known action (AC-05-32: never twice). */
function parseShape(raw: unknown): SaveMyHomesInput | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { homes, action } = raw as { homes?: unknown; action?: unknown };
  if (!Array.isArray(homes) || !homes.every((c): c is string => typeof c === "string" && PLACE_CODE.test(c))) {
    return null;
  }
  if (new Set(homes).size !== homes.length) return null;
  if (typeof action !== "string" || !(HOME_ACTIONS as readonly string[]).includes(action)) return null;
  return { homes: [...homes], action: action as HomeAction };
}

/** True when every code is a place in the places table (AC-05-32, AC-05-35: a code the table lacks is refused). */
function allKnown(homes: readonly string[], places: PlaceIndex): boolean {
  return homes.every((code) => places.byCode.has(code));
}

/**
 * The checked input, or null: a list of distinct ISO alpha-2 codes, each in the places table, and a known action
 * (AC-05-32: never twice; AC-05-35: only places the table has).
 */
export function parseSaveMyHomes(raw: unknown, places: PlaceIndex): SaveMyHomesInput | null {
  const input = parseShape(raw);
  return input && allKnown(input.homes, places) ? input : null;
}

/**
 * Saves one home change (AC-05-32 to AC-05-35). `places` reads the places table; every code must be in it. It is
 * typed optional only so callers written before round 2 still compile (tests/db, see impl.md "Test change request");
 * without it the save fails closed and stores nothing.
 */
export async function saveMyHomes(
  store: MyHomesStore,
  events: EventStore,
  userId: string,
  raw: unknown,
  places?: () => Promise<PlaceIndex>,
): Promise<SaveMyHomesResult> {
  const input = parseShape(raw);
  if (!input) return { ok: false, errorCode: "invalid_input" };
  let index: PlaceIndex;
  try {
    if (!places) throw new Error("no places reader");
    index = await places();
  } catch (err) {
    // Fail closed: without the places table no code can be checked, so nothing is stored.
    console.error("homes were not saved, places unreadable:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
  if (!allKnown(input.homes, index)) return { ok: false, errorCode: "invalid_input" };
  try {
    await store.saveHomes(userId, input.homes);
  } catch (err) {
    if (err instanceof OnboardingInputError) return { ok: false, errorCode: "invalid_input" };
    console.error("homes were not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
  try {
    await logEvent(events, {
      userId,
      eventName: "homes_changed",
      props: { action: input.action, n_homes: input.homes.length },
    });
  } catch (err) {
    console.error("homes_changed was not recorded:", err instanceof Error ? err.message : err);
  }
  return { ok: true, homes: input.homes };
}

/** One home as the Home screen shows it: the places table's name and flag, and its stored position (AC-05-38). */
export interface MyHomeRow extends MyTastePlace {
  readonly position: number;
}

export interface LoadMyHomesDeps {
  /** ISO codes of the user's homes, in position order (user_homes). */
  homes(userId: string): Promise<string[]>;
  places(): Promise<PlaceIndex>;
}

/**
 * The user's homes in stored order with positions 1..n, named and marked from the places table only (AC-05-38,
 * 06 AC-06-12). A code the places table lacks is left out, so no row is ever nameless; the flag may be null (the
 * screen then shows the neutral location mark).
 */
export async function loadMyHomes(deps: LoadMyHomesDeps, userId: string): Promise<MyHomeRow[]> {
  const [codes, places] = await Promise.all([deps.homes(userId), deps.places()]);
  return codes
    .flatMap((code) => {
      const row = places.byCode.get(code);
      return row && row.display_name ? [placeHitOf(row)] : [];
    })
    .map((p, i) => ({ ...p, position: i + 1 }));
}
