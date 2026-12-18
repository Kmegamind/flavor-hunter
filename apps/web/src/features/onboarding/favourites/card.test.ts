/** Issue #56: the favourites row data shared by the step (client) and src/server/favourites/. */
import { describe, expect, it } from "vitest";

import { favouriteKey, tileHue, tileSeed } from "./card";

describe("favouriteKey", () => {
  it("tells catalog dishes and the user's own dishes apart", () => {
    expect(favouriteKey({ dishId: "SEA-PH-001" })).toBe("dish:SEA-PH-001");
    expect(favouriteKey({ customDishId: "0b5c" })).toBe("custom:0b5c");
  });
});

describe("tileHue", () => {
  it("is a stable whole number in 0-359 (DESIGN 4.6)", () => {
    for (const seed of ["PH", "VN", "Southeast Asia", "", "a long dish name"]) {
      const hue = tileHue(seed);
      expect(Number.isInteger(hue)).toBe(true);
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(360);
      expect(tileHue(seed)).toBe(hue);
    }
    expect(tileHue("PH")).not.toBe(tileHue("VN"));
  });

  it("seeds from the place, so a suggestion and its chosen row share a tile colour", () => {
    expect(tileSeed("PH", "Adobo")).toBe("PH");
    expect(tileSeed(null, "Grandma soup")).toBe("Grandma soup");
  });
});
