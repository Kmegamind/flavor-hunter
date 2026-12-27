import "server-only";

import type { ProfileSignal, SignalSource } from "../../engine/profile/types";
import { dishTileHue } from "../../features/onboarding/favourites/card";
import {
  LEDGER_LISTS,
  type LedgerCounts,
  type LedgerList,
  type LedgerRowView,
  type LedgerSource,
} from "../../features/ledger/model";
import type { SwipeDeckCard } from "../../features/swipe/stack/types";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import { listsOf } from "../feedback/answer";
import type { PlaceIndex } from "../places/places";
import { placeHitOf } from "../search/places";
import { swipeDeck } from "../swipe/cards";

/**
 * The ledger on the server (issue #90; docs/features/05-my-taste.md AC-05-17, AC-05-18, AC-05-22): the counts on My
 * Taste and the rows of one list, newest first.
 *
 * Since issue 253 which dish is on which list comes from `deps.lists`: myDishes (./my-dishes.ts) over the same taste
 * rows Swipe and Today replay, through the one AC-11-48 reader (Liked, Want to eat, Not for me; the star on Liked).
 * Without `lists` (the issue 90 and 103 unit tests) the standing signals are read through `listsOf`. This module adds
 * what the screens need on top: the dish's name and place, and the action card.
 *
 * Lists are history, like Passport stamps: rows are not re-filtered by the user's current rules. The row actions that
 * eat or cook a dish (issue 103: Cook and the detail sheet on Loved, Eat this on Want to try) need the row's `card`,
 * which only a dish getEligibleDishes(userId, "eat_this") hands out gets; a dish that no longer fits the user's rules
 * keeps its row with Remove only. Not for me rows never get a card (their only action is Undo).
 * A dish id the catalog no longer has is left out of both the rows and the counts, so the two always agree.
 *
 * Events (through logEvent; a lost event never fails the screen): `ledger_list_opened` with `list`.
 */

/** A catalog dish as a list row needs it. */
export interface LedgerDish {
  readonly name: string;
  readonly countryCode: string | null;
  readonly region: string;
  /** `dishes.region_tile_hue` (AC-11-41): the row tile's hue; null or absent without one (the row hashes the place). */
  readonly regionTileHue?: number | null;
}

export interface LedgerDeps {
  /**
   * The My dishes lists (issue 253: myDishes over the user's taste rows, ./my-dishes.ts, the one AC-11-48 reader).
   * When given, the lists come only from here.
   */
  lists?(userId: string): Promise<Readonly<Record<LedgerList, readonly LedgerEntry[]>>>;
  /**
   * Before issue 253: the user's standing signals, read through `ledgerEntries` when `lists` is not given (kept for
   * the issue 90 and 103 unit tests; the app passes `lists`).
   */
  signals?(userId: string): Promise<readonly ProfileSignal[]>;
  /** These catalog dishes; ids the catalog lacks are left out. */
  dishes(dishIds: readonly string[]): Promise<ReadonlyMap<string, LedgerDish>>;
  places(): Promise<PlaceIndex>;
  /** For the row cards of Loved and Want to try (getEligibleDishes on the `eat_this` surface). */
  eligibility: EligibilityDeps;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

export interface LedgerEntry {
  readonly dishId: string;
  readonly at: string;
  readonly source: LedgerSource;
  /** The star on Liked (Crave); only set on `lists` entries. */
  readonly crave?: boolean;
  /** An onboarding favourite on Liked, display only (AC-05-17); only set on `lists` entries. */
  readonly favourite?: boolean;
}

/** The three lists for a user: from `lists` when given, else from the standing signals (pre-253 reading). */
export async function ledgerLists(deps: Pick<LedgerDeps, "lists" | "signals">, userId: string): Promise<Readonly<Record<LedgerList, readonly LedgerEntry[]>>> {
  if (deps.lists) return deps.lists(userId);
  if (!deps.signals) throw new Error("ledger deps need lists or signals");
  return ledgerEntries(await deps.signals(userId));
}

const SOURCE_OF: Readonly<Record<SignalSource, LedgerSource>> = {
  swipe: "swipe",
  card: "today",
  feedback: "feedback",
};

/** Which standing signals put a dish on each list (the same tests as listsOf). */
const QUALIFIES: Readonly<Record<LedgerList, (s: ProfileSignal) => boolean>> = {
  loved: (s) => s.kind === "positive" && s.source === "feedback",
  want_to_try: (s) => s.kind === "positive" && s.source !== "feedback",
  not_for_me: (s) => s.kind === "negative",
};

const newestFirst = (a: LedgerEntry, b: LedgerEntry) =>
  a.at < b.at ? 1 : a.at > b.at ? -1 : a.dishId < b.dishId ? -1 : a.dishId > b.dishId ? 1 : 0;

/** Pure: the three lists from the user's signals, each newest first, with each row's date and source. */
export function ledgerEntries(signals: readonly ProfileSignal[]): Record<LedgerList, LedgerEntry[]> {
  const live = signals.filter((s) => s.undoneAt === null);
  const { loved, wantToTry, notForMe } = listsOf(live);
  const members: Record<LedgerList, readonly string[]> = { loved, want_to_try: wantToTry, not_for_me: notForMe };

  const entries = (list: LedgerList): LedgerEntry[] =>
    members[list]
      .map((dishId) => {
        const newest = live
          .filter((s) => s.dishId === dishId && QUALIFIES[list](s))
          .reduce((a, b) => (b.createdAt > a.createdAt || (b.createdAt === a.createdAt && b.id > a.id) ? b : a));
        return { dishId, at: newest.createdAt, source: SOURCE_OF[newest.source] };
      })
      .sort(newestFirst);

  return Object.fromEntries(LEDGER_LISTS.map((l) => [l, entries(l)])) as Record<LedgerList, LedgerEntry[]>;
}

async function catalogEntries(deps: LedgerDeps, userId: string, lists: readonly LedgerList[]) {
  const all = await ledgerLists(deps, userId);
  const ids = [...new Set(lists.flatMap((l) => all[l].map((e) => e.dishId)))];
  const dishes = ids.length > 0 ? await deps.dishes(ids) : new Map<string, LedgerDish>();
  const inCatalog = (l: LedgerList) => all[l].filter((e) => dishes.has(e.dishId));
  return { inCatalog, dishes };
}

/** The number of rows each list shows (AC-05-17). */
export async function loadLedgerCounts(deps: LedgerDeps, userId: string): Promise<LedgerCounts> {
  const { inCatalog } = await catalogEntries(deps, userId, LEDGER_LISTS);
  return Object.fromEntries(LEDGER_LISTS.map((l) => [l, inCatalog(l).length])) as unknown as LedgerCounts;
}

/**
 * The action cards of these dishes, by dish id: only dishes eligible for the user now. Fails closed: when the eligible
 * dishes cannot be read, no row gets a card (the rows still show, with Remove only).
 */
async function actionCards(
  deps: LedgerDeps,
  userId: string,
  dishIds: readonly string[],
  places: PlaceIndex,
): Promise<ReadonlyMap<string, SwipeDeckCard>> {
  try {
    const eligible = await getEligibleDishes(userId, "eat_this", deps.eligibility);
    const cards = dishIds.map((dishId, i) => ({ position: i + 1, dishId, mealRole: null, action: null }));
    return new Map(swipeDeck(cards, eligible, places).map((c) => [c.dishId, c]));
  } catch (err) {
    console.error("ledger row actions unavailable:", err instanceof Error ? err.message : err);
    return new Map();
  }
}

/** The rows of one list, newest first (AC-05-17, AC-05-18), with the action card of each eligible dish (issue 103). */
export async function loadLedgerList(deps: LedgerDeps, userId: string, list: LedgerList): Promise<LedgerRowView[]> {
  const { inCatalog, dishes } = await catalogEntries(deps, userId, [list]);
  const entries = inCatalog(list);
  if (entries.length === 0) return [];
  const places = await deps.places();
  const cards =
    list === "not_for_me"
      ? new Map<string, SwipeDeckCard>()
      : await actionCards(
          deps,
          userId,
          entries.map((e) => e.dishId),
          places,
        );
  return entries.map((e) => {
    const dish = dishes.get(e.dishId)!;
    const row = dish.countryCode ? places.byCode.get(dish.countryCode) : undefined;
    const hit = row ? placeHitOf(row) : null;
    return {
      dishId: e.dishId,
      name: dish.name,
      place: hit ? { name: hit.displayName, flag: hit.flag } : { name: dish.region, flag: null },
      // The cuisine region's hue (AC-11-41), else the per-place hash.
      tileHue: dishTileHue(dish.regionTileHue, dish.countryCode, dish.name),
      at: e.at,
      source: e.source,
      crave: list === "loved" && !e.favourite && (e.crave ?? true),
      favourite: list === "loved" && e.favourite === true,
      card: cards.get(e.dishId) ?? null,
    };
  });
}

/** Log `ledger_list_opened`; a lost event never fails the screen. */
export async function openLedgerList(deps: LedgerDeps, userId: string, list: LedgerList): Promise<void> {
  try {
    await deps.logEvent(userId, "ledger_list_opened", { list });
  } catch (err) {
    console.error("ledger_list_opened event failed", err instanceof Error ? err.name : "unknown");
  }
}
