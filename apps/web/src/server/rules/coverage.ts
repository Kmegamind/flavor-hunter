import "server-only";

import { FALLBACK_INCOMPLETE_RULES } from "../../features/rules/rules";
import { DIETARY_RULES, type DietaryRule, type Dish } from "../../engine/types";
import { getCatalogSnapshot } from "../catalog/snapshot";

export { FALLBACK_INCOMPLETE_RULES };

/**
 * Which dietary rules still have incomplete catalog coverage (issue #57, AC-01-19 [safety]): the rules for which
 * more than half of the catalog's mains are still `unknown`. Those mains are hidden from anyone following the rule
 * (unknown composition is hidden, 07), so the rule control says "you'll see fewer picks for now".
 *
 * The share is the one dq_summary highlights (pipeline/dbt/models/marts/dq_summary.sql: `unknown` share of mains
 * per rule). dq_summary itself is not published to the app, so it is counted here from the published catalog
 * (`dishes` + `dish_dietary`, through the catalog snapshot): the same rows, the same number.
 */

/** A rule is incomplete while its unknown share of mains is above this. */
export const INCOMPLETE_UNKNOWN_SHARE = 0.5;

/** The incomplete rules in DIETARY_RULES order. With no mains at all, the rules AC-01-19 names. */
export function incompleteCoverageRules(dishes: readonly Pick<Dish, "mealRole" | "dietary">[]): DietaryRule[] {
  const mains = dishes.filter((d) => d.mealRole === "main");
  if (mains.length === 0) return [...FALLBACK_INCOMPLETE_RULES];
  return DIETARY_RULES.filter((rule) => {
    const unknown = mains.filter((d) => d.dietary[rule] === "unknown").length;
    return unknown / mains.length > INCOMPLETE_UNKNOWN_SHARE;
  });
}

/**
 * The incomplete rules from the catalog snapshot (getCatalogSnapshot in the app). Never throws: when the catalog
 * cannot be read, the rules AC-01-19 names, so the footnote still shows where it is most likely true.
 */
export async function loadIncompleteCoverageRules(
  catalog: () => Promise<{ readonly dishes: readonly Pick<Dish, "mealRole" | "dietary">[] }>,
): Promise<DietaryRule[]> {
  try {
    return incompleteCoverageRules((await catalog()).dishes);
  } catch (err) {
    console.error("rule coverage was not read:", err instanceof Error ? err.message : err);
    return [...FALLBACK_INCOMPLETE_RULES];
  }
}

/** The incomplete rules for the app's catalog (the onboarding page and My rules call this). */
export function getIncompleteCoverageRules(): Promise<DietaryRule[]> {
  return loadIncompleteCoverageRules(async () => getCatalogSnapshot());
}
