// "Why this" template reasons and reason facts (#83): docs/features/02-today.md AC-02-18, AC-02-19;
// 08-ai.md AC-08-11, AC-08-13.
//
// The template shows on every card at once: "{texture/technique} from {place}. Picked because you like {flavor}."
// The facts behind it are words, never numbers (PRD rule 3: taste numbers stay on the server), so the server can
// send them with each pick and the card can build the sentence with the place name it already shows (AC-06-12).
// A user with nothing beyond onboarding gets "We're still learning your taste" instead of a lean the data does not
// support (AC-08-13). The same facts feed the AI prompt, with `reasonLink` as the one concrete history item.
//
// Pure: the caller passes the dish, the user's profile and history.
import type { ProfileSnapshot } from "../profile/types";
import type { TasteHistory } from "../today/tags";
import type { Dish, FlavourDimension } from "../types";

/** Food-writer words for a flavor the user leans toward (US spelling, owner 2026-12-19). */
export const FLAVOR_WORDS: Readonly<Partial<Record<FlavourDimension, string>>> = {
  sweet: "a little sweetness",
  salty: "a salty edge",
  sour_citrus: "bright citrus",
  sour_ferment: "tangy, pickled flavors",
  umami: "deep savory flavors",
  richness: "rich food",
  chili_heat: "chili heat",
  warm_earthy_spice: "warm spices",
  herbaceous_green: "fresh herbs",
  allium_pungent: "garlic and onion",
  funky_ferment: "funky, fermented flavors",
};

/** Texture words, each with how strongly the dish must show it (0-1 scale). Hardness counts inverted: tender. */
export const TEXTURE_WORDS = {
  fracturability: "crisp",
  elasticity: "springy",
  adhesiveness_viscosity: "silky",
  hardness: "tender",
} as const;

/** A dish value at or above this is "clearly" that texture; tender needs hardness at or below 1 - this. */
export const TEXTURE_MIN = 0.65;
/** Both the user's sweet spot and the dish must reach this for "Picked because you like {flavor}". */
export const LEAN_MIN = 0.6;

export interface ReasonInput {
  readonly profile: ProfileSnapshot | null;
  /** Undone signals and meals left out by the caller (see TasteHistory). */
  readonly history: TasteHistory;
  /** Catalog dish ids of the onboarding favourites. */
  readonly favourites: readonly string[];
  /** Whether the user has applied at least one Swipe batch. */
  readonly afterFirstBatch: boolean;
}

/** What the template needs: words only. */
export interface ReasonFacts {
  readonly texture: string | null;
  /** The most prominent main ingredient, lower case. */
  readonly ingredient: string | null;
  /** A flavor the user leans toward that the dish carries; null when none, or while still learning. */
  readonly flavor: string | null;
  /** True when the user has no signals beyond onboarding (AC-08-13). */
  readonly stillLearning: boolean;
}

/** One concrete thing from the user's history the AI reason links to (AC-08-11). */
export type ReasonLink =
  | { readonly kind: "loved" | "favourite"; readonly dishName: string }
  | { readonly kind: "home"; readonly countryCode: string }
  | { readonly kind: "flavor"; readonly flavor: string };

export const STILL_LEARNING = "We're still learning your taste.";

/** No signal beyond onboarding: nothing eaten or liked, nothing loved but the favourites, no Swipe batch applied. */
export function isStillLearning(input: ReasonInput): boolean {
  const favourites = new Set(input.favourites);
  return (
    !input.afterFirstBatch &&
    input.history.eaten.length === 0 &&
    input.history.liked.length === 0 &&
    input.history.loved.every((d) => favourites.has(d.dishId))
  );
}

function texture(dish: Dish): string | null {
  let best: { word: string; strength: number } | null = null;
  for (const [dim, word] of Object.entries(TEXTURE_WORDS) as [FlavourDimension, string][]) {
    const value = dish.flavour[dim];
    if (typeof value !== "number") continue;
    const strength = dim === "hardness" ? 1 - value : value;
    if (strength >= TEXTURE_MIN && (!best || strength > best.strength)) best = { word, strength };
  }
  return best?.word ?? null;
}

function mainIngredient(dish: Dish): string | null {
  const grammar = dish.flavourGrammar;
  for (const tier of [grammar.body, grammar.base]) {
    const top = [...tier].sort((a, b) => b.prominence - a.prominence)[0];
    if (top && top.ingredient.trim()) return top.ingredient.trim().toLowerCase();
  }
  return null;
}

function lean(dish: Dish, profile: ProfileSnapshot | null): string | null {
  if (!profile) return null;
  let best: { word: string; strength: number } | null = null;
  for (const dim of profile.weightedDimensions) {
    const word = FLAVOR_WORDS[dim];
    const user = profile.dimensions[dim]?.sweetSpot;
    const value = dish.flavour[dim];
    if (!word || typeof user !== "number" || typeof value !== "number") continue;
    const strength = Math.min(user, value);
    if (strength >= LEAN_MIN && (!best || strength > best.strength)) best = { word, strength };
  }
  return best?.word ?? null;
}

export function reasonFacts(dish: Dish, input: ReasonInput): ReasonFacts {
  const stillLearning = isStillLearning(input);
  return {
    texture: texture(dish),
    ingredient: mainIngredient(dish),
    flavor: stillLearning ? null : lean(dish, input.profile),
    stillLearning,
  };
}

/**
 * The one history item an AI reason may link to, in priority order: the dish itself loved, home, a favourite or
 * loved dish from the same cuisine region, a flavor lean. Null when the data supports none (AC-08-13). A user still
 * learning gets no flavor link: their profile is mostly region priors, not their own signals.
 */
export function reasonLink(dish: Dish, input: ReasonInput): ReasonLink | null {
  const favourites = new Set(input.favourites);
  const kind = (d: Dish) => (favourites.has(d.dishId) ? "favourite" : "loved");
  const self = input.history.loved.find((d) => d.dishId === dish.dishId || d.conceptId === dish.conceptId);
  if (self) return { kind: kind(self), dishName: self.canonicalName };
  if (dish.countryCode && input.history.homes.some((h) => h.countryCode === dish.countryCode)) {
    return { kind: "home", countryCode: dish.countryCode };
  }
  const region = dish.region.trim().toLowerCase();
  const sameRegion = region ? input.history.loved.find((d) => d.region.trim().toLowerCase() === region) : undefined;
  if (sameRegion) return { kind: kind(sameRegion), dishName: sameRegion.canonicalName };
  if (isStillLearning(input)) return null;
  const flavor = lean(dish, input.profile);
  return flavor ? { kind: "flavor", flavor } : null;
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The template reason for a card (AC-02-18); `place` is the name the card shows (places table or region). */
export function templateReason(facts: ReasonFacts, place: string): string {
  let lead: string;
  if (facts.ingredient) lead = capitalise([facts.texture, facts.ingredient].filter(Boolean).join(" "));
  else if (facts.texture) lead = `Something ${facts.texture}`;
  else lead = "A dish";
  const second = !facts.stillLearning && facts.flavor ? `Picked because you like ${facts.flavor}.` : STILL_LEARNING;
  return `${lead} from ${place}. ${second}`;
}
