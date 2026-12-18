/**
 * Issue #52, AC-06-12: placeName() reads the display name from the single `places` table and nothing else.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { placeIndex, placeName } from "./places";

const ROWS = [
  { iso2: "TW", display_name: "Chinese Taipei", flag_emoji: "🇹🇼", alt_names: ["Taiwan"] },
  { iso2: "KR", display_name: "South Korea", flag_emoji: "🇰🇷", alt_names: ["Korea"] },
];

describe("placeName", () => {
  const index = placeIndex(ROWS);

  it("returns the table's display name for a code", () => {
    expect(placeName(index, "TW")).toBe("Chinese Taipei");
    expect(placeName(index, "KR")).toBe("South Korea");
  });

  it("returns null for an unknown or missing code, never a name built elsewhere", () => {
    expect(placeName(index, "ZZ")).toBeNull();
    expect(placeName(index, null)).toBeNull();
    expect(placeName(index, "tw")).toBeNull();
  });

  it("keeps the rows for search and the flag for display", () => {
    expect(index.rows).toHaveLength(2);
    expect(index.byCode.get("KR")?.flag_emoji).toBe("🇰🇷");
  });
});
