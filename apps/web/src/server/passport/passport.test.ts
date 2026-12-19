import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { placeIndex } from "../places/places";
import { LEVELS, levelFor, summarizePassport, withoutOneMeal, type StampRecord } from "./passport";

// Neutral examples only (PLACE DATA RULE): JP, NL and a made-up code with no flag.
const PLACES = placeIndex([
  { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
  { iso2: "NL", display_name: "Netherlands", flag_emoji: "\u{1F1F3}\u{1F1F1}", alt_names: [] },
  { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] },
]);

const stamp = (dishId: string, count: number, placeCode: string | null, region: string | null): StampRecord => ({
  dishId,
  count,
  firstEatenAt: "2026-12-01T12:00:00.000Z",
  lastEatenAt: "2026-12-02T12:00:00.000Z",
  placeCode,
  region,
});

describe("levels (AC-06-14)", () => {
  it("has the six levels with thresholds 0/2/4/7/11/16", () => {
    expect(LEVELS.map((l) => [l.level, l.name, l.minPlaces])).toEqual([
      [1, "Homebody", 0],
      [2, "Taster", 2],
      [3, "Explorer", 4],
      [4, "Wanderer", 7],
      [5, "Navigator", 11],
      [6, "Cartographer", 16],
    ]);
  });

  it.each([
    [0, 1, { level: 2, name: "Taster", placesMissing: 2 }],
    [1, 1, { level: 2, name: "Taster", placesMissing: 1 }],
    [2, 2, { level: 3, name: "Explorer", placesMissing: 2 }],
    [4, 3, { level: 4, name: "Wanderer", placesMissing: 3 }],
    [6, 3, { level: 4, name: "Wanderer", placesMissing: 1 }],
    [7, 4, { level: 5, name: "Navigator", placesMissing: 4 }],
    [11, 5, { level: 6, name: "Cartographer", placesMissing: 5 }],
    [15, 5, { level: 6, name: "Cartographer", placesMissing: 1 }],
    [16, 6, null],
    [40, 6, null],
  ])("%i places is level %i, next %o", (places, level, next) => {
    const result = levelFor(places);
    expect(result.level).toBe(level);
    expect(result.next).toEqual(next);
  });
});

describe("summarizePassport", () => {
  it("counts each ISO code once and every dish as one stamp with its count (AC-06-02, AC-06-13)", () => {
    const s = summarizePassport(
      [stamp("D1", 3, "JP", "East Asia"), stamp("D2", 1, "JP", "East Asia"), stamp("D3", 1, "NL", "Western Europe")],
      PLACES,
    );
    expect(s.nDishes).toBe(3);
    expect(s.nPlaces).toBe(2);
    expect(s.level).toMatchObject({ level: 2, name: "Taster" });
    expect(s.groups).toEqual([
      { kind: "place", place: { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" }, count: 2, dishIds: ["D1", "D2"] },
      { kind: "place", place: { iso2: "NL", displayName: "Netherlands", flag: "\u{1F1F3}\u{1F1F1}" }, count: 1, dishIds: ["D3"] },
    ]);
  });

  it("groups a dish with unknown country by its region and does not count it (AC-06-11)", () => {
    const s = summarizePassport([stamp("D1", 1, null, "West Africa"), stamp("D2", 1, null, "West Africa")], PLACES);
    expect(s.nDishes).toBe(2);
    expect(s.nPlaces).toBe(0);
    expect(s.level.level).toBe(1);
    expect(s.groups).toEqual([{ kind: "region", region: "West Africa", count: 2, dishIds: ["D1", "D2"] }]);
  });

  it("treats a code the places table does not have as unknown: grouped by region, not counted", () => {
    const s = summarizePassport([stamp("D1", 1, "QQ", "Somewhere")], PLACES);
    expect(s.nPlaces).toBe(0);
    expect(s.groups).toEqual([{ kind: "region", region: "Somewhere", count: 1, dishIds: ["D1"] }]);
  });

  it("puts a dish no longer in the catalog in an unknown group, not counted", () => {
    const s = summarizePassport([stamp("GONE", 2, null, null)], PLACES);
    expect(s.nPlaces).toBe(0);
    expect(s.groups).toEqual([{ kind: "unknown", count: 1, dishIds: ["GONE"] }]);
  });

  it("shows a place with no flag with flag null (PlaceMark falls back)", () => {
    const s = summarizePassport([stamp("D1", 1, "XT", "Nowhere")], PLACES);
    expect(s.nPlaces).toBe(1);
    expect(s.groups[0]).toMatchObject({ kind: "place", place: { iso2: "XT", displayName: "Testland", flag: null } });
  });

  it("sorts groups by number of stamps, then name (AC-06-09)", () => {
    const s = summarizePassport(
      [
        stamp("A", 1, "NL", "Western Europe"),
        stamp("B", 1, "JP", "East Asia"),
        stamp("C", 1, "XT", "Nowhere"),
        stamp("D", 1, "XT", "Nowhere"),
        stamp("E", 1, null, "Andes"),
      ],
      PLACES,
    );
    expect(s.groups.map((g) => (g.kind === "place" ? g.place.iso2 : g.kind === "region" ? g.region : "?"))).toEqual([
      "XT",
      "Andes",
      "JP",
      "NL",
    ]);
  });

  it("ignores stamps with a count below 1", () => {
    const s = summarizePassport([stamp("D1", 0, "JP", "East Asia")], PLACES);
    expect(s.nDishes).toBe(0);
    expect(s.stamps).toEqual([]);
  });
});

describe("withoutOneMeal", () => {
  it("lowers the dish's count by one and drops the stamp when it was the only meal", () => {
    const stamps = [stamp("D1", 2, "JP", "East Asia"), stamp("D2", 1, "NL", "Western Europe")];
    expect(withoutOneMeal(stamps, "D1").map((s) => [s.dishId, s.count])).toEqual([
      ["D1", 1],
      ["D2", 1],
    ]);
    expect(withoutOneMeal(stamps, "D2").map((s) => [s.dishId, s.count])).toEqual([["D1", 2]]);
    expect(withoutOneMeal(stamps, "NOPE")).toEqual(stamps);
  });
});
