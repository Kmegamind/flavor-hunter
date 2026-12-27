/**
 * Issue #300 (AC-03-06): a Swipe card shows the version's `variant_label` and `version_note` when the concept has more
 * than one version, with the same wording rules as the Today card (AC-02-14): the label moves to the version line and
 * the name is the shared English name alone. Interface: `card.version: { label; note } | null` on each deck card,
 * from `Dish.variantLabel`, `Dish.versionNote` and `Dish.conceptVersionCount` (see ../catalog/version-note.test.ts).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { eligible } from "../../engine/eligibility/eligibility";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import type { Dish, UserRules } from "../../engine/types";
import type { EligibleDish } from "../eligibility/service";
import { placeIndex } from "../places/places";
import { swipeDeck, type SwipeEligibility } from "./cards";
import type { SwipeCard } from "./swipe";

const places = placeIndex([{ iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] }]);

function eligibilityOf(list: readonly Dish[], rules: UserRules = makeRules()): SwipeEligibility {
  const passed = list.flatMap((dish): EligibleDish[] => {
    const result = eligible(dish, rules);
    return result.ok ? [{ dish, notes: result.notes }] : [];
  });
  return { rules, dishById: new Map(passed.map((e) => [e.dish.dishId, e])) };
}

const dish = (over: Record<string, unknown>): Dish =>
  makeDish({
    canonicalName: "Synthetic fried rice",
    countryCode: "XT",
    ...over,
  } as Parameters<typeof makeDish>[0]);

const slot = (position: number, dishId: string): SwipeCard => ({ position, dishId, mealRole: "main", action: null });

const egg = dish({
  dishId: "SYN-030/egg",
  conceptId: "SYN-030",
  variantLabel: "With egg",
  versionNote: "Wok-tossed with a whole egg.",
  conceptVersionCount: 2,
});
const bare = dish({
  dishId: "SYN-031/ref",
  conceptId: "SYN-031",
  variantLabel: "Synthetic stew",
  versionNote: null,
  conceptVersionCount: 2,
});
const single = dish({
  dishId: "SYN-032/ref",
  conceptId: "SYN-032",
  canonicalName: "Synthetic stew",
  variantLabel: "Synthetic stew",
  versionNote: "Should not show: one version only.",
  conceptVersionCount: 1,
});

describe("Swipe card version line (#300, AC-03-06)", () => {
  it("shows the label and the note for a concept with more than one version, and the name alone", () => {
    const [deck] = swipeDeck([slot(1, egg.dishId)], eligibilityOf([egg]), places);
    expect(deck.card.version).toEqual({ label: "With egg", note: "Wok-tossed with a whole egg." });
    expect(deck.card.name).toBe("Synthetic fried rice");
  });

  it("keeps a null note null (the card draws no empty line)", () => {
    const [deck] = swipeDeck([slot(1, bare.dishId)], eligibilityOf([bare]), places);
    expect(deck.card.version).toEqual({ label: "Synthetic stew", note: null });
  });

  it("shows no version line, and no label in the name, for a single-version concept", () => {
    const [deck] = swipeDeck([slot(1, single.dishId)], eligibilityOf([single]), places);
    expect(deck.card.version).toBeNull();
    expect(deck.card.name).toBe("Synthetic stew");
  });
});

describe("Swipe version rows keep the dietary floor (CLAUDE.md hard rule, AC-07)", () => {
  it("never deals a version that breaks the user's rule or is unknown for it, even with a note", () => {
    const pork = dish({
      dishId: "SYN-030/pork",
      conceptId: "SYN-030",
      variantLabel: "With pork",
      versionNote: "Pork belly on top.",
      conceptVersionCount: 3,
      dietary: { pork_free: "not_compatible" },
    });
    const mystery = dish({
      dishId: "SYN-030/house",
      conceptId: "SYN-030",
      variantLabel: "House style",
      versionNote: "Whatever the cook has.",
      conceptVersionCount: 3,
      dietary: { pork_free: "unknown" },
    });
    const deck = swipeDeck(
      [slot(1, pork.dishId), slot(2, mystery.dishId), slot(3, egg.dishId)],
      eligibilityOf([pork, mystery, egg], makeRules(["pork_free"])),
      places,
    );
    expect(deck.map((c) => c.dishId)).toEqual([egg.dishId]);
  });
});
