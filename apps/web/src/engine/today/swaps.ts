// Swap options on Today cards (#45): "Swap for something" chips (docs/features/02-today.md AC-02-20, AC-02-22).
// Pure: no I/O, deterministic. The caller passes the board as shown (the `rankToday` result) and the same inputs.
//
// A chip shows only if an eligible, clearly different dish exists for it:
// 1. Eligibility first: every alternative passes the shared `eligible()` (rules, limits, custom dishes; AC-07-17)
//    and the hunger level's meal roles (mains only, plus snacks and small plates at Peckish; PRD §6.1).
// 2. Never the card's own concept, and never a concept already on the board.
// 3. "Clearly different" per kind (SWAP_CONSTANTS): Spicier / Milder move `chili_heat`, Lighter / Heartier move
//    `richness`, each by at least `minFlavourDelta`; Quicker (Cook at home only) needs both make times and saves at
//    least `minQuickerMin`; Veggie needs a dish that is vegetarian as served (status `compatible`); Something new
//    needs a dish from a region the user has not met (`isNewForYou`) and not the card's own region.
// 4. Taste of home (AC-02-22): on the card holding the guarantee, when no other home pick is on the board, only home
//    dishes are offered, so a swap never removes the last home pick. When another home pick exists, the guarantee
//    moves to it, and when that pick is in the other segment the result carries the toast text.
// The best alternative is the one with the highest score (no jitter), so a chip always leads to the same dish.
// Issue 286: the app passes `scores` (./slots.ts `swapScores`): only the dishes the taste model lets Today show
// (the same versions, roles and filters as buildToday, AC-12-12, AC-12-15, AC-12-24) are alternatives, ranked by
// the AC-12-13 score; on a Cook at home card a dish within the hunger level's time limit (AC-12-17) ranks first.
// With `familyOf` an alternative never repeats the family of a pick in another slot (AC-12-16, AC-12-23; Q4).
// Without `scores` the old taste fit ranks (kept for the old ranker's tests and the safety fixtures).
import { eligible, type EligibilityNote } from "../eligibility/eligibility";
import type { EngineConfig } from "../profile/config";
import { tasteFit } from "../profile/fit";
import type { ProfileSnapshot } from "../profile/types";
import type { Dish, UserRules } from "../types";
import {
  ALLOWED_ROLES,
  TODAY_CONSTANTS,
  homeMatcher,
  type Hunger,
  type Segment,
  type TodayPick,
  type TodayResult,
} from "./rank-today";
import { cookTimeLimit } from "./slots";
import { isNewForYou, type TasteHistory } from "./tags";

/** In the order the PRD lists them (AC-02-20); chips are shown in this order. */
export const SWAP_KINDS = ["spicier", "milder", "lighter", "heartier", "quicker", "veggie", "something_new"] as const;
export type SwapKind = (typeof SWAP_KINDS)[number];

export const SWAP_LABELS: Readonly<Record<SwapKind, string>> = {
  spicier: "Spicier",
  milder: "Milder",
  lighter: "Lighter",
  heartier: "Heartier",
  quicker: "Quicker",
  veggie: "Veggie",
  something_new: "Something new",
};

/**
 * HEURISTIC starting points, like the ranking constants; tune only on the development cohort (AC-11-28).
 * Changing one is an engine change: bump `engine_config.version`.
 */
export const SWAP_CONSTANTS = {
  maxChips: 4,
  /** A flavour swap must move the dimension by at least this much on the 0–1 scale. */
  minFlavourDelta: 0.15,
  /** Quicker must save at least this many minutes. */
  minQuickerMin: 10,
} as const;

export interface SwapContext {
  /** Every catalog row the app loaded (custom dishes may be included; eligible() drops them). */
  readonly catalog: readonly Dish[];
  readonly rules: UserRules;
  readonly profile: ProfileSnapshot | null;
  readonly hunger: Hunger;
  readonly config: EngineConfig;
  /** The board as shown: the original picks (swaps are one level deep from the original, AC-02-21). */
  readonly today: TodayResult;
  /** The user's homes and what they have eaten, loved and liked (Something new; home matching). */
  readonly history: TasteHistory;
  /**
   * Issue 286: dish id -> taste-model score (./slots.ts `swapScores`). When given, only these dishes are
   * alternatives and they rank by this score; `profile` and `config` are then not read.
   */
  readonly scores?: ReadonlyMap<string, number>;
  /**
   * Issue 286 (Q4, AC-12-16, AC-12-23): dish id -> family as buildToday reads it (./slots.ts `familyLookup`). When
   * given, an alternative never has the family of a pick shown in another slot.
   */
  readonly familyOf?: (dishId: string) => string | undefined;
}

export interface CardRef {
  readonly segment: Segment;
  readonly index: number;
}

export interface SwapOption {
  readonly kind: SwapKind;
  readonly label: string;
  readonly dish: Dish;
  /** Card notes from eligible(), e.g. "Ask for it without the meat." */
  readonly notes: readonly EligibilityNote[];
  /** The alternative is itself a Taste of home dish (carries the tag). */
  readonly isHomePick: boolean;
  /** Where the Taste of home guarantee sits after this swap; null when none is claimed. */
  readonly homeSlot: TodayResult["homeSlot"];
  /** "Your taste of home pick is now in …" when the guarantee moves to the other segment, else null. */
  readonly toast: string | null;
}

const SEGMENT_NAMES: Readonly<Record<Segment, string>> = { cook: "Cook at home", eat: "Eat out" };

/** The toast shown when a swap moves the Taste of home guarantee to the other segment (AC-02-22). */
export function homeMoveToast(segment: Segment): string {
  return `Your taste of home pick is now in ${SEGMENT_NAMES[segment]}.`;
}

const EPS = 1e-9;
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const regionKey = (r: string | null | undefined) => (r ?? "").trim().toLowerCase();

/** Can this kind of swap apply to this card at all? */
function applies(kind: SwapKind, pick: TodayPick, ctx: SwapContext): boolean {
  if (kind === "quicker") return pick.segment === "cook" && num(pick.dish.makeTimeMin);
  if (kind === "veggie") {
    // Hidden when the dish is already vegetarian, or when every dish the user sees is (Vegetarian / Vegan rule).
    const followsVeg = ctx.rules.dietary.includes("vegetarian") || ctx.rules.dietary.includes("vegan");
    return pick.dish.dietary.vegetarian !== "compatible" && !followsVeg;
  }
  return true;
}

/** Is `alt` clearly different from `dish` in the direction of `kind`? */
function differs(kind: SwapKind, dish: Dish, alt: Dish, history: TasteHistory): boolean {
  const D = SWAP_CONSTANTS.minFlavourDelta - EPS;
  const step = (dim: "chili_heat" | "richness", sign: 1 | -1) => {
    const a = dish.flavour[dim];
    const b = alt.flavour[dim];
    return num(a) && num(b) && sign * (b - a) >= D;
  };
  switch (kind) {
    case "spicier":
      return step("chili_heat", 1);
    case "milder":
      return step("chili_heat", -1);
    case "lighter":
      return step("richness", -1);
    case "heartier":
      return step("richness", 1);
    case "quicker":
      return (
        num(dish.makeTimeMin) && num(alt.makeTimeMin) && dish.makeTimeMin - alt.makeTimeMin >= SWAP_CONSTANTS.minQuickerMin
      );
    case "veggie":
      return alt.dietary.vegetarian === "compatible";
    case "something_new":
      return regionKey(alt.region) !== regionKey(dish.region) && isNewForYou(alt, history);
  }
}

/** Another home pick on the board (same segment first, so the guarantee moves as little as possible). */
function otherHomePick(today: TodayResult, card: CardRef): CardRef | null {
  const order: Segment[] = card.segment === "cook" ? ["cook", "eat"] : ["eat", "cook"];
  for (const segment of order) {
    const index = today[segment].findIndex(
      (p, i) => p.isHomePick && !(segment === card.segment && i === card.index),
    );
    if (index >= 0) return { segment, index };
  }
  return null;
}

/** The best alternative for one swap kind on one card, or null when the chip must not show (AC-02-20). */
export function swapOptions(card: CardRef, kind: SwapKind, ctx: SwapContext): SwapOption | null {
  const { today, catalog, rules, profile, config, history, scores } = ctx;
  const pick = today[card.segment]?.[card.index];
  if (!pick || !applies(kind, pick, ctx)) return null;

  const roles = ALLOWED_ROLES[ctx.hunger] ?? ALLOWED_ROLES.hungry;
  const hasHome = history.homes.length > 0;
  const isHome = hasHome ? homeMatcher(history.homes, catalog) : () => false;
  const onBoard = new Set([...today.cook, ...today.eat].map((p) => p.dish.conceptId));
  // Families of the picks in the other slots (Q4): a swap keeps the board's families distinct, as buildToday does.
  const familyOf = ctx.familyOf;
  const otherFamilies = new Set<string>();
  if (familyOf) {
    for (const segment of ["cook", "eat"] as const) {
      today[segment].forEach((p, index) => {
        const family = segment === card.segment && index === card.index ? undefined : familyOf(p.dish.dishId);
        if (family !== undefined) otherFamilies.add(family);
      });
    }
  }

  const slot = today.homeSlot;
  const holdsGuarantee = slot !== null && slot.segment === card.segment && slot.index === card.index;
  const fallbackHome = holdsGuarantee ? otherHomePick(today, card) : null;
  const mustBeHome = holdsGuarantee && fallbackHome === null;

  const C = TODAY_CONSTANTS;
  const timeLimit = C.cookTimeLimitMin[ctx.hunger];
  // Higher first: within the Cook at home time limit (taste-model path), then score, then the smaller dish id.
  let best: { dish: Dish; notes: readonly EligibilityNote[]; inTime: boolean; score: number } | null = null;
  for (const alt of catalog) {
    if (onBoard.has(alt.conceptId) || !roles.has(alt.mealRole)) continue;
    const altFamily = familyOf?.(alt.dishId);
    if (altFamily !== undefined && otherFamilies.has(altFamily)) continue;
    if (!differs(kind, pick.dish, alt, history)) continue;
    if (mustBeHome && !isHome(alt)) continue;
    const modelScore = scores?.get(alt.dishId);
    if (scores && modelScore === undefined) continue;
    const verdict = eligible(alt, rules);
    if (!verdict.ok) continue;
    let inTime = true;
    let score: number;
    if (modelScore !== undefined) {
      inTime = !(card.segment === "cook" && num(alt.makeTimeMin) && alt.makeTimeMin > cookTimeLimit(ctx.hunger));
      score = modelScore;
    } else {
      score = profile ? (tasteFit(profile, alt.flavour, config) ?? C.neutralFit) : C.neutralFit;
      if (card.segment === "cook" && num(alt.makeTimeMin) && alt.makeTimeMin > timeLimit) score -= C.overTimePenalty;
    }
    const better =
      !best ||
      (inTime !== best.inTime
        ? inTime
        : score > best.score || (score === best.score && alt.dishId < best.dish.dishId));
    if (better) best = { dish: alt, notes: verdict.notes, inTime, score };
  }
  if (!best) return null;

  const isHomePick = hasHome && isHome(best.dish);
  const homeSlot = holdsGuarantee && !isHomePick ? fallbackHome : slot;
  const toast = slot && homeSlot && homeSlot.segment !== slot.segment ? homeMoveToast(homeSlot.segment) : null;
  return { kind, label: SWAP_LABELS[kind], dish: best.dish, notes: best.notes, isHomePick, homeSlot, toast };
}

/**
 * The chips for one card: at most `maxChips`, in SWAP_KINDS order. Of each opposite pair (Spicier / Milder,
 * Lighter / Heartier) one chip shows: the direction with more room on the 0–1 scale, or the other one when the
 * first has no dish.
 */
export function swapChips(card: CardRef, ctx: SwapContext): SwapOption[] {
  const pick = ctx.today[card.segment]?.[card.index];
  if (!pick) return [];
  const option = (kind: SwapKind) => swapOptions(card, kind, ctx);
  const pair = (up: SwapKind, down: SwapKind, value: number) => {
    const [first, second] = num(value) && value >= 0.5 ? [down, up] : [up, down];
    return option(first) ?? option(second);
  };
  const chips = [
    pair("spicier", "milder", pick.dish.flavour.chili_heat),
    pair("heartier", "lighter", pick.dish.flavour.richness),
    option("quicker"),
    option("veggie"),
    option("something_new"),
  ].filter((o): o is SwapOption => o !== null);
  chips.sort((a, b) => SWAP_KINDS.indexOf(a.kind) - SWAP_KINDS.indexOf(b.kind));
  return chips.slice(0, SWAP_CONSTANTS.maxChips);
}
