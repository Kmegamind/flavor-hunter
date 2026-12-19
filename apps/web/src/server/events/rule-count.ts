import "server-only";

import type { UserRules } from "../../engine/types";

/**
 * `n_rules` in events (`rules_empty_state` on every surface, `onboarding_completed`): the number of dietary rules.
 * Skip terms are counted separately where an event needs them (`n_skip_terms`); heat and numbing are levels every user
 * has. Counts only, never which rules.
 */
export function countRules(rules: UserRules): number {
  return rules.dietary.length;
}
