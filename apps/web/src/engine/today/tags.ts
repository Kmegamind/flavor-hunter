// Context tags on Today cards (#45). A card shows at most one tag, by priority:
// Taste of home → You loved this → New for you (docs/features/02-today.md AC-02-14).
//
// - Taste of home: the pick is a home pick from rankToday (`isHomePick`); never shown when no home is set (AC-02-13).
// - You loved this: the user loved this dish, or another variant of the same concept, in the ledger.
// - New for you: the dish's cuisine region is one the user has not eaten, loved, liked or set as home (AC-02-17).
//   A dish with no region never gets it: the engine does not claim newness it cannot check.
//
// Pure: the caller loads the user's history (meal logs, loved and liked dishes, homes) and passes dishes, so
// custom dishes count too (their region comes from the AI lookup).
import type { Dish } from "../types";
import type { TodayHome, TodayPick } from "./rank-today";

export const CONTEXT_TAGS = ["taste_of_home", "you_loved_this", "new_for_you"] as const;
export type ContextTag = (typeof CONTEXT_TAGS)[number];

export const CONTEXT_TAG_LABELS: Readonly<Record<ContextTag, string>> = {
  taste_of_home: "Taste of home",
  you_loved_this: "You loved this",
  new_for_you: "New for you",
};

/** What the user has already met. Undone signals and undone meal logs must be left out by the caller. */
export interface TasteHistory {
  readonly homes: readonly TodayHome[];
  /** Dishes from the user's meal logs (Eat this). */
  readonly eaten: readonly Dish[];
  /** Dishes the user loved (Loved it, onboarding favourites). */
  readonly loved: readonly Dish[];
  /** Dishes the user liked (Want to try, It was fine, swipe right). */
  readonly liked: readonly Dish[];
}

const normalise = (region: string | null | undefined): string => (region ?? "").trim().toLowerCase();

/** Regions and countries the user has met; a dish from any of them is not new. */
function seen(history: TasteHistory): { regions: Set<string>; countries: Set<string> } {
  const regions = new Set<string>();
  for (const d of [...history.eaten, ...history.loved, ...history.liked]) regions.add(normalise(d.region));
  const countries = new Set<string>();
  for (const h of history.homes) {
    countries.add(h.countryCode);
    if (h.cuisineRegion) regions.add(normalise(h.cuisineRegion));
  }
  regions.delete("");
  return { regions, countries };
}

/** True when the dish's cuisine region is one the user has not eaten, loved, liked or set as home (AC-02-17). */
export function isNewForYou(dish: Dish, history: TasteHistory): boolean {
  const region = normalise(dish.region);
  if (region === "") return false;
  const { regions, countries } = seen(history);
  if (dish.countryCode !== null && countries.has(dish.countryCode)) return false;
  return !regions.has(region);
}

/** The one context tag for a card, or null (AC-02-14). */
export function contextTag(pick: TodayPick, history: TasteHistory): ContextTag | null {
  if (pick.isHomePick) return "taste_of_home";
  if (history.loved.some((d) => d.conceptId === pick.dish.conceptId)) return "you_loved_this";
  if (isNewForYou(pick.dish, history)) return "new_for_you";
  return null;
}
