/**
 * Issue #82: what the Picks Refreshed sheet shows (AC-03-18), from the snapshot before a batch and the one after:
 * template change lines (never numbers or model terms, PRD rule 7), the steady line, and the one band row that
 * animates (DESIGN 6.6 step 4).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { snapshot } from "../../engine/bands/test-fixtures";
import { STEADY_LINE } from "../../engine/templates/change-lines";
import { picksRefreshOf } from "./picks-refresh";

describe("picksRefreshOf", () => {
  it("is steady with the steady line and no band when nothing moved", () => {
    const refresh = picksRefreshOf(snapshot(), snapshot());
    expect(refresh).toEqual({ steady: true, lines: [STEADY_LINE], changedDimensions: [], band: null });
  });

  it("gives template lines, largest change first, and the most-changed band with its old extent", () => {
    const after = snapshot({
      chili_heat: { low: 0.45, high: 0.95, sweetSpot: 0.8 },
      sour_citrus: { low: 0.3, high: 0.8, sweetSpot: 0.6 },
    });
    const refresh = picksRefreshOf(snapshot(), after);
    expect(refresh.steady).toBe(false);
    expect(refresh.lines).toEqual(["Heat: you're fine with more heat than we thought.", "You're warming up to sour."]);
    expect(refresh.changedDimensions).toEqual(["chili_heat", "sour_citrus"]);
    expect(refresh.band).toMatchObject({
      dimension: "chili_heat",
      name: "Heat",
      changed: true,
      low: 0.45,
      high: 0.95,
      sweetSpot: 0.8,
      previous: { low: 0.25, high: 0.75, sweetSpot: 0.5 },
    });
    expect(refresh.band?.label).toBe("Heat: you enjoy medium to hot, sweet spot is hot. Changed.");
  });

  it("never puts a number in a line or in the band's label", () => {
    const after = snapshot({
      umami: { low: 0.1, high: 0.4, sweetSpot: 0.2 },
      richness: { low: 0.5, high: 0.6, sweetSpot: 0.55 },
    });
    const refresh = picksRefreshOf(snapshot(), after);
    expect(refresh.lines.length).toBeGreaterThan(0);
    for (const text of [...refresh.lines, refresh.band?.label ?? ""]) expect(text).not.toMatch(/\d/);
  });

  it("is steady when only a dimension outside the six My Taste rows moved", () => {
    const refresh = picksRefreshOf(snapshot(), snapshot({ salty: { low: 0.6, high: 0.95, sweetSpot: 0.8 } }));
    expect(refresh.steady).toBe(true);
    expect(refresh.band).toBeNull();
  });
});
