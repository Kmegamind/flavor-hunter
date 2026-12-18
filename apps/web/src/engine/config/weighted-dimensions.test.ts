// Issue #43, AC-11-23: one list of weighted dimensions, each with a recorded pass (or coarse) verdict.
// data/seed/engine_config.json is that list; the pipeline loads it into public.engine_config.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { FLAVOUR_DIMENSIONS } from "../types";
import { DEFAULT_ENGINE_CONFIG, EXCLUDED_FROM_WEIGHTS } from "../profile/config";
import { parseVerifiedEngineConfig, verdictByRule } from "./weighted-dimensions";

const repo = path.resolve(__dirname, "../../../../..");
const seedText = readFileSync(path.join(repo, "data/seed/engine_config.json"), "utf8");
interface Seed {
  dimensionWeights: Record<string, number>;
  studies: Record<string, unknown>;
  verdicts: Record<string, Record<string, unknown>>;
  offVector: Record<string, string>;
}
const seed = (): Seed => JSON.parse(seedText) as Seed;

describe("data/seed/engine_config.json (AC-11-23)", () => {
  it("parses, and is the same configuration as DEFAULT_ENGINE_CONFIG (one list, not two)", () => {
    const { config } = parseVerifiedEngineConfig(seed());
    expect(config).toEqual(DEFAULT_ENGINE_CONFIG);
  });

  it("gives every weighted dimension a recorded pass or coarse verdict from a listed study", () => {
    const { config, verdicts } = parseVerifiedEngineConfig(seed());
    const weighted = Object.keys(config.dimensionWeights);
    expect(weighted.length).toBeGreaterThan(0);
    for (const dim of weighted) {
      const v = verdicts[dim as keyof typeof verdicts];
      expect(v, dim).toBeDefined();
      expect(["pass", "coarse"]).toContain(v!.verdict);
      expect(seed().studies[v!.study], dim).toBeDefined();
    }
  });

  it("records a verdict for all 17 dimensions, each matching the pre-registered rule for its α and CI", () => {
    const { verdicts } = parseVerifiedEngineConfig(seed());
    expect(Object.keys(verdicts).sort()).toEqual([...FLAVOUR_DIMENSIONS].sort());
    for (const v of Object.values(verdicts)) expect(v.verdict).toBe(verdictByRule(v.alpha, v.ciLow));
  });

  it("keeps serving temperature and bitter off the vector, with the reason recorded", () => {
    const { config, offVector } = parseVerifiedEngineConfig(seed());
    for (const dim of EXCLUDED_FROM_WEIGHTS) {
      expect(config.dimensionWeights[dim]).toBeUndefined();
      expect(offVector[dim]).toMatch(/owner/);
    }
  });
});

describe("verdictByRule (#21 pre-registered rule)", () => {
  it.each([
    [0.9, 0.7, "pass"],
    [0.8, 0.667, "pass"],
    [0.85, 0.6, "coarse"],
    [0.7, 0.6, "coarse"],
    [0.667, 0.5, "coarse"],
    [0.66, 0.5, "fail"],
  ])("α %s, CI low %s → %s", (alpha, ciLow, verdict) => {
    expect(verdictByRule(alpha, ciLow)).toBe(verdict);
  });
});

describe("parseVerifiedEngineConfig rejects a list without evidence", () => {
  it("a weighted dimension with no verdict", () => {
    const raw = seed();
    delete raw.verdicts.umami;
    expect(() => parseVerifiedEngineConfig(raw)).toThrow(/umami.*no recorded verdict/);
  });

  it("a weighted dimension whose verdict is fail", () => {
    const raw = seed();
    raw.verdicts.umami = { ...raw.verdicts.umami, verdict: "fail", alpha: 0.5, ciLow: 0.4 };
    expect(() => parseVerifiedEngineConfig(raw)).toThrow(/umami.*fail/);
  });

  it("a verdict that does not follow the rule for its α", () => {
    const raw = seed();
    raw.verdicts.umami = { ...raw.verdicts.umami, alpha: 0.7, ciLow: 0.6, ciHigh: 0.8 };
    expect(() => parseVerifiedEngineConfig(raw)).toThrow(/umami.*rule/);
  });

  it("a weighted coarse dimension without coarse bins", () => {
    const raw = seed();
    raw.verdicts.salty = { ...raw.verdicts.salty, verdict: "coarse", alpha: 0.75, ciLow: 0.65 };
    expect(() => parseVerifiedEngineConfig(raw)).toThrow(/salty.*coarse.*bins/);
  });

  it("a verdict citing a study that is not listed", () => {
    const raw = seed();
    raw.verdicts.umami = { ...raw.verdicts.umami, study: "made-up" };
    expect(() => parseVerifiedEngineConfig(raw)).toThrow(/umami.*made-up/);
  });

  it("an unknown dimension in verdicts", () => {
    const raw = seed();
    raw.verdicts.crunchiness = raw.verdicts.umami;
    expect(() => parseVerifiedEngineConfig(raw)).toThrow(/unknown dimension crunchiness/);
  });

  it("weight on serving_temp or bitter, even with a pass verdict", () => {
    for (const dim of EXCLUDED_FROM_WEIGHTS) {
      const raw = seed();
      raw.dimensionWeights[dim] = 1;
      expect(() => parseVerifiedEngineConfig(raw)).toThrow(new RegExp(dim));
    }
  });

  it("serving_temp or bitter without a recorded reason for being off the vector", () => {
    const raw = seed();
    delete raw.offVector.bitter;
    expect(() => parseVerifiedEngineConfig(raw)).toThrow(/bitter.*offVector/);
  });
});
