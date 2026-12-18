// Context tags on Today cards (#45): one tag per card, priority Taste of home → You loved this → New for you.
// Spec: docs/features/02-today.md AC-02-13, AC-02-14, AC-02-17.
import { describe, expect, it } from "vitest";

import { makeDish } from "../eligibility/test-fixtures";
import type { Dish } from "../types";
import type { TodayHome, TodayPick } from "./rank-today";
import { CONTEXT_TAG_LABELS, contextTag, isNewForYou, type TasteHistory } from "./tags";

function dish(id: string, region: string, countryCode: string | null = null): Dish {
  return makeDish({ dishId: `${id}/ref`, conceptId: id, canonicalName: id, region, countryCode });
}

function pick(d: Dish, isHomePick = false): TodayPick {
  return { dish: d, segment: "cook", isHomePick, notes: [] };
}

function history(overrides: Partial<TasteHistory> = {}): TasteHistory {
  return { homes: [], eaten: [], loved: [], liked: [], ...overrides };
}

const ramen = dish("RAMEN", "East Asia", "JP");
const tacos = dish("TACOS", "Latin America", "MX");
const injera = dish("INJERA", "East Africa", "ET");

describe("isNewForYou (AC-02-17)", () => {
  it("is true for a region the user has not eaten, loved, liked or set as home", () => {
    const h = history({ eaten: [tacos], loved: [ramen] });
    expect(isNewForYou(injera, h)).toBe(true);
  });

  it.each([
    ["eaten", history({ eaten: [dish("SUSHI", "East Asia", "JP")] })],
    ["loved", history({ loved: [dish("SUSHI", "East Asia", "JP")] })],
    ["liked", history({ liked: [dish("SUSHI", "East Asia", "JP")] })],
  ])("is false once the user has %s a dish from that region", (_, h) => {
    expect(isNewForYou(ramen, h)).toBe(false);
  });

  it("is false for the cuisine region of a home", () => {
    const homes: TodayHome[] = [{ countryCode: "KR", cuisineRegion: "East Asia" }];
    expect(isNewForYou(ramen, history({ homes }))).toBe(false);
  });

  it("is false for a dish from a home country even when the home has no cuisine region", () => {
    const homes: TodayHome[] = [{ countryCode: "JP", cuisineRegion: null }];
    expect(isNewForYou(ramen, history({ homes }))).toBe(false);
  });

  it("is false when the dish has no region (never claims newness it cannot check)", () => {
    expect(isNewForYou(dish("X", ""), history())).toBe(false);
    expect(isNewForYou(dish("Y", "  "), history())).toBe(false);
  });

  it("compares regions ignoring case and surrounding spaces", () => {
    expect(isNewForYou(ramen, history({ eaten: [dish("SUSHI", " east asia ")] }))).toBe(false);
  });
});

describe("contextTag: at most one tag, by priority (AC-02-14)", () => {
  it("Taste of home wins over You loved this and New for you", () => {
    expect(contextTag(pick(ramen, true), history({ loved: [ramen] }))).toBe("taste_of_home");
  });

  it("You loved this wins over New for you", () => {
    // The user loved the dish itself, so its region is not new; a loved variant of the same concept counts too.
    const variant = makeDish({ dishId: "RAMEN/shoyu", conceptId: "RAMEN", region: "East Asia" });
    expect(contextTag(pick(ramen), history({ loved: [variant] }))).toBe("you_loved_this");
  });

  it("New for you only when the region is unseen", () => {
    expect(contextTag(pick(injera), history({ eaten: [ramen] }))).toBe("new_for_you");
    expect(contextTag(pick(ramen), history({ eaten: [dish("SUSHI", "East Asia")] }))).toBeNull();
  });

  it("no Taste of home tag when the pick is not a home pick (no home set, AC-02-13)", () => {
    expect(contextTag(pick(ramen, false), history({ eaten: [ramen] }))).toBeNull();
  });

  it("has a user-facing label for every tag", () => {
    expect(CONTEXT_TAG_LABELS).toEqual({
      taste_of_home: "Taste of home",
      you_loved_this: "You loved this",
      new_for_you: "New for you",
    });
  });
});
