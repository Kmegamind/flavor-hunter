import "server-only";

import { DIETARY_RULES, type DietaryStatuses, type Dish } from "../../../engine/types";
import type { CustomDish } from "../../repos/onboarding";

/**
 * A stored custom dish (an AI-looked-up favourite, AC-08-08) in the engine's `Dish` shape, for any code that hands
 * dishes to the engine. It is a taste signal only: source `llm_lookup` and all 13 dietary statuses `unknown`, so
 * the shared `eligible()` rejects it for every user (AC-07-20). The statuses are built here, never read from the
 * record, so no stored field can make a custom dish look safe.
 */

const ALL_UNKNOWN: DietaryStatuses = Object.freeze(
  Object.fromEntries(DIETARY_RULES.map((rule) => [rule, "unknown"])) as DietaryStatuses,
);

/** Engine dish id of a custom dish; the `custom:` prefix cannot collide with a catalog dish id. */
export const customDishId = (id: string) => `custom:${id}`;

export function customDishAsDish(custom: CustomDish): Dish {
  return {
    dishId: customDishId(custom.id),
    conceptId: customDishId(custom.id),
    source: "llm_lookup",
    batch: null,
    canonicalName: custom.name,
    variantLabel: null,
    region: "",
    subregion: null,
    countryCode: custom.countryCode ?? null,
    mealRole: "main",
    isGated: false,
    isEligibleAfterConsensus: false,
    ratingSource: "llm_lookup",
    labelVersion: "llm_lookup",
    flavour: custom.flavour,
    dietary: ALL_UNKNOWN,
    hiddenIngredientRisks: null,
    flavourGrammar: custom.flavourGrammar,
    numbingLevel: null,
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
  };
}
