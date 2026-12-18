// The one shared dietary eligibility function (docs/features/07-dietary-safety.md, AC-07-17).
// Pure: no I/O. Every surface that shows a dish must call `eligible()`; no surface filters on its own.
//
// Safety model: fail closed. A dish passes a rule only if its status is exactly `compatible`, or
// `omit_on_request` for Vegetarian, Vegan or No pork (Q9). Anything else, including `unknown`,
// a missing value or an unrecognised value, excludes the dish. Personal limits (heat, numbing, skip terms,
// Not for me) are checked by `checkLimits()` in ./limits.ts and fail closed the same way.
import { DIETARY_RULES, type DietaryRule, type DietaryStatus, type Dish, type UserRules } from "../types";
import { checkLimits, type LimitExclusion, type LimitNote } from "./limits";

/** Rules where `omit_on_request` is acceptable, with the note shown on the card (AC-07-04, Q9). */
export const OMIT_ON_REQUEST_NOTES: Readonly<Partial<Record<DietaryRule, string>>> = {
  vegetarian: "Ask for it without the meat.",
  vegan: "Ask for it without animal products.",
  pork_free: "Ask for it without the pork.",
};

/** Sources whose dishes may be recommended. Custom dishes (`llm_lookup`) never are (AC-07-20). */
const RECOMMENDABLE_SOURCES: ReadonlySet<string> = new Set(["catalog"]);

export interface DietaryNote {
  readonly rule: DietaryRule;
  readonly text: string;
}

/** A card note: a dietary "Ask for it without …" note or a personal-limit "Skip the …" note. */
export type EligibilityNote = DietaryNote | LimitNote;

export type Exclusion =
  /** The dish is a user's AI-looked-up favourite, or from a source that is not recommendable. */
  | { readonly reason: "custom_dish" }
  /** The dish's status for one of the user's rules is not acceptable (or not a valid status). */
  | { readonly reason: "rule"; readonly rule: DietaryRule; readonly status: DietaryStatus }
  /**
   * The dish's labels contradict each other: halal `compatible` while pork is not `compatible`.
   * The pipeline's dbt test (AC-07-07, #25) should stop such rows; this is the engine's backstop.
   */
  | { readonly reason: "inconsistent"; readonly rule: "halal"; readonly requires: "pork_free"; readonly status: DietaryStatus }
  /** A personal limit: heat ceiling, numbing, skip term or Not for me (./limits.ts). */
  | LimitExclusion;

export interface EligibilityResult {
  readonly ok: boolean;
  /** Card notes such as "Ask for it without the meat." or "Skip the cilantro."; empty when the dish is not eligible. */
  readonly notes: readonly EligibilityNote[];
  /** Every reason the dish was excluded; empty when it is eligible. */
  readonly excludedBy: readonly Exclusion[];
}

function passes(rule: DietaryRule, status: DietaryStatus): boolean {
  if (status === "compatible") return true;
  return status === "omit_on_request" && OMIT_ON_REQUEST_NOTES[rule] !== undefined;
}

/**
 * Can this dish be shown to a user with these rules?
 *
 * - Vegan uses the vegan status only; it does not also check egg or dairy (AC-07-06).
 * - Halal uses the halal status, and also requires pork `compatible` (AC-07-07).
 * - Fish uses `fish_free`, the legacy fish status that covers fish and shellfish (AC-07-09).
 *
 * - Personal limits (heat ceiling, numbing, skip terms, Not for me) come after the dietary rules (AC-07-10..13).
 */
export function eligible(dish: Dish, userRules: UserRules): EligibilityResult {
  if (!RECOMMENDABLE_SOURCES.has(dish.source)) {
    return { ok: false, notes: [], excludedBy: [{ reason: "custom_dish" }] };
  }

  const wanted = new Set<string>(userRules.dietary);
  const excludedBy: Exclusion[] = [];
  const notes: EligibilityNote[] = [];

  // An unrecognised rule name means we cannot check it: exclude rather than ignore (fail closed).
  for (const rule of wanted) {
    if (!(DIETARY_RULES as readonly string[]).includes(rule)) {
      excludedBy.push({ reason: "rule", rule: rule as DietaryRule, status: "unknown" });
    }
  }

  for (const rule of DIETARY_RULES) {
    if (!wanted.has(rule)) continue;
    const status = dish.dietary[rule];
    if (!passes(rule, status)) {
      excludedBy.push({ reason: "rule", rule, status });
      continue;
    }
    if (rule === "halal" && dish.dietary.pork_free !== "compatible") {
      excludedBy.push({ reason: "inconsistent", rule: "halal", requires: "pork_free", status: dish.dietary.pork_free });
      continue;
    }
    const note = OMIT_ON_REQUEST_NOTES[rule];
    if (status === "omit_on_request" && note !== undefined) notes.push({ rule, text: note });
  }

  const limits = checkLimits(dish, userRules);
  excludedBy.push(...limits.excludedBy);
  notes.push(...limits.notes);

  if (excludedBy.length > 0) return { ok: false, notes: [], excludedBy };
  return { ok: true, notes, excludedBy: [] };
}

export interface EligibilitySummary {
  readonly nCandidates: number;
  readonly nEligible: number;
  /**
   * Exclusion counts for the `eligibility_summary` event: per rule (a dish excluded by two rules
   * counts once for each), `unknown` (dishes excluded at least once because a status was `unknown`),
   * `custom_dish`, and per personal limit (`heat`, `numbing`, `skip`, `not_for_me`; once per dish).
   */
  readonly excludedBy: Readonly<Record<string, number>>;
}

export function summarizeEligibility(results: readonly EligibilityResult[]): EligibilitySummary {
  const excludedBy: Record<string, number> = {};
  const bump = (key: string) => {
    excludedBy[key] = (excludedBy[key] ?? 0) + 1;
  };
  for (const result of results) {
    let sawUnknown = false;
    const limitsSeen = new Set<string>();
    for (const exclusion of result.excludedBy) {
      if (exclusion.reason === "custom_dish") {
        bump("custom_dish");
        continue;
      }
      if (exclusion.reason !== "rule" && exclusion.reason !== "inconsistent") {
        if (!limitsSeen.has(exclusion.reason)) bump(exclusion.reason);
        limitsSeen.add(exclusion.reason);
        continue;
      }
      bump(exclusion.rule);
      if (exclusion.reason === "rule" && exclusion.status === "unknown") sawUnknown = true;
    }
    if (sawUnknown) bump("unknown");
  }
  return { nCandidates: results.length, nEligible: results.filter((r) => r.ok).length, excludedBy };
}
