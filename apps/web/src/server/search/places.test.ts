/**
 * Issue #52, AC-01-05 / AC-06-12: place search over the single `places` table (display name and alternative
 * names). Results carry only the table's own display name and flag; no screen builds a place name.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { searchPlaces, type PlaceRow } from "./places";

const place = (iso2: string, display_name: string, alt_names: string[] = []): PlaceRow => ({
  iso2,
  display_name,
  flag_emoji: `flag-${iso2}`,
  alt_names,
});

const PLACES: PlaceRow[] = [
  place("KR", "South Korea", ["Korea", "Republic of Korea"]),
  place("KP", "North Korea", ["Democratic People's Republic of Korea"]),
  place("TW", "Chinese Taipei", ["Taiwan"]),
  place("HK", "Hong Kong, China", ["Hong Kong"]),
  place("CN", "China", ["People's Republic of China"]),
  place("CI", "Côte d'Ivoire", ["Ivory Coast"]),
  place("US", "United States", ["USA", "United States of America", "America"]),
];

const codes = (q: string) => searchPlaces(PLACES, q).map((p) => p.iso2);

describe("searchPlaces", () => {
  it("'Korea' finds South Korea first", () => {
    const r = searchPlaces(PLACES, "Korea");
    expect(r[0]).toEqual({ iso2: "KR", displayName: "South Korea", flag: "flag-KR" });
    expect(codes("Korea")).toContain("KP");
  });

  it("matches the display name from its start or from a later word", () => {
    expect(codes("south")).toEqual(["KR"]);
    expect(codes("taipei")).toEqual(["TW"]);
  });

  it("matches alternative names, but shows only the display name", () => {
    expect(searchPlaces(PLACES, "taiwan")).toEqual([{ iso2: "TW", displayName: "Chinese Taipei", flag: "flag-TW" }]);
    expect(codes("ivory")).toEqual(["CI"]);
    expect(codes("usa")).toEqual(["US"]);
  });

  it("ignores case, accents and punctuation", () => {
    expect(codes("COTE D IVOIRE")).toEqual(["CI"]);
    expect(codes("cote d'iv")).toEqual(["CI"]);
    expect(codes("hong kong china")).toEqual(["HK"]);
  });

  it("ignores spaces from a later word's start, never from the middle of a word (issue #173)", () => {
    expect(codes("kongchina")).toEqual(["HK"]);
    expect(codes("taipeichinese")).toEqual([]);
    expect(codes("ongkong")).toEqual([]);
  });

  it("ranks an exact name first, then names that start with the text, then later words", () => {
    // "China" is CN's display name; "Hong Kong, China" and "People's Republic of China" only contain it
    expect(codes("china")).toEqual(["CN", "HK"]);
  });

  it("returns every place, by display name, for an empty query", () => {
    expect(codes("")).toEqual(["CN", "TW", "CI", "HK", "KP", "KR", "US"]);
    expect(codes("   ")).toHaveLength(PLACES.length);
  });

  it("finds nothing for text that is not a place", () => {
    expect(codes("narnia")).toEqual([]);
  });
});
