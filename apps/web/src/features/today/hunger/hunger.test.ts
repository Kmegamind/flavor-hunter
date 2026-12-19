import { describe, expect, it } from "vitest";

import { HUNGER_LEVELS } from "../../../engine/today/rank-today";

import { DEFAULT_HUNGER, HUNGER_OPTIONS, helperLine } from "./hunger";

describe("hunger levels (AC-02-01, AC-02-02)", () => {
  it("offers Peckish, Hungry and Starving in that order, Hungry by default", () => {
    expect(HUNGER_OPTIONS.map((o) => [o.value, o.label])).toEqual([
      ["peckish", "Peckish"],
      ["hungry", "Hungry"],
      ["starving", "Starving"],
    ]);
    expect(DEFAULT_HUNGER).toBe("hungry");
  });

  it("covers exactly the engine's hunger levels", () => {
    expect(HUNGER_OPTIONS.map((o) => o.value)).toEqual([...HUNGER_LEVELS]);
  });

  it("has the helper line of each level", () => {
    expect(helperLine("peckish")).toBe("Something small to tide you over");
    expect(helperLine("hungry")).toBe("A proper meal, nothing too heavy");
    expect(helperLine("starving")).toBe("Big, filling and fast");
  });
});
