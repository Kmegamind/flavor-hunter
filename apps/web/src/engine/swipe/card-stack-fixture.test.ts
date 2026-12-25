// Issue #243: checks on the synthetic card-stack fixture itself (tests/taste/fixtures.ts), so the card-stack tests
// fail only for the engine, never for a fixture slip. These pass before the engine exists.
import { describe, expect, it } from "vitest";

import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import { eligible } from "../eligibility/eligibility";
import { makeRules } from "../eligibility/test-fixtures";
import {
  NO_DATA_POP_GLOBAL,
  STACK_DISHES,
  STACK_FAV,
  STACK_FAV_TWINS,
  STACK_HOME,
  STACK_NO,
  STACK_NO_TWINS,
  STACK_NONHOME,
  dish,
  slotDifferences,
  toEligibilityDish,
} from "../../../tests/taste/fixtures";

describe("card-stack fixture", () => {
  it("has unique version ids", () => {
    const ids = STACK_DISHES.map((d) => d.version_id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("the favourite's twins and the Wouldn't order dish's twins differ in exactly one slot", () => {
    for (const t of STACK_FAV_TWINS) expect(slotDifferences(t, STACK_FAV), t.version_id).toBe(1);
    for (const t of STACK_NO_TWINS) expect(slotDifferences(t, STACK_NO), t.version_id).toBe(1);
  });

  it("no other row is a one-slot twin of the favourite or of the Wouldn't order dish", () => {
    const twins = new Set([...STACK_FAV_TWINS, ...STACK_NO_TWINS, STACK_FAV, STACK_NO]);
    for (const d of STACK_DISHES.filter((x) => !twins.has(x))) {
      expect(slotDifferences(d, STACK_FAV), d.version_id).toBeGreaterThanOrEqual(2);
      expect(slotDifferences(d, STACK_NO), d.version_id).toBeGreaterThanOrEqual(2);
    }
  });

  it("non-home rows are 18 distinct countries and families; home rows 12 distinct families", () => {
    expect(new Set(STACK_NONHOME.map((d) => d.country)).size).toBe(18);
    expect(new Set(STACK_NONHOME.map((d) => d.family)).size).toBe(18);
    expect(new Set(STACK_HOME.map((d) => d.family)).size).toBe(12);
  });

  it("home staples (8 rows) have 0.9 x pop_home_CN >= STAPLE_P; the other 4 home rows pass the onboarding gate only", () => {
    const p = STACK_HOME.map((d) => K.P_HOME_WEIGHT * (d.pop_home_CN as number));
    expect(p.filter((v) => v >= K.STAPLE_P)).toHaveLength(8);
    expect(p.filter((v) => v < K.STAPLE_P && v >= K.P_GATE_ONBOARDING)).toHaveLength(4);
  });

  it("a row with pop_source none has pop_global 0.05; pop_home_CN is refused outside China", () => {
    const base = { country: "TH", family: "f", pattern: "p", carrier: "c", main: "m", aroma: ["a", "b"] as [string, string], format: "x" };
    expect(dish({ ...base, id: "nd/common", pop_source: "none" }).pop_global).toBe(NO_DATA_POP_GLOBAL);
    expect(() => dish({ ...base, id: "nd/common", pop_source: "none", pop_global: 0.3 })).toThrow();
    expect(() => dish({ ...base, id: "nd/common", pop_home_CN: 0.5 })).toThrow();
  });

  it("toEligibilityDish carries the statuses into the real eligibility function", () => {
    const bad = dish({
      id: "bad/common",
      country: "TH",
      family: "f",
      pattern: "p",
      carrier: "c",
      main: "m",
      aroma: ["a", "b"],
      format: "x",
      dietary: { egg_free: "unknown" },
    });
    expect(eligible(toEligibilityDish(bad), makeRules(["egg_free"])).ok).toBe(false);
    expect(eligible(toEligibilityDish(bad), makeRules([])).ok).toBe(true);
    expect(eligible(toEligibilityDish(STACK_FAV), makeRules(["egg_free"])).ok).toBe(true);
  });
});
