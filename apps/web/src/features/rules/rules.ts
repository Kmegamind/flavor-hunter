import { DIETARY_RULES, type DietaryRule, type HeatLevel, type NumbingSetting } from "../../engine/types";

/**
 * The words and pure helpers behind the rule controls (issue #57; onboarding steps 3-4 and My rules, DESIGN 6.2,
 * 6.9). Shared by the browser and the server: no React and no server-only imports here.
 */

export interface RuleGroup {
  readonly title: string;
  readonly rules: readonly { readonly rule: DietaryRule; readonly label: string }[];
}

/** The 13 rules in their two groups and on-screen order (AC-01-17). */
export const RULE_GROUPS: readonly RuleGroup[] = [
  {
    title: "Allergies",
    rules: [
      { rule: "peanut_free", label: "Peanuts" },
      { rule: "tree_nut_free", label: "Tree nuts" },
      { rule: "shellfish_free", label: "Shellfish" },
      { rule: "fish_free", label: "Fish" },
      { rule: "dairy_free", label: "Dairy" },
      { rule: "egg_free", label: "Eggs" },
      { rule: "gluten_free", label: "Gluten" },
      { rule: "soy_free", label: "Soy" },
      { rule: "sesame_free", label: "Sesame" },
    ],
  },
  {
    title: "Diet",
    rules: [
      { rule: "vegetarian", label: "Vegetarian" },
      { rule: "vegan", label: "Vegan" },
      { rule: "halal", label: "Halal" },
      { rule: "pork_free", label: "No pork" },
    ],
  },
];

/** AC-01-19: the footnote under a selected rule whose catalog coverage is still incomplete. */
export const COVERAGE_FOOTNOTE = "We're still checking dishes for this, so you'll see fewer picks for now.";

/**
 * The rules AC-01-19 names (Shellfish, Eggs, Soy). Used when the catalog's coverage is not known (no catalog, or it
 * could not be read), so the footnote errs on the side of saying so.
 */
export const FALLBACK_INCOMPLETE_RULES: readonly DietaryRule[] = ["egg_free", "shellfish_free", "soy_free"];

/**
 * `rules` with `rule` switched on or off, in DIETARY_RULES order. Only that rule changes: no rule implies another
 * (AC-01-18; Vegan is enforced through the dish's own vegan status, not by ticking Dairy and Eggs).
 */
export function toggleRule(rules: readonly DietaryRule[], rule: DietaryRule, on: boolean): DietaryRule[] {
  return DIETARY_RULES.filter((r) => (r === rule ? on : rules.includes(r)));
}

/** Letters (any script, with accents), digits, spaces, apostrophes and hyphens; as the server allows. */
const SKIP_TERM = /^[\p{L}\p{M}\p{N}' -]+$/u;
const MAX_SKIP_TERM = 60;

/**
 * A typed skip ingredient as it is stored (trimmed, single-spaced, lower case), or null when the server would refuse
 * it. Mirrors normalizeSkipTerm in src/server/repos/onboarding.ts, which checks again (a test keeps them in step).
 */
export function parseSkipTerm(raw: string): string | null {
  const t = raw.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
  return t.length >= 1 && t.length <= MAX_SKIP_TERM && SKIP_TERM.test(t) ? t : null;
}

/** Heat rows (AC-01-20) with their 0-4 chili icons (DESIGN 6.2, D4). */
export const HEAT_OPTIONS: readonly { readonly value: HeatLevel; readonly label: string; readonly chilis: number }[] = [
  { value: "not_spicy", label: "Not spicy", chilis: 0 },
  { value: "mild", label: "Mild", chilis: 1 },
  { value: "medium", label: "Medium", chilis: 2 },
  { value: "hot", label: "Hot", chilis: 3 },
  { value: "extra_hot", label: "Extra hot", chilis: 4 },
];

/** Numbing segments (AC-01-20). */
export const NUMBING_OPTIONS: readonly { readonly value: NumbingSetting; readonly label: string }[] = [
  { value: "no_numbing", label: "No numbing" },
  { value: "a_little", label: "A little" },
  { value: "bring_the_tingle", label: "Bring the tingle" },
];
