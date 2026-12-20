// Recipe rule checker (issue #93; docs/features/07-dietary-safety.md AC-07-19, AC-07-24;
// docs/features/08-ai.md AC-08-16). Pure: no I/O.
//
// Checks a recipe's ingredient list against the user's dietary rules and skip terms with the shared
// ingredient lexicon (`data/seed/ingredient_lexicon.json`, read through ../lexicon/lexicon.ts):
// - a lexicon `terms` or `hidden_forms` match for one of the user's rules is a violation;
// - a match of one of the user's skip terms (or its synonyms) is a violation;
// - a `may_contain` match (stock cube, curry paste…) is not a violation but a "Check the label" mark;
// - unknown composition fails closed: an empty ingredient list, an ingredient the English lexicon cannot
//   read, or a rule name it does not know makes the recipe not safe.
// The regenerate-once / "Couldn't write this recipe" flow lives in the recipe endpoint; it shows a recipe
// only when `ok` is true.
import { LEXICON, findTerms, norm, skipGroup } from "../lexicon/lexicon";
import { DIETARY_RULES, type DietaryRule, type UserRules } from "../types";

/**
 * Lexicon rules checked for each dietary rule. Fish uses fish and shellfish, like the legacy fish status
 * (AC-07-09, Q11). Halal also checks pork, as eligibility requires pork compatible for Halal (AC-07-07).
 */
export const RULE_LEXICON_KEYS: Readonly<Record<DietaryRule, readonly string[]>> = {
  vegetarian: ["veg"],
  vegan: ["vegan"],
  halal: ["halal", "pork"],
  pork_free: ["pork"],
  dairy_free: ["dairy"],
  egg_free: ["egg"],
  fish_free: ["fish", "shellfish"],
  shellfish_free: ["shellfish"],
  tree_nut_free: ["treenut"],
  peanut_free: ["peanut"],
  gluten_free: ["gluten"],
  soy_free: ["soy"],
  sesame_free: ["sesame"],
};

/** The rule's display label from the lexicon ("Shellfish", "No pork"), for messages such as AC-07-21's. */
export function ruleLabel(rule: DietaryRule): string {
  return LEXICON.rules[RULE_LEXICON_KEYS[rule][0]].label;
}

export type RecipeViolation =
  /** The ingredient definitely contains what the rule excludes (`term` is the lexicon term found). */
  | { readonly kind: "rule"; readonly rule: DietaryRule; readonly ingredient: string; readonly term: string }
  /** The ingredient matches one of the user's skip terms or its synonyms. */
  | { readonly kind: "skip"; readonly term: string; readonly ingredient: string }
  /** Composition cannot be checked: fail closed. */
  | { readonly kind: "unknown"; readonly reason: "no_ingredients" }
  | { readonly kind: "unknown"; readonly reason: "unreadable_ingredient"; readonly ingredient: string }
  | { readonly kind: "unknown"; readonly reason: "unknown_rule"; readonly rule: string };

/** An ingredient that often hides something one of the user's rules excludes: show "Check the label". */
export interface CheckLabelMark {
  readonly ingredient: string;
  readonly rules: readonly DietaryRule[];
}

export interface RecipeCheckResult {
  /** True only when there is no violation of any kind. A recipe is shown only when this is true. */
  readonly ok: boolean;
  readonly violations: readonly RecipeViolation[];
  readonly checkLabel: readonly CheckLabelMark[];
  /**
   * Distinct rules broken, for the `recipe_rule_check` / `recipe_change_refused` events and the regenerate
   * prompt: dietary rules in canonical order, then `skip:<term>`, then `unknown`.
   */
  readonly rulesHit: readonly string[];
}

export type RecipeRules = Pick<UserRules, "dietary" | "skipTerms">;

/** The lexicon is English; an ingredient with no Latin letter cannot be matched against it. */
function readable(ingredient: string): boolean {
  return /[a-z]/.test(norm(ingredient));
}

function definiteHit(ingredient: string, rule: DietaryRule): string | undefined {
  for (const key of RULE_LEXICON_KEYS[rule]) {
    const entry = LEXICON.rules[key];
    const found = findTerms(ingredient, [...entry.terms, ...entry.hidden_forms], entry.exceptions);
    if (found.length > 0) return found[0];
  }
  return undefined;
}

function mayContain(ingredient: string, rule: DietaryRule): boolean {
  return RULE_LEXICON_KEYS[rule].some((key) => {
    const entry = LEXICON.rules[key];
    return findTerms(ingredient, entry.may_contain, entry.exceptions).length > 0;
  });
}

export function checkRecipe(ingredients: readonly string[], rules: RecipeRules): RecipeCheckResult {
  const violations: RecipeViolation[] = [];
  const checkLabel: CheckLabelMark[] = [];

  const wanted = new Set<string>(rules.dietary);
  const known = (DIETARY_RULES as readonly string[]).filter((r) => wanted.has(r)) as DietaryRule[];
  for (const rule of wanted) {
    if (!(DIETARY_RULES as readonly string[]).includes(rule)) {
      violations.push({ kind: "unknown", reason: "unknown_rule", rule });
    }
  }
  const skips = [...new Set(rules.skipTerms.filter((t) => norm(t) !== ""))];
  const hasLimits = wanted.size > 0 || skips.length > 0;

  if (ingredients.length === 0) violations.push({ kind: "unknown", reason: "no_ingredients" });

  for (const ingredient of ingredients) {
    if (!readable(ingredient)) {
      if (hasLimits) violations.push({ kind: "unknown", reason: "unreadable_ingredient", ingredient });
      continue;
    }
    const marked: DietaryRule[] = [];
    for (const rule of known) {
      const term = definiteHit(ingredient, rule);
      if (term !== undefined) violations.push({ kind: "rule", rule, ingredient, term });
      else if (mayContain(ingredient, rule)) marked.push(rule);
    }
    if (marked.length > 0) checkLabel.push({ ingredient, rules: marked });
    for (const term of skips) {
      if (findTerms(ingredient, skipGroup(term)).length > 0) violations.push({ kind: "skip", term, ingredient });
    }
  }

  const ruleHits = new Set<string>();
  const skipHits = new Set<string>();
  let unknown = false;
  for (const v of violations) {
    if (v.kind === "rule") ruleHits.add(v.rule);
    else if (v.kind === "skip") skipHits.add(`skip:${v.term}`);
    else unknown = true;
  }
  const rulesHit = [
    ...DIETARY_RULES.filter((r) => ruleHits.has(r)),
    ...skipHits,
    ...(unknown ? ["unknown"] : []),
  ];

  return { ok: violations.length === 0, violations, checkLabel, rulesHit };
}
