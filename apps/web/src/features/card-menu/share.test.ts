import { describe, expect, it } from "vitest";

import type { TodayPickView } from "../../server/today/picks";

import { sharePayload } from "./share";

/** A pick as the card holds it, carrying the user's rules, notes and an id-like session value. */
const pick: TodayPickView = {
  slot: 2,
  segment: "cook",
  tag: "taste_of_home",
  isHomePick: true,
  dietaryRules: ["peanut_free", "dairy_free", "pork_free"],
  notes: [{ rule: "pork_free", text: "Ask for it without the pork." }],
  dish: {
    dishId: "EA-XT-001/ref",
    name: "Test noodles",
    variantLabel: null,
    countryCode: "XT",
    region: "Test region",
    mealRole: "main",
    makeTimeMin: 20,
    homeMakeDifficulty: 1,
    eatOutUs: null,
    hiddenIngredientRisks: "Broth may be made with pork bones",
  },
};

describe("sharePayload (AC-02-28, AC-09-10 [privacy])", () => {
  it("holds the dish name, the place and the one-line description", () => {
    const payload = sharePayload({
      name: pick.dish.name,
      place: "Testland",
      description: "Wheat noodles in a clear broth.",
    });
    expect(payload).toEqual({
      title: "Test noodles",
      text: "Test noodles, from Testland. Wheat noodles in a clear broth.",
    });
  });

  it("leaves the description out when the catalog has none", () => {
    expect(sharePayload({ name: "Test noodles", place: "Testland", description: "" }).text).toBe(
      "Test noodles, from Testland.",
    );
  });

  it("[privacy] contains no email, rules, allergies, safety notes or user id, even when handed a whole pick", () => {
    const user = {
      id: "11111111-1111-4111-8111-111111111111",
      email: "someone@example.com",
    };
    // A caller that passes more than it should still gets only the three shared fields out.
    const sloppy = {
      ...pick,
      ...user,
      name: pick.dish.name,
      place: "Testland",
      description: "",
    } as unknown as Parameters<typeof sharePayload>[0];
    const out = JSON.stringify(sharePayload(sloppy));
    expect(Object.keys(sharePayload(sloppy)).sort()).toEqual(["text", "title"]);
    for (const leak of [
      user.id,
      user.email,
      "peanut",
      "dairy",
      "pork",
      "Ask for it",
      "Broth",
      "EA-XT-001",
      "taste_of_home",
    ]) {
      expect(out).not.toContain(leak);
    }
  });
});
