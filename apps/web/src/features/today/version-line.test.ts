/**
 * Issue #300 (AC-02-14): the Today card model passes the pick's version line (variant_label and version_note) to the
 * dish card. Interface: `TodayDishView.version` (see src/server/today/version-note.test.ts) becomes
 * `DishCardModel.version: { label: string | null; note: string | null } | null`; null when the pick has none.
 */
import { describe, expect, it } from "vitest";

import type { TodayPickView } from "../../server/today/picks";

import { todayCardModel, type TodayPlace } from "./card-model";

const PLACES: readonly TodayPlace[] = [{ iso2: "XT", displayName: "Testland", flag: null }];

const pick = (dish: Record<string, unknown> = {}): TodayPickView =>
  ({
    slot: 1,
    segment: "cook",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: "SYN-020/egg",
      name: "Synthetic fried rice",
      variantLabel: "With egg",
      countryCode: "XT",
      region: "Testland",
      mealRole: "main",
      makeTimeMin: 20,
      homeMakeDifficulty: 1,
      eatOutUs: 3,
      hiddenIngredientRisks: null,
      ...dish,
    },
  }) as TodayPickView;

describe("Today card model version line (#300, AC-02-14)", () => {
  it("shows the version's label and note for a concept with more than one version", () => {
    const model = todayCardModel(pick({ version: { label: "With egg", note: "Wok-tossed with a whole egg." } }), PLACES);
    expect(model.version).toEqual({ label: "With egg", note: "Wok-tossed with a whole egg." });
    // The label lives in the version line, not in the name.
    expect(model.name).toBe("Synthetic fried rice");
  });

  it("keeps a null note null", () => {
    expect(todayCardModel(pick({ version: { label: "With egg", note: null } }), PLACES).version).toEqual({
      label: "With egg",
      note: null,
    });
  });

  it("has no version line for a single-version concept (version null) or a pick built without one", () => {
    expect(todayCardModel(pick({ version: null }), PLACES).version).toBeNull();
    expect(todayCardModel(pick(), PLACES).version).toBeNull();
  });
});
