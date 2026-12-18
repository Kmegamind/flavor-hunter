import { describe, expect, it } from "vitest";

import { TABS, isTabSelected, tabAccessibleName } from "./tabs";

describe("tab bar items (DESIGN 5.1)", () => {
  it("are Today, Swipe and My Taste, in that order, at the signed-in app paths", () => {
    expect(TABS.map((t) => [t.label, t.href])).toEqual([
      ["Today", "/today"],
      ["Swipe", "/swipe"],
      ["My Taste", "/my-taste"],
    ]);
  });

  it("select the tab for its own path and for screens pushed under it", () => {
    expect(isTabSelected("/today", "/today")).toBe(true);
    expect(isTabSelected("/my-taste/passport", "/my-taste")).toBe(true);
  });

  it("do not select a tab for another path that only shares its prefix", () => {
    expect(isTabSelected("/todays", "/today")).toBe(false);
    expect(isTabSelected("/swipe", "/today")).toBe(false);
    expect(isTabSelected("/", "/today")).toBe(false);
  });

  it("gain ', new' in their accessible name when badged, and nothing else (DESIGN 5.1)", () => {
    expect(tabAccessibleName("My Taste", true)).toBe("My Taste, new");
    expect(tabAccessibleName("My Taste", false)).toBe("My Taste");
  });
});
