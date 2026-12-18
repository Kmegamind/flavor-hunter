// Engine configuration (#40, AC-11-23): ranking weights are data, validated, never hard-coded.
import { describe, expect, it } from "vitest";

import { DEFAULT_ENGINE_CONFIG, DEFAULT_PROFILE_CONSTANTS, EXCLUDED_FROM_WEIGHTS, parseEngineConfig } from "./config";

describe("DEFAULT_ENGINE_CONFIG", () => {
  it("gives no dimension ranking weight until one passes validation (decisions.md)", () => {
    expect(DEFAULT_ENGINE_CONFIG.dimensionWeights).toEqual({});
  });

  it("carries a version string to store with every pick", () => {
    expect(DEFAULT_ENGINE_CONFIG.version).toMatch(/\S/);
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
