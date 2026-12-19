/**
 * Issue #95 (AC-11-34): the annotation rubric. Every flavour and texture dimension except serving temperature is a
 * 0-10 control with a definition and two anchors; serving temperature is 5 categories; "how sure" is 1-3. The rubric
 * holds no catalog values.
 */
import { describe, expect, it } from "vitest";

import { FLAVOUR_DIMENSIONS } from "../../../engine/types";
import { ANNOTATION_DIMENSIONS, RUBRIC_VERSION, SERVING_TEMPERATURES, SURE_LEVELS } from "./rubric";

describe("annotation rubric (AC-11-34)", () => {
  it("rates every flavour dimension but serving temperature on 0-10, in the catalog's order", () => {
    expect(ANNOTATION_DIMENSIONS.map((d) => d.key)).toEqual(FLAVOUR_DIMENSIONS.filter((d) => d !== "serving_temp"));
  });

  it("gives each dimension a label, a definition and two anchors on the 0-10 scale, low below high", () => {
    for (const d of ANNOTATION_DIMENSIONS) {
      expect(d.label.length, d.key).toBeGreaterThan(0);
      expect(d.definition.length, d.key).toBeGreaterThan(10);
      expect(d.low.example.length, d.key).toBeGreaterThan(0);
      expect(d.high.example.length, d.key).toBeGreaterThan(0);
      expect(d.low.score).toBeGreaterThanOrEqual(0);
      expect(d.high.score).toBeLessThanOrEqual(10);
      expect(d.low.score).toBeLessThan(d.high.score);
    }
  });

  it("has 5 serving temperatures from frozen to hot, and how sure 1 to 3", () => {
    expect(SERVING_TEMPERATURES.map((t) => t.label)).toEqual(["Frozen", "Chilled", "Room temperature", "Warm", "Hot"]);
    expect(SERVING_TEMPERATURES.map((t) => t.value)).toEqual([0, 1, 2, 3, 4]);
    expect(SURE_LEVELS.map((s) => s.value)).toEqual([1, 2, 3]);
  });

  it("is versioned, so every saved answer says which rubric it used", () => {
    expect(RUBRIC_VERSION).toMatch(/^annotation-rubric-v\d+/);
  });
});
