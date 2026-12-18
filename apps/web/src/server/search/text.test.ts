/**
 * Issue #52: the name rules the catalog search shares with the pipeline matcher. Expected values were produced by
 * pipeline/src/flavor_pipeline/normalize.py and match/tiers.py (rapidfuzz), so a drift between the two shows here.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { fuzzyScore, isLatin, key, norm, ratio, startsAtWord, stripParens, tokenSortRatio, variantsOf } from "./text";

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

describe("every script keeps its letters (issue #176)", () => {
  // keys produced by flavor_pipeline.normalize.key; Python's norm also splits at Thai and Devanagari vowel signs,
  // the spacing-free key is the same in both
  it.each([
    ["\u6ef7\u8089\u98ef", "\u6ef7\u8089\u98ef"],
    ["\u5364\u8089\u996d", "\u5364\u8089\u996d"],
    ["\u0e1c\u0e31\u0e14\u0e44\u0e17\u0e22", "\u0e1c\u0e14\u0e44\u0e17\u0e22"],
    ["\u092a\u0928\u0940\u0930", "\u092a\u0928\u0930"],
    ["\u304e\u3087\u3046\u3056", "\u304d\u3087\u3046\u3055"],
    ["\u30e9\u30fc\u30e1\u30f3", "\u30e9\u30fc\u30e1\u30f3"],
  ])("%j -> %j", (input, keyed) => {
    expect(key(input)).toBe(keyed);
  });

  it("tells Latin-script text from other scripts", () => {
    expect(isLatin("creme brulee 2")).toBe(true);
    expect(isLatin(norm("Ph\u1edf B\u00f2"))).toBe(true);
    expect(isLatin("\u6ef7\u8089\u98ef")).toBe(false);
    expect(isLatin("pad \u0e44\u0e17\u0e22")).toBe(false);
    expect(isLatin("")).toBe(false);
  });
});

describe("startsAtWord (issue #173)", () => {
  it.each([
    ["chongqing hot pot", "hotpot", true],
    ["chongqing hot pot", "hot pot", true],
    ["chongqing hot pot", "chongqinghot", true],
    ["lancashire hotpot", "hot pot", true],
    ["hong kong china", "kongchina", true],
    ["chongqing hot pot", "otpot", false],
    ["chongqing hot pot", "ot pot", false],
    ["\u6ef7\u8089\u98ef", "\u6ef7\u8089", true],
    ["\u6ef7\u8089\u98ef", "\u8089\u98ef", false],
  ])("%j starts a word with %j: %s", (s, q, expected) => {
    expect(startsAtWord(s, q)).toBe(expected);
  });
});
