// Engine configuration (#40, AC-11-23): ranking weights are data, validated, never hard-coded.
import { describe, expect, it } from "vitest";

import { FLAVOUR_DIMENSIONS } from "../types";
import {
  COARSE_ONLY_DIMENSIONS,
  DEFAULT_ENGINE_CONFIG,
  DEFAULT_PROFILE_CONSTANTS,
  EXCLUDED_FROM_WEIGHTS,
  parseEngineConfig,
} from "./config";

/**
 * The 15 dimensions that passed #21, minus serving_temp and bitter (issue 148): 13 fine dimensions. Hardness and
 * elasticity were "coarse only" and rank in coarse bins (issue 152).
 */
const FINE_13 = [
  "sweet",
  "salty",
  "sour_citrus",
  "sour_ferment",
  "umami",
  "richness",
  "chili_heat",
  "warm_earthy_spice",
  "herbaceous_green",
  "allium_pungent",
  "fracturability",
  "adhesiveness_viscosity",
  "funky_ferment",
];

describe("DEFAULT_ENGINE_CONFIG (issues 148, 152)", () => {
  it("weights the 13 fine dimensions plus hardness and elasticity: 15 in total, each > 0", () => {
    const weighted = Object.keys(DEFAULT_ENGINE_CONFIG.dimensionWeights).sort();
    expect(weighted).toEqual([...FINE_13, "hardness", "elasticity"].sort());
    expect(weighted).toHaveLength(15);
    for (const w of Object.values(DEFAULT_ENGINE_CONFIG.dimensionWeights)) expect(w).toBeGreaterThan(0);
  });

  it("still leaves serving_temp and bitter unweighted", () => {
    for (const dim of EXCLUDED_FROM_WEIGHTS) expect(DEFAULT_ENGINE_CONFIG.dimensionWeights[dim]).toBeUndefined();
  });

  it("weights hardness and elasticity at 1, only through coarse bands of 3 bins at [0.35, 0.65]", () => {
    expect(COARSE_ONLY_DIMENSIONS).toEqual(["hardness", "elasticity"]);
    for (const dim of COARSE_ONLY_DIMENSIONS) {
      expect(DEFAULT_ENGINE_CONFIG.dimensionWeights[dim]).toBe(1);
      expect(DEFAULT_ENGINE_CONFIG.coarseBins[dim]).toEqual([0.35, 0.65]);
    }
  });

  it("bins no fine dimension", () => {
    expect(Object.keys(DEFAULT_ENGINE_CONFIG.coarseBins).sort()).toEqual([...COARSE_ONLY_DIMENSIONS].sort());
  });

  it("has a new version string, so picks record that ranking changed", () => {
    expect(DEFAULT_ENGINE_CONFIG.version).toMatch(/\S/);
    for (const old of ["profile-heuristic-0.1.0+weights-none", "profile-heuristic-0.2.0+weights-llm13-provisional"]) {
      expect(DEFAULT_ENGINE_CONFIG.version).not.toBe(old);
    }
  });

  it("round-trips through parseEngineConfig unchanged", () => {
    expect(parseEngineConfig(JSON.parse(JSON.stringify(DEFAULT_ENGINE_CONFIG)))).toEqual(DEFAULT_ENGINE_CONFIG);
  });
});

describe("parseEngineConfig: coarse bins (issue 148)", () => {
  it("accepts weight on a coarse-only dimension that has bins", () => {
    const config = parseEngineConfig({
      version: "v",
      dimensionWeights: { hardness: 1 },
      coarseBins: { hardness: [0.35, 0.65] },
    });
    expect(config.dimensionWeights).toEqual({ hardness: 1 });
    expect(config.coarseBins).toEqual({ hardness: [0.35, 0.65] });
  });

  it.each(COARSE_ONLY_DIMENSIONS)("rejects weight on %s without coarse bins (fine values never rank)", (dim) => {
    expect(() => parseEngineConfig({ version: "v", dimensionWeights: { [dim]: 1 } })).toThrow(/coarse/);
  });

  it.each([
    ["too few bins (2)", [0.5]],
    ["too many bins (5)", [0.2, 0.4, 0.6, 0.8]],
    ["edges out of order", [0.65, 0.35]],
    ["a repeated edge", [0.35, 0.35]],
    ["an edge at 0", [0, 0.5]],
    ["an edge at 1", [0.5, 1]],
    ["a non-number edge", [0.3, "0.6"]],
  ])("rejects bins with %s", (_label, edges) => {
    expect(() =>
      parseEngineConfig({ version: "v", dimensionWeights: { hardness: 1 }, coarseBins: { hardness: edges } }),
    ).toThrow();
  });

  it("rejects bins on an unknown dimension", () => {
    expect(() => parseEngineConfig({ version: "v", dimensionWeights: {}, coarseBins: { crunch: [0.35, 0.65] } })).toThrow();
  });

  it("defaults to no bins when the row has none", () => {
    expect(parseEngineConfig({ version: "v", dimensionWeights: { umami: 1 } }).coarseBins).toEqual({});
  });

  it("knows every dimension it names", () => {
    for (const dim of COARSE_ONLY_DIMENSIONS) expect(FLAVOUR_DIMENSIONS).toContain(dim);
  });
});

describe("parseEngineConfig", () => {
  it("accepts a validated list of weighted dimensions and keeps the version", () => {
    const config = parseEngineConfig({ version: "v2", dimensionWeights: { umami: 1, chili_heat: 0.5 } });
    expect(config.version).toBe("v2");
    expect(config.dimensionWeights).toEqual({ umami: 1, chili_heat: 0.5 });
  });

  it("fills profile constants from the defaults and lets the config override them", () => {
    const config = parseEngineConfig({ version: "v", dimensionWeights: {}, profile: { favouriteWeight: 5 } });
    expect(config.profile.favouriteWeight).toBe(5);
    expect(config.profile.uncertainBelow).toBe(DEFAULT_PROFILE_CONSTANTS.uncertainBelow);
  });

  it.each([
    ["an unknown dimension", { version: "v", dimensionWeights: { spicy: 1 } }],
    ["a negative weight", { version: "v", dimensionWeights: { umami: -1 } }],
    ["a non-finite weight", { version: "v", dimensionWeights: { umami: Number.NaN } }],
    ["a missing version", { dimensionWeights: {} }],
    ["an empty version", { version: " ", dimensionWeights: {} }],
    ["a non-object", "umami"],
    ["an unknown profile constant", { version: "v", dimensionWeights: {}, profile: { learningRate: 1 } }],
    ["a negative profile constant", { version: "v", dimensionWeights: {}, profile: { favouriteWeight: -1 } }],
  ])("rejects %s", (_label, raw) => {
    expect(() => parseEngineConfig(raw)).toThrow();
  });

  it.each(EXCLUDED_FROM_WEIGHTS)("rejects weight on %s, which stays off the vector until the owner decides (AC-11-23)", (dim) => {
    expect(() => parseEngineConfig({ version: "v", dimensionWeights: { [dim]: 1 } })).toThrow(/owner/);
  });

  it("treats weight 0 as off the list", () => {
    expect(parseEngineConfig({ version: "v", dimensionWeights: { umami: 0 } }).dimensionWeights).toEqual({});
  });
});
