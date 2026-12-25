// Candidate filters before scoring (AC-12-12), the salty block point (AC-12-14) and the bitter gate (AC-12-15).
//
// The dietary floor comes first and is not decided here: the caller passes the shared eligibility function (07),
// which also hides unknown composition. Every other filter only ever removes more dishes.
import { CEILING_DIMENSIONS, roundDim, TASTE_CONSTANTS as K } from "../config/taste-constants";
import { dishesOf } from "./score";
import { similarity } from "./similarity";
import type { FilterContext, FilterResult, TasteDish, TasteProfile } from "./types";

/** Bitter-led: bitter dim >= BITTER_LED_MIN, derived from the dim; no catalog flag (AC-12-15). */
export function isBitterLed(d: TasteDish): boolean {
  return d.dims.bitter >= K.BITTER_LED_MIN;
}

function requiredIngredients(d: TasteDish): string[] {
  const g = d.flavour_grammar;
  return [...g.base, ...g.body, ...g.accent].filter((i) => !i.optional).map((i) => i.ingredient);
}

/** True when x is above a learned ceiling; salty blocks only above its ceiling + SALTY_CEIL_MARGIN (AC-12-14). */
function aboveCeiling(x: TasteDish, p: TasteProfile): boolean {
  return CEILING_DIMENSIONS.some((k) => {
    const c = p.ceilings[k];
    if (!c) return false;
    const blockAbove = k === "salty" ? roundDim(c.value + K.SALTY_CEIL_MARGIN) : c.value;
    return x.dims[k] > blockAbove;
  });
}

/** Keep x, or drop it with the first reason that applies (dietary floor first). */
export function filterCandidate(x: TasteDish, p: TasteProfile, ctx: FilterContext): FilterResult {
  if (!ctx.isEligible(x)) return { keep: false, reason: "dietary" };

  const avoid = new Set(p.avoid_ingredients);
  if (requiredIngredients(x).some((i) => avoid.has(i))) return { keep: false, reason: "avoid_ingredient" };

  if (aboveCeiling(x, p)) return { keep: false, reason: "ceiling" };

  if (p.excluded.includes(x.version_id)) return { keep: false, reason: "excluded" };
  if (dishesOf(p.excluded, ctx.catalog).some((e) => similarity(x, e) >= K.TWIN_SIM)) {
    return { keep: false, reason: "excluded" };
  }

  // The answered clause is for new Swipe cards only (AC-12-12): Today's familiar slot may use Liked dishes.
  if (ctx.surface !== "today" && Object.hasOwn(p.answers, x.version_id)) return { keep: false, reason: "answered" };

  if (ctx.surface === "today" && isBitterLed(x)) {
    const answeredOne = dishesOf(Object.keys(p.answers), ctx.catalog).some(isBitterLed);
    if (!answeredOne) return { keep: false, reason: "bitter_gate" };
  }

  return { keep: true };
}
