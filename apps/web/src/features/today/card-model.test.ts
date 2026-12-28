import { describe, expect, it } from "vitest";

import type { TodayPickView } from "../../server/today/picks";

import { segmentSlots, todayCardModel, type TodayPlace } from "./card-model";

const FLAG_JP = "\u{1F1EF}\u{1F1F5}";
const PLACES: readonly TodayPlace[] = [
  { iso2: "JP", displayName: "Japan", flag: FLAG_JP },
  { iso2: "XT", displayName: "Testland", flag: null },
];

const pick = (over: Partial<TodayPickView> = {}, dish: Partial<TodayPickView["dish"]> = {}): TodayPickView => ({
  slot: 1,
  segment: "cook",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: "d1",
    name: "Oyakodon",
    variantLabel: null,
    countryCode: "JP",
    region: "East Asia",
    mealRole: "main",
    makeTimeMin: 25,
    homeMakeDifficulty: 1,
    eatOutUs: 4,
    hiddenIngredientRisks: null,
    ...dish,
  },
  ...over,
});

describe("Today card model", () => {
  it("takes the place name and flag from the places list", () => {
    expect(todayCardModel(pick(), PLACES).place).toEqual({ name: "Japan", flag: FLAG_JP });
    expect(todayCardModel(pick({}, { countryCode: "XT" }), PLACES).place).toEqual({ name: "Testland", flag: null });
  });

  it("falls back to the cuisine region, without a flag, when the dish has no known place", () => {
    expect(todayCardModel(pick({}, { countryCode: null }), PLACES).place).toEqual({ name: "East Asia", flag: null });
    expect(todayCardModel(pick({}, { countryCode: "QQ" }), PLACES).place).toEqual({ name: "East Asia", flag: null });
  });

  it("carries the name, the context tag and the meta line of the card's segment", () => {
    const cook = todayCardModel(pick({ tag: "taste_of_home" }), PLACES);
    expect(cook.name).toBe("Oyakodon");
    expect(cook.tag).toBe("taste_of_home");
    expect(cook.meta).toEqual({ icon: "clock", text: "25 min · Easy" });
    const eat = todayCardModel(pick({ slot: 4, segment: "eat" }), PLACES);
    expect(eat.meta).toEqual({ icon: "fork", text: "Easy to find" });
    expect(todayCardModel(pick({ segment: "eat" }, { eatOutUs: null }), PLACES).meta).toBeNull();
  });

  it("a shared dish with no place: the card's place (and so the Stamped line) is the catalog region; inspiring places keep their stored order (AC-02-45)", () => {
    const origin = { kind: "shared" as const, inspiredBy: ["XT", "JP"], story: null, blurb: null };
    const model = todayCardModel(pick({}, { countryCode: null, region: "Test Region", origin }), PLACES);
    // TodayCard passes card.place to the Stamped line (AC-02-35): the region, never an inspired_by place
    expect(model.place).toEqual({ name: "Test Region", flag: null });
    expect(model.originKind).toBe("shared");
    expect(model.inspiredBy).toEqual([
      { name: "Testland", flag: null },
      { name: "Japan", flag: FLAG_JP },
    ]);
  });

  it("has no origin until the catalog labels one (option B, null defaults)", () => {
    const model = todayCardModel(pick(), PLACES);
    expect(model.originKind).toBeNull();
    expect(model.inspiredBy).toEqual([]);
    expect(model.originStory).toBeNull();
    expect(model.originBlurb).toBeNull();
  });

  it("names the places a dish was inspired by from the places list, leaving out codes the list lacks", () => {
    const origin = { kind: "fusion" as const, inspiredBy: ["XT", "QQ", "JP"], story: "A story.", blurb: "A blurb." };
    const model = todayCardModel(pick({}, { origin }), PLACES);
    expect(model.originKind).toBe("fusion");
    expect(model.inspiredBy).toEqual([
      { name: "Testland", flag: null },
      { name: "Japan", flag: FLAG_JP },
    ]);
    expect(model.originStory).toBe("A story.");
    expect(model.originBlurb).toBe("A blurb.");
  });

  it("carries the dish's eat_format for the tile's dish-form icon, null until it is published (#285, AC-02-38)", () => {
    expect(todayCardModel(pick({}, { eatFormat: "noodle_soup" }), PLACES).eatFormat).toBe("noodle_soup");
    expect(todayCardModel(pick({}, { eatFormat: null }), PLACES).eatFormat).toBeNull();
    // A view built elsewhere without the field (a Not for me replacement) still gives the tile a defined null.
    expect(todayCardModel(pick(), PLACES).eatFormat ?? null).toBeNull();
  });

  it("gives a stable tile hue per place", () => {
    const a = todayCardModel(pick(), PLACES).tileHue;
    expect(todayCardModel(pick({}, { dishId: "d2", name: "Katsudon" }), PLACES).tileHue).toBe(a);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(360);
  });
});

describe("segment slots (AC-02-03 partial results)", () => {
  it("lists the three slots of a segment, null where no pick arrived", () => {
    const picks = [pick({ slot: 1 }), pick({ slot: 3 }), pick({ slot: 5, segment: "eat" })];
    expect(segmentSlots(picks, "cook").map((p) => p?.slot ?? null)).toEqual([1, null, 3]);
    expect(segmentSlots(picks, "eat").map((p) => p?.slot ?? null)).toEqual([null, 5, null]);
  });

  it("is three placeholders while loading", () => {
    expect(segmentSlots(null, "cook")).toEqual([null, null, null]);
  });
});
