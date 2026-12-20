import "server-only";

import { checkRecipe, ruleLabel } from "../../../engine/recipe-check/recipe-check";
import type { DietaryRule, UserRules } from "../../../engine/types";
import { ADJUSTMENT_CHIPS, type Adjustment } from "../../../features/recipe/adjust/adjustments";

/**
 * Recipe changes on the server (issue 102; docs/features/08-ai.md AC-08-17; 07-dietary-safety.md AC-07-21).
 *
 * Two checks keep a change from breaking a rule:
 * 1. Before any AI call, the user's own words are read with the shared ingredient lexicon (the recipe rule checker,
 *    src/engine/recipe-check/): "make it with prawns" for a Shellfish user is refused at once with the rule's name.
 *    Words that ask to leave something out ("no prawns", "without shrimp", "replace the pork with tofu",
 *    "shellfish-free") are not requests for it and are not counted.
 * 2. The changed recipe goes through the same rule check as every recipe (recipe.ts), with its one regeneration.
 *    If it still breaks a rule, the change is refused and the recipe the user had stays.
 * Check 1 is only the quick, friendly answer; check 2 is what guarantees that a recipe breaking a rule is never shown.
 */

/** A word that starts a phrase asking to leave something out; the phrase runs to the next comma or joining word. */
const NEGATION = /\b(?:no|not|without|minus|skip|omit|drop|remove|exclude|avoid|hold the|leave out|take out|instead of|replace|swap out|swap)\b/;
/** Joining words that start a new phrase ("no onion, add prawns", "replace the pork with tofu"). */
const PHRASE_BREAK = /[,.;:!?()]|\b(?:and|but|with|add|adding|use|using|plus|then|or)\b/;

/** The phrases of the user's words that ask for something (not to leave it out). */
export function requestedPhrases(text: string): string[] {
  const lower = text.toLowerCase().replace(/[-‐-―]/g, " ");
  // "<x> free" asks for no <x>.
  const withoutFree = lower.replace(/\b[\p{L}]+\s+free\b/gu, " ");
  const phrases: string[] = [];
  let rest = withoutFree;
  while (rest.length > 0) {
    const m = PHRASE_BREAK.exec(rest);
    const phrase = m ? rest.slice(0, m.index) : rest;
    rest = m ? rest.slice(m.index + m[0].length) : "";
    const negated = NEGATION.exec(phrase);
    const asked = (negated ? phrase.slice(0, negated.index) : phrase).trim();
    if (asked !== "") phrases.push(asked);
  }
  return phrases;
}

/**
 * The rules the user's words would break, as the rule checker names them (`shellfish_free`, `skip:<term>`). Only
 * definite hits count: words the lexicon cannot read are left to the check of the changed recipe.
 */
export function changeRulesHit(text: string, rules: UserRules): string[] {
  const phrases = requestedPhrases(text);
  if (phrases.length === 0) return [];
  return checkRecipe(phrases, rules).rulesHit.filter((hit) => hit !== "unknown");
}

/** The rules for "That would break your rules (…)": a rule by its label, a skipped ingredient by the user's word. */
export function refusedRuleNames(rulesHit: readonly string[]): string[] {
  const names: string[] = [];
  for (const hit of rulesHit) {
    if (hit === "unknown") continue;
    names.push(hit.startsWith("skip:") ? hit.slice(5) : ruleLabel(hit as DietaryRule));
  }
  return [...new Set(names)];
}

/** What each change asks of the recipe writer: a chip's fixed instruction, or the user's words. */
export function changeInstructions(adjustments: readonly Adjustment[]): string[] {
  return adjustments.map((a) => (a.kind === "chip" ? ADJUSTMENT_CHIPS[a.chip].instruction : a.text));
}

/** The task text added when the recipe has changes; the rules always win over a change. */
export const ADJUST_NOTE = `The dish also has "changes": what the person asked to change, in their words. Apply each one, unless it would break one of "ruleNames": the rules always win, and nothing a change asks for may bring in an excluded ingredient. Say what you changed in "tweaks".`;
