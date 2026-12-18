// Taste fit (issue 148): how weighted dimensions enter ranking, and coarse bins for hardness and elasticity.
import { describe, expect, it } from "vitest";

import type { FlavourVector } from "../types";
import { DEFAULT_ENGINE_CONFIG, parseEngineConfig } from "./config";
import { rankingValue, tasteFit } from "./fit";
import { buildProfile } from "./profile";
import { baseInput, flavour, priorRows } from "./test-fixtures";

const hardnessOnly = parseEngineConfig({
  version: "t",
  dimensionWeights: { hardness: 1 },
  coarseBins: { hardness: [0.35, 0.65] },
});
const hardnessAndUmami = parseEngineConfig({
  version: "t",
  dimensionWeights: { hardness: 1, umami: 1 },
  coarseBins: { hardness: [0.35, 0.65] },
});
const profile = buildProfile(baseInput({ regionPriors: priorRows("East Asia", 0.5, 0.1) }), DEFAULT_ENGINE_CONFIG);

describe("rankingValue", () => {
  it("maps a binned dimension to its bin centre", () => {
    expect(rankingValue("hardness", 0.4, hardnessOnly)).toBeCloseTo(0.5, 10);
    expect(rankingValue("hardness", 0.6, hardnessOnly)).toBeCloseTo(0.5, 10);
    expect(rankingValue("hardness", 0.2, hardnessOnly)).toBeCloseTo(0.175, 10);
    expect(rankingValue("hardness", 0.65, hardnessOnly)).toBeCloseTo(0.825, 10);
    expect(rankingValue("hardness", 1, hardnessOnly)).toBeCloseTo(0.825, 10);
  });

  it("passes an unbinned dimension through", () => {
    expect(rankingValue("umami", 0.43, hardnessOnly)).toBe(0.43);
  });
});

describe("tasteFit", () => {
  it("does not separate two dishes in the same hardness bin", () => {
    const a = tasteFit(profile, flavour({ hardness: 0.4 }), hardnessOnly);
    const b = tasteFit(profile, flavour({ hardness: 0.62 }), hardnessOnly);
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it("does not separate them when other dimensions are weighted too", () => {
    const a = tasteFit(profile, flavour({ hardness: 0.36, umami: 0.5 }), hardnessAndUmami);
    const b = tasteFit(profile, flavour({ hardness: 0.55, umami: 0.5 }), hardnessAndUmami);
    expect(a).toBe(b);
  });

  it("does separate two dishes in different hardness bins", () => {
    const same = tasteFit(profile, flavour({ hardness: 0.5 }), hardnessOnly)!;
    const other = tasteFit(profile, flavour({ hardness: 0.9 }), hardnessOnly)!;
    expect(same).toBeGreaterThan(other);
  });

  it("ranks a dish nearer the sweet spot higher on a fine dimension", () => {
    const near = tasteFit(profile, flavour({ umami: 0.52 }), DEFAULT_ENGINE_CONFIG)!;
    const far = tasteFit(profile, flavour({ umami: 0.95 }), DEFAULT_ENGINE_CONFIG)!;
    expect(near).toBeGreaterThan(far);
  });

  it.each(["serving_temp", "bitter"] as const)("ignores %s under the default config (no weight)", (dim) => {
    const a = tasteFit(profile, flavour({ [dim]: 0 }), DEFAULT_ENGINE_CONFIG);
    const b = tasteFit(profile, flavour({ [dim]: 1 }), DEFAULT_ENGINE_CONFIG);
    expect(a).toBe(b);
  });

  describe.each(["hardness", "elasticity"] as const)("%s under the default config (issue 152)", (dim) => {
    it("is binned: it ranks by bin centre, never by fine value", () => {
      expect(rankingValue(dim, 0.2, DEFAULT_ENGINE_CONFIG)).toBeCloseTo(0.175, 10);
      expect(rankingValue(dim, 0.5, DEFAULT_ENGINE_CONFIG)).toBeCloseTo(0.5, 10);
      expect(rankingValue(dim, 0.9, DEFAULT_ENGINE_CONFIG)).toBeCloseTo(0.825, 10);
    });

    it("does not separate two dishes in the same bin", () => {
      for (const [a, b] of [[0.36, 0.64], [0.0, 0.34], [0.65, 1]]) {
        expect(tasteFit(profile, flavour({ [dim]: a }), DEFAULT_ENGINE_CONFIG)).toBe(
          tasteFit(profile, flavour({ [dim]: b }), DEFAULT_ENGINE_CONFIG),
        );
      }
    });

    it("does separate two dishes in different bins", () => {
      const a = tasteFit(profile, flavour({ [dim]: 0.5 }), DEFAULT_ENGINE_CONFIG)!;
      const b = tasteFit(profile, flavour({ [dim]: 0.9 }), DEFAULT_ENGINE_CONFIG)!;
      expect(a).not.toBe(b);
    });
  });

  it("stays between 0 and 1", () => {
    for (const x of [0, 0.25, 0.5, 0.75, 1]) {
      const f = tasteFit(profile, flavour({}, x), DEFAULT_ENGINE_CONFIG)!;
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThanOrEqual(1);
    }
  });

  it("returns null when no dimension carries weight", () => {
    const none = parseEngineConfig({ version: "none", dimensionWeights: {} });
    expect(tasteFit(profile, flavour(), none)).toBeNull();
  });

  it("skips missing values and returns null when the dish has none on a weighted dimension", () => {
    const partial = { ...flavour(), hardness: Number.NaN } as FlavourVector;
    expect(tasteFit(profile, partial, hardnessOnly)).toBeNull();
    expect(tasteFit(profile, partial, hardnessAndUmami)).toBe(tasteFit(profile, flavour({ hardness: 0.1 }), parseEngineConfig({ version: "u", dimensionWeights: { umami: 1 } })));
  });
});
