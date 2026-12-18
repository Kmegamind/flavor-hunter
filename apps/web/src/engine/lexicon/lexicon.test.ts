// Tests for the TypeScript reader of the shared ingredient lexicon (issue #38).
// The expected normalisations below were produced by the pipeline's `flavor_pipeline.normalize.norm`,
// so these tests pin the TypeScript port to the Python behaviour.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { LEXICON, findTerms, isNumbing, matchesSkip, norm, skipGroup } from "./lexicon";

const LEXICON_PATH = path.resolve(__dirname, "../../../../../data/seed/ingredient_lexicon.json");

describe("lexicon data", () => {
  it("is the seed file itself, not a copy", () => {
    expect(LEXICON).toEqual(JSON.parse(readFileSync(LEXICON_PATH, "utf8")));
  });

  it("has a version, skip synonyms and numbing terms", () => {
    expect(LEXICON.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(LEXICON.skip_synonyms.cilantro).toContain("coriander leaf");
    expect(LEXICON.numbing_terms).toContain("sichuan pepper");
  });
});

describe("norm (same as flavor_pipeline.normalize.norm)", () => {
  it.each([
    ["Crème Fraîche", "creme fraiche"],
    ["Smørrebrød & Øl", "smorrebrod and ol"],
    ["Jalapeño’s", "jalapenos"],
    ["  Coriander-LEAVES ", "coriander leaves"],
    ["Straße_x", "strasse x"],
    ["İstanbul", "istanbul"],
    ["", ""],
  ])("%j -> %j", (input, expected) => {
    expect(norm(input)).toBe(expected);
  });
});

describe("findTerms (matching rules 2 and 3)", () => {
  it("matches whole words with an optional plural", () => {
    expect(findTerms("dried chilies and sichuan peppercorns", ["sichuan peppercorn"])).toEqual(["sichuan peppercorn"]);
    expect(findTerms("olives", ["olive"])).toEqual(["olive"]);
    expect(findTerms("anchovies", ["anchovy"])).toEqual(["anchovy"]);
  });

  it("does not match inside a longer word", () => {
    expect(findTerms("malay curry", ["mala"])).toEqual([]);
    expect(findTerms("corned beef", ["corn"])).toEqual([]);
  });

  it("ignores an occurrence inside an exception", () => {
    expect(findTerms("oyster mushroom", ["oyster"], ["oyster mushroom"])).toEqual([]);
    expect(findTerms("oyster mushroom and oysters", ["oyster"], ["oyster mushroom"])).toEqual(["oyster"]);
  });

  it("normalises the text before matching", () => {
    expect(findTerms("Timur (Sichuan Pepper)", ["timur", "sichuan pepper"]).sort()).toEqual(["sichuan pepper", "timur"]);
  });
});

describe("skip terms (AC-07-12)", () => {
  it("cilantro stands for its whole synonym group, from any member", () => {
    expect(skipGroup("cilantro")).toContain("coriander leaf");
    expect(skipGroup("Coriander Leaf")).toContain("cilantro");
  });

  it("a term without a synonym group stands for itself, normalised", () => {
    expect(skipGroup("  Olive ")).toEqual(["olive"]);
    expect(skipGroup("   ")).toEqual([]);
  });

  it("cilantro matches coriander leaves but not ground coriander seed", () => {
    expect(matchesSkip("coriander leaves", "cilantro")).toBe(true);
    expect(matchesSkip("fresh coriander", "cilantro")).toBe(true);
    expect(matchesSkip("ground coriander seed", "cilantro")).toBe(false);
  });
});

describe("numbing terms (AC-07-11)", () => {
  it.each(["sichuan peppercorns", "timur-tomato achar", "sansho pepper", "jambu leaves (tingling)", "mala broth"])(
    "%s is numbing",
    (ingredient) => {
      expect(isNumbing(ingredient)).toBe(true);
    },
  );

  it.each(["black pepper", "malay curry paste", "white peppercorns"])("%s is not numbing", (ingredient) => {
    expect(isNumbing(ingredient)).toBe(false);
  });
});
