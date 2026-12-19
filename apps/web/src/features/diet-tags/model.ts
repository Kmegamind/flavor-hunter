import type { EligibilityNote } from "../../engine/eligibility/eligibility";
import { DIETARY_RULES, type DietaryRule } from "../../engine/types";

/**
 * Diet tags and safety notes for one dish card (issue #65; docs/features/07-dietary-safety.md AC-07-14, DESIGN 5.6
 * and 5.7 item 7). Pure: no React and no I/O.
 *
 * Every input comes from the eligibility result of the one shared entry point (`getEligibleDishes`): the user's
 * rules the dish was checked against, the notes `eligible()` returned for it, and the dish's recorded hidden-ingredient
 * risks. Nothing here re-decides eligibility; a dish only reaches a card when it passed every rule. So for each of the
 * user's rules the dish is either `compatible` (a "fits" tag) or `omit_on_request` with an "Ask for it without …"
 * note from `eligible()` (an "ask" tag). A fits tag is never shown for a rule that has such a note.
 */

export type DietTagKind = "fits" | "ask";

export interface DietTag {
  readonly kind: DietTagKind;
  readonly rule: DietaryRule;
  readonly label: string;
}

export interface DietDisplayInput {
  /** The user's dietary rules, as the eligibility result carries them (`EligibleDishes.rules.dietary`). */
  readonly rules: readonly DietaryRule[];
  /** The dish's notes from `eligible()`: "Ask for it without the meat.", "Skip the cilantro.". */
  readonly notes: readonly EligibilityNote[];
  /** Catalog free text, e.g. "Fish paste; curry paste may contain shrimp"; null when none are recorded. */
  readonly hiddenIngredientRisks: string | null;
}

export interface DietDisplay {
  readonly tags: readonly DietTag[];
  /** Footnote lines in order: the notes from `eligible()`, then one "Check with the cook: {risk}." per risk. */
  readonly notes: readonly string[];
}

/** The word on a fits tag, per rule. */
export const DIET_TAG_WORDS: Readonly<Record<DietaryRule, string>> = {
  vegetarian: "Vegetarian",
  vegan: "Vegan",
  halal: "Halal",
  pork_free: "No pork",
  dairy_free: "Dairy-free",
  egg_free: "Egg-free",
  fish_free: "Fish-free",
  shellfish_free: "Shellfish-free",
  tree_nut_free: "Tree-nut-free",
  peanut_free: "Peanut-free",
  gluten_free: "Gluten-free",
  soy_free: "Soy-free",
  sesame_free: "Sesame-free",
};

const isDietaryNote = (note: EligibilityNote): note is Extract<EligibilityNote, { rule: DietaryRule }> => "rule" in note;

/** "Ask for it without the meat." becomes the tag word "Ask without the meat". */
function askLabel(noteText: string): string {
  return noteText.replace(/^Ask for it without\b/, "Ask without").replace(/\.$/, "");
}

/** One "Check with the cook: {risk}." note per recorded risk (risks are separated by semicolons). */
export function riskNotes(hiddenIngredientRisks: string | null): string[] {
  if (hiddenIngredientRisks == null) return [];
  return hiddenIngredientRisks
    .split(";")
    .map((risk) => risk.trim().replace(/\.+$/, "").trim())
    .filter((risk) => risk.length > 0)
    .map((risk) => {
      // Lower-case a sentence-initial capital ("Fish sauce"), but keep acronyms and names ("MSG").
      const words = /^[A-Z][a-z]/.test(risk) ? risk[0].toLowerCase() + risk.slice(1) : risk;
      return `Check with the cook: ${words}.`;
    });
}

export function dietDisplay({ rules, notes, hiddenIngredientRisks }: DietDisplayInput): DietDisplay {
  const wanted = new Set<string>(rules);
  const askByRule = new Map<DietaryRule, string>();
  for (const note of notes) if (isDietaryNote(note)) askByRule.set(note.rule, note.text);

  const tags: DietTag[] = [];
  // DIETARY_RULES order; a rule name we do not recognise gets no tag (never claim what we cannot check).
  for (const rule of DIETARY_RULES) {
    if (!wanted.has(rule)) continue;
    const ask = askByRule.get(rule);
    tags.push(ask === undefined ? { kind: "fits", rule, label: DIET_TAG_WORDS[rule] } : { kind: "ask", rule, label: askLabel(ask) });
  }

  return { tags, notes: [...notes.map((n) => n.text), ...riskNotes(hiddenIngredientRisks)] };
}
