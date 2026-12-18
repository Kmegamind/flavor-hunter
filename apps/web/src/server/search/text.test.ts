/**
 * Issue #52: the name rules the catalog search shares with the pipeline matcher. Expected values were produced by
 * pipeline/src/flavor_pipeline/normalize.py and match/tiers.py (rapidfuzz), so a drift between the two shows here.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { fuzzyScore, key, norm, ratio, stripParens, tokenSortRatio, variantsOf } from "./text";

describe("norm and key (same as flavor_pipeline.normalize)", () => {
  it.each([
    ["Crème Brûlée", "creme brulee", "cremebrulee"],
    ["Phở Bò", "pho bo", "phobo"],
    ["Fish & Chips", "fish and chips", "fishandchips"],
    ["Smørrebrød", "smorrebrod", "smorrebrod"],
    ["Xiao long bao (soup dumplings)", "xiao long bao soup dumplings", "xiaolongbaosoupdumplings"],
    ["Shepherd’s pie", "shepherds pie", "shepherdspie"],
    ["Đậu hũ", "dau hu", "dauhu"],
    ["  Mapo_tofu!! ", "mapo tofu", "mapotofu"],
    // Hangul stays decomposed into jamo, as in Python (both sides of a comparison are normalised the same way)
    ["비빔밥", "비빔밥".normalize("NFKD"), "비빔밥".normalize("NFKD")],
    ["ラーメン", "ラーメン", "ラーメン"],
    ["", "", ""],
  ])("%j -> %j / %j", (input, normed, keyed) => {
    expect(norm(input)).toBe(normed);
    expect(key(input)).toBe(keyed);
  });

  it("strips bracketed parts", () => {
    expect(stripParens("Manti (Central Asian)")).toBe("Manti");
  });

  it("lists a name's variants, dropping keys shorter than 3 characters", () => {
    expect([...variantsOf("Kaya toast / roti kaya")].sort()).toEqual([
      "Kaya toast",
      "Kaya toast / roti kaya",
      "roti kaya",
    ]);
    expect([...variantsOf("Xiao long bao (soup dumplings)")].sort()).toEqual([
      "Xiao long bao",
      "Xiao long bao (soup dumplings)",
    ]);
    expect([...variantsOf("Pho / Bo")].sort()).toEqual(["Pho", "Pho / Bo"]);
  });
});

describe("fuzzy score (same as rapidfuzz in match/tiers.py)", () => {
  it.each([
    ["bibimbap", "bibimbop", 87.5, 87.5, 87.5],
    ["pad thai", "phad thai", 94.11764705882352, 94.11764705882352, 94.11764705882352],
    ["kimchi jjigae", "kimchi jigae", 96, 96, 96],
    ["chicken tikka masala", "tikka masala chicken", 60, 100, 100],
    ["hot pot", "hotpot", 92.3076923076923, 92.3076923076923, 100],
    ["ramen", "ramne", 80, 80, 80],
  ])("%j vs %j", (a, b, r, tsr, score) => {
    expect(ratio(a, b)).toBeCloseTo(r, 9);
    expect(tokenSortRatio(a, b)).toBeCloseTo(tsr, 9);
    expect(fuzzyScore(a, b)).toBeCloseTo(score, 9);
  });

  it("scores two empty strings as identical", () => {
    expect(ratio("", "")).toBe(100);
  });
});
