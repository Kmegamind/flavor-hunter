// Event rules (AC-12-04 to AC-12-08), the ceiling lift (AC-12-22), replay and undo (PRD rule 4).
//
// The profile is derived by replaying the user's live answers in order (AC-12-08): a later answer, list move or
// "Not the version I know" on a dish that gives a different answer replaces its earlier answer, whose taste effects
// (anchor, ceiling steps, chips) are gone; only its eaten signal stays. The same answer given again adds to it (a
// second Wouldn't order with another chip keeps the first chip). So when a dish that lifted a ceiling is later moved
// to Wouldn't order or No impression, or the answer is undone, the lift is gone (AC-12-22). `replay` is the exact
// path and never throws on stored data; `applyAnswer` on a profile alone does the same where the stored state
// allows it (see "Known issues" in impl.md) and throws on invalid input.
import { CEILING_DIMENSIONS, roundDim, TASTE_CONSTANTS as K } from "../config/taste-constants";
import type { FlavourDimension } from "../types";
import { adjustFamiliarity } from "./familiarity";
import { versionRow } from "./profile";
import type {
  Ceiling,
  Chip,
  ListAnswer,
  MoveTarget,
  TasteCatalog,
  TasteDish,
  TasteEvent,
  TasteProfile,
} from "./types";

/** The dim each named dim chip sets a ceiling on (AC-12-05). Any other dim chip is `{ kind: "too_much", dim }`. */
export const DIM_CHIPS = Object.freeze({
  too_spicy: "chili_heat",
  too_sweet: "sweet",
} as const satisfies Record<string, FlavourDimension>);

const CEILING_DIMS: ReadonlySet<FlavourDimension> = new Set(CEILING_DIMENSIONS);

/** Internal: an earlier answer that a later one replaced keeps only its eaten signal. */
type EatenOnly = { readonly kind: "eaten_only"; readonly version_id: string };
type InternalEvent = TasteEvent | EatenOnly;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

// ---- ceilings: a chain of steps, so one dish's step can be taken out again ----

/** A dim chip: new ceiling = min(existing, d[k] - CEIL_MARGIN); a chip never raises one (AC-12-05). */
function chipStep(cur: Ceiling | null, value: number, setBy: string): Ceiling | null {
  if (cur && value >= cur.value) return cur;
  return { value, set_by: setBy, rule: "chip", prev: cur };
}

/** A loved dish above the ceiling raises it to d[k]; never removes it (AC-12-22). */
function liftStep(cur: Ceiling | null, value: number, setBy: string): Ceiling | null {
  if (!cur || value <= cur.value) return cur;
  return { value, set_by: setBy, rule: "lift", prev: cur };
}

/** The ceiling rebuilt without the steps of dish `id`. */
function withoutDish(c: Ceiling, id: string): Ceiling | null {
  const steps: Ceiling[] = [];
  for (let s: Ceiling | null = c; s; s = s.prev) steps.unshift(s);
  let cur: Ceiling | null = null;
  for (const s of steps) {
    if (s.set_by === id) continue;
    cur = s.rule === "chip" ? chipStep(cur, s.value, s.set_by) : liftStep(cur, s.value, s.set_by);
  }
  return cur;
}

function setCeiling(ceilings: Mutable<TasteProfile["ceilings"]>, k: FlavourDimension, c: Ceiling | null): void {
  if (c) ceilings[k] = c;
  else delete ceilings[k];
}

// ---- rules ----

function copy(p: TasteProfile): Mutable<TasteProfile> {
  return { ...p, ceilings: { ...p.ceilings } };
}

/** Takes out every taste effect of an earlier answer on d (AC-12-08: the old answer is replaced). */
function clearAnswer(p: Mutable<TasteProfile>, d: TasteDish): void {
  const id = d.version_id;
  p.anchors = p.anchors.filter((a) => a.version_id !== id);
  if (Object.hasOwn(p.answers, id)) {
    const answers = { ...p.answers };
    delete answers[id];
    p.answers = answers;
  }
  p.downranked = p.downranked.filter((x) => x !== id);
  p.excluded = p.excluded.filter((x) => x !== id);
  const ceilings = p.ceilings as Mutable<TasteProfile["ceilings"]>;
  for (const k of CEILING_DIMENSIONS) {
    const c = ceilings[k];
    let touches = false;
    for (let s: Ceiling | null = c ?? null; s; s = s.prev) if (s.set_by === id) touches = true;
    if (c && touches) setCeiling(ceilings, k, withoutDish(c, id));
  }
}

/**
 * Sets d's answer value as the newest answer: the key moves to the end, so the order of `answers` is the order of
 * the latest answer on each dish (AC-12-19 "newest ★": answering Crave again makes the dish the newest Crave).
 */
function setAnswer(p: Mutable<TasteProfile>, d: TasteDish, value: number): void {
  const answers = { ...p.answers };
  delete answers[d.version_id];
  answers[d.version_id] = value;
  p.answers = answers;
}

/** Crave or favourite (W_CRAVE, V_CRAVE) or Would order (W_LIKE, V_LIKE); lifts ceilings below d (AC-12-22). */
function addLoved(p: Mutable<TasteProfile>, d: TasteDish, weight: number, value: number): void {
  if (!p.anchors.some((a) => a.version_id === d.version_id)) {
    p.anchors = [...p.anchors, { version_id: d.version_id, weight }];
  }
  setAnswer(p, d, value);
  const ceilings = p.ceilings as Mutable<TasteProfile["ceilings"]>;
  for (const k of CEILING_DIMENSIONS) {
    const c = ceilings[k];
    if (c) setCeiling(ceilings, k, liftStep(c, d.dims[k], d.version_id));
  }
}

/** Wouldn't order: V_NO, down-ranked, nothing excluded (AC-12-04); then its chips (AC-12-05). */
function addWouldntOrder(p: Mutable<TasteProfile>, d: TasteDish, chips: readonly Chip[], catalog: TasteCatalog): void {
  setAnswer(p, d, K.V_NO);
  if (!p.downranked.includes(d.version_id)) p.downranked = [...p.downranked, d.version_id];
  const ceilings = p.ceilings as Mutable<TasteProfile["ceilings"]>;
  for (const chip of chips) {
    if (chip.kind === "too_much") {
      const k = chip.dim;
      const anchorAtOrAbove = p.anchors.some((a) => {
        const ad = catalog.get(a.version_id);
        return ad !== undefined && ad.dims[k] >= d.dims[k];
      });
      if (!anchorAtOrAbove) {
        // Rounded so a grid value such as 0.7 - 0.05 is stored as 0.65, not 0.6499999999999999 (roundDim).
        const value = roundDim(d.dims[k] - K.CEIL_MARGIN);
        setCeiling(ceilings, k, chipStep(ceilings[k] ?? null, value, d.version_id));
      }
    } else if (chip.kind === "avoid_ingredient") {
      if (!p.avoid_ingredients.includes(chip.ingredient)) p.avoid_ingredients = [...p.avoid_ingredients, chip.ingredient];
    } else if (chip.kind === "dont_show_again") {
      if (!p.excluded.includes(d.version_id)) p.excluded = [...p.excluded, d.version_id];
    }
  }
}

const ANSWER_VALUE: Readonly<Record<ListAnswer, number>> = {
  crave: K.V_CRAVE,
  would_order: K.V_LIKE,
  wouldnt_order: K.V_NO,
};

/**
 * The taste rules of a Crave / Would order / Wouldn't order answer on d. A different earlier answer is cleared
 * first (AC-12-08); the same answer again adds to it (its chips stay).
 */
function answerTaste(
  p: Mutable<TasteProfile>,
  d: TasteDish,
  a: ListAnswer,
  chips: readonly Chip[],
  catalog: TasteCatalog,
): void {
  if (p.answers[d.version_id] !== ANSWER_VALUE[a]) clearAnswer(p, d);
  if (a === "crave") addLoved(p, d, K.W_CRAVE, K.V_CRAVE);
  else if (a === "would_order") addLoved(p, d, K.W_LIKE, K.V_LIKE);
  else addWouldntOrder(p, d, chips, catalog);
}

/**
 * An eaten signal (AC-12-07): Crave or favourite, Would order, Wouldn't order (the user knows the dish), Eat this or
 * cooked. Want to eat (saved) and No impression are not eaten signals.
 */
function eaten(p: Mutable<TasteProfile>, d: TasteDish): void {
  p.p_eaten_adj = adjustFamiliarity(p.p_eaten_adj, d.country, d.family, K.EATEN_FAMILY_MULT, K.EATEN_COUNTRY_MULT);
}

/** No impression: no taste change, familiarity only (AC-12-06); never touches a ceiling (AC-12-22). */
function noImpression(p: Mutable<TasteProfile>, d: TasteDish): void {
  p.p_eaten_adj = adjustFamiliarity(p.p_eaten_adj, d.country, d.family, K.NOIMP_FAMILY_MULT, K.NOIMP_COUNTRY_MULT);
}

function validateChips(d: TasteDish, answer: string, chips: readonly Chip[], catalog: TasteCatalog): void {
  if (chips.length > 0 && answer !== "wouldnt_order") {
    throw new Error(`taste: reason chips belong on a Wouldn't order answer only (${d.version_id})`);
  }
  for (const chip of chips) {
    if (chip.kind === "too_much" && !CEILING_DIMS.has(chip.dim)) {
      throw new Error(`taste: ${chip.dim} carries no ceiling, so it has no reason chip`);
    }
    if (chip.kind === "not_my_version") {
      const other = versionRow(catalog, chip.other_version_id);
      if (other.concept_id !== d.concept_id || other.version_id === d.version_id) {
        throw new Error(`taste: ${chip.other_version_id} is not another version of ${d.concept_id}`);
      }
    }
  }
}

function applyInternal(p: TasteProfile, e: InternalEvent, catalog: TasteCatalog): TasteProfile {
  const d = versionRow(catalog, e.version_id);
  const next = copy(p);
  switch (e.kind) {
    case "favourite":
      answerTaste(next, d, "crave", [], catalog);
      eaten(next, d);
      break;
    case "eat_this":
    case "cooked":
    case "eaten_only":
      eaten(next, d);
      break;
    case "saved":
      // Want to eat is not an eaten signal (AC-12-07): it changes no profile field.
      break;
    case "list_move":
      if (e.to === "no_impression") {
        // A move to the No impression pile: the old answer and all it caused are removed (AC-12-08, AC-12-22);
        // P(eaten) is not specified for this move, so it does what a direct No impression answer does.
        clearAnswer(next, d);
        noImpression(next, d);
      } else {
        // The dish's eaten signal was counted with its first answer (after a No impression answer, liveEvents adds
        // it once for the move); a move only replaces the taste effects.
        answerTaste(next, d, e.to, [], catalog);
      }
      break;
    case "answer": {
      const chips = e.chips ?? [];
      validateChips(d, e.answer, chips, catalog);
      const other = chips.find((c) => c.kind === "not_my_version");
      if (other) {
        // Not the version I know: the answer is undone and the other version recorded (AC-12-05).
        clearAnswer(next, d);
        next.version_choice = { ...next.version_choice, [d.concept_id]: other.other_version_id };
      } else if (e.answer === "no_impression") {
        noImpression(next, d);
      } else {
        answerTaste(next, d, e.answer, chips, catalog);
        eaten(next, d);
      }
      break;
    }
  }
  return next;
}

/** Applies one event to a profile and returns the new profile; the input is never changed. */
export function applyAnswer(p: TasteProfile, e: TasteEvent, catalog: TasteCatalog): TasteProfile {
  return applyInternal(p, e, catalog);
}

const NOT_MY_VERSION = "not_my_version";

/**
 * The answer an event gives a dish: "crave" / "would_order" / "wouldnt_order", "no_impression" (a move to that
 * pile), NOT_MY_VERSION (it undoes the answer), or null for events that leave the answer alone (a No impression
 * answer, Eat this, cooked, saved).
 */
function answerKey(e: TasteEvent): MoveTarget | typeof NOT_MY_VERSION | null {
  if (e.kind === "favourite") return "crave";
  if (e.kind === "list_move") return e.to;
  if (e.kind !== "answer" || e.answer === "no_impression") return null;
  return (e.chips ?? []).some((c) => c.kind === NOT_MY_VERSION) ? NOT_MY_VERSION : e.answer;
}

/** True for an event that is an eaten signal as an answer (AC-12-07): a favourite or a list answer. */
function isEatenAnswer(e: TasteEvent): boolean {
  if (e.kind === "favourite") return true;
  if (e.kind !== "answer" || e.answer === "no_impression") return false;
  return !(e.chips ?? []).some((c) => c.kind === NOT_MY_VERSION);
}

/**
 * The live answers in order: an answer that a later event on the same dish changes to something else keeps only its
 * eaten signal (a replaced list move keeps nothing, its eaten signal was counted with the first answer; a replaced
 * move to the No impression pile keeps nothing either, so Crave -> No impression pile -> Crave equals Crave).
 *
 * A No impression answer followed by a list or pile move of the same dish is replaced by that move (AC-12-08): its
 * familiarity cut is gone. A No impression answer followed by a later direct Crave, Would order or Wouldn't order
 * answer (a re-ask, AC-03-32) is replaced the same way (coordinator default 2026-12-24, owner answer pending).
 * Answering any version counts as answering the dish (owner answer 6, AC-12-25): a later direct answer on another
 * version of the same concept replaces the No impression the same way. When the dish ends in a list (Crave, Would
 * order, Wouldn't order) through a move and no answer of it ever carried an eaten signal, the move is the dish's
 * eaten signal (AC-12-07), counted once.
 */
function liveEvents(events: readonly TasteEvent[], catalog: TasteCatalog): InternalEvent[] {
  const conceptOf = (versionId: string): string => catalog.get(versionId)?.concept_id ?? versionId;
  const answeredEaten = new Set(events.filter(isEatenAnswer).map((e) => e.version_id));
  const laterKeys = new Map<string, Set<string>>();
  /** Per dish: the target of its latest answer-giving event when that event is a list move, else null. */
  const finalMove = new Map<string, MoveTarget | null>();
  const movedLater = new Set<string>();
  const eatenFromMove = new Set<string>();
  /**
   * Concepts with a later direct list answer (or favourite) that is an eaten signal on any of their versions: a
   * re-ask answer (AC-03-32, owner answer 6).
   */
  const laterEatenAnswer = new Set<string>();
  const out: InternalEvent[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    const key = answerKey(e);
    if (key === null) {
      if (
        e.kind === "answer" &&
        e.answer === "no_impression" &&
        (movedLater.has(e.version_id) || laterEatenAnswer.has(conceptOf(e.version_id)))
      ) {
        const to = finalMove.get(e.version_id) ?? null;
        if (to !== null && to !== "no_impression" && !answeredEaten.has(e.version_id) && !eatenFromMove.has(e.version_id)) {
          eatenFromMove.add(e.version_id);
          out.push({ kind: "eaten_only", version_id: e.version_id });
        }
        continue;
      }
      out.push(e);
      continue;
    }
    if (!finalMove.has(e.version_id)) finalMove.set(e.version_id, e.kind === "list_move" ? e.to : null);
    if (e.kind === "list_move") movedLater.add(e.version_id);
    const later = laterKeys.get(e.version_id) ?? new Set<string>();
    const replaced = key !== NOT_MY_VERSION && [...later].some((k) => k !== key);
    if (!replaced) out.push(e);
    else if (e.kind !== "list_move") out.push({ kind: "eaten_only", version_id: e.version_id });
    // A replaced list move, including a move to the No impression pile, keeps nothing (AC-12-08).
    if (isEatenAnswer(e)) laterEatenAnswer.add(conceptOf(e.version_id));
    later.add(key);
    laterKeys.set(e.version_id, later);
  }
  return out.reverse();
}

/**
 * A stored event made safe to replay, or null to skip it. Stored data can be older than the catalog or the rules
 * (a version dropped by a later publish, chips mapped from old rows), and one bad row must not stop the whole
 * profile from building: an event on a version that is not in the catalog is skipped; chips on an answer other than
 * Wouldn't order are ignored (the answer still counts); a chip the rules cannot apply (a dim with no ceiling, a
 * "Not the version I know" pointing at no other version of the concept) is ignored.
 */
function storedEvent(e: TasteEvent, catalog: TasteCatalog): TasteEvent | null {
  const d = catalog.get(e.version_id);
  if (!d) return null;
  if (e.kind !== "answer" || !e.chips) return e;
  if (e.answer !== "wouldnt_order") {
    return { kind: "answer", version_id: e.version_id, answer: e.answer };
  }
  const chips = e.chips.filter((c) => {
    if (c.kind === "too_much") return CEILING_DIMS.has(c.dim);
    if (c.kind !== "not_my_version") return true;
    const other = catalog.get(c.other_version_id);
    return other !== undefined && other.concept_id === d.concept_id && other.version_id !== d.version_id;
  });
  return { ...e, chips };
}

/**
 * The profile after `events`, replayed in order from `base` over the live answers (AC-12-08). Never throws on
 * stored data (see storedEvent).
 */
export function replay(base: TasteProfile, events: readonly TasteEvent[], catalog: TasteCatalog): TasteProfile {
  const usable = events.flatMap((e) => {
    const s = storedEvent(e, catalog);
    return s ? [s] : [];
  });
  return liveEvents(usable, catalog).reduce((p, e) => applyInternal(p, e, catalog), base);
}

/**
 * The stored events that are still live answers (AC-12-08), in order: what `replay` applies, without the eaten-only
 * remains of replaced answers. Used where a caller reads answer details such as chips (the ceiling ladder, 243).
 */
export function liveTasteEvents(events: readonly TasteEvent[], catalog: TasteCatalog): TasteEvent[] {
  const usable = events.flatMap((e) => {
    const s = storedEvent(e, catalog);
    return s ? [s] : [];
  });
  return liveEvents(usable, catalog).filter((e): e is TasteEvent => e.kind !== "eaten_only");
}

/** Undo of event `index` (PRD rule 4): the replay of every other event. */
export function undo(
  base: TasteProfile,
  events: readonly TasteEvent[],
  index: number,
  catalog: TasteCatalog,
): TasteProfile {
  if (!Number.isInteger(index) || index < 0 || index >= events.length) {
    throw new Error(`taste: no event at index ${index} to undo`);
  }
  return replay(
    base,
    events.filter((_, i) => i !== index),
    catalog,
  );
}
