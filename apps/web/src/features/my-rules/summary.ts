import {
  DIETARY_RULES,
  HEAT_LEVELS,
  NUMBING_SETTINGS,
  type DietaryRule,
  type HeatLevel,
  type NumbingSetting,
} from "../../engine/types";
import { DIET_TAG_WORDS } from "../diet-tags/model";

/**
 * My rules in words (issue #89, feature 05 AC-05-13 and AC-05-16). Pure and shared by the browser and the server:
 * the summary row on My Taste, and which edits loosen the rules (their toast says the picks update on the next
 * refresh; additions are enforced at once by the re-check of stored picks, issue #75).
 */

/** Everything the My rules screen edits: the 13 rules, skip ingredients, heat and numbing. */
export interface MyRulesSettings {
  readonly rules: readonly DietaryRule[];
  readonly skipTerms: readonly string[];
  readonly heat: HeatLevel;
  readonly numbing: NumbingSetting;
}

export const NO_RULES_SUMMARY = "No rules set";

/** The heat level as a short phrase; "Hot heat" would read badly, so only the middle levels add the word. */
const HEAT_PHRASES: Readonly<Record<HeatLevel, string>> = {
  not_spicy: "Not spicy",
  mild: "Mild heat",
  medium: "Medium heat",
  hot: "Hot",
  extra_hot: "Extra hot",
};

const SEPARATOR = " · ";

/**
 * The short form, safety first (AC-05-13, AC-05-29): the rules in their on-screen order with the diet tag words,
 * then one "Skip {term}" per skip, then the spice part: heat, and "No numbing" right after it when set (coordinator
 * default 2026-12-26), e.g. "Vegetarian · No peanuts · Skip cilantro · Medium heat". "No rules set" when the user has
 * no dietary rule and no skip (heat and numbing are personal limits every user has, not rules), or no settings at all.
 */
export function summarizeRules(settings: MyRulesSettings | null): string {
  if (!settings || (settings.rules.length === 0 && settings.skipTerms.length === 0)) return NO_RULES_SUMMARY;
  const parts: string[] = [];
  for (const rule of DIETARY_RULES) if (settings.rules.includes(rule)) parts.push(DIET_TAG_WORDS[rule]);
  for (const term of settings.skipTerms) parts.push(`Skip ${term}`);
  parts.push(HEAT_PHRASES[settings.heat]);
  if (settings.numbing === "no_numbing") parts.push("No numbing");
  return parts.join(SEPARATOR);
}

/**
 * True when `after` lets through a dish `before` did not: a rule or skip removed, heat raised, numbing relaxed
 * (AC-05-16). Such a change shows at the next Today refresh or new batch, not at once.
 */
export function isLoosening(before: MyRulesSettings, after: MyRulesSettings): boolean {
  return (
    before.rules.some((r) => !after.rules.includes(r)) ||
    before.skipTerms.some((t) => !after.skipTerms.includes(t)) ||
    HEAT_LEVELS.indexOf(after.heat) > HEAT_LEVELS.indexOf(before.heat) ||
    NUMBING_SETTINGS.indexOf(after.numbing) > NUMBING_SETTINGS.indexOf(before.numbing)
  );
}
