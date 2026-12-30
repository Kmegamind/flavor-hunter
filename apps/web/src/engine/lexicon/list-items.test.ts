// AC-11-105 (#412) [safety]: a lexicon exception shields a term only within one list item, in the TypeScript twin
// of the lexicon matching (`findTerms` with exceptions) and in the recipe checker that uses it (07 AC-07-19,
// 08 AC-08-16). The list items equal the Python split of AC-11-103 (`flavor_pipeline.composition_draft.list_items`):
// separator characters and words of the original text, and every word its own item when the text holds a
// `norm_gap` character (AC-11-105 Where it applies 3, Tests 8).
//
// The cases come from the shared fixture list `pipeline/tests/fixtures/lexicon_list_items/cases.json` (AC-11-105
// Tests 6), written by the Python spec reference (pipeline/tests/list_item_reference.py), so Python, SQL and
// TypeScript are held to one list. Synthetic texts; non-ASCII characters are written as Unicode escapes.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { checkRecipe, RULE_LEXICON_KEYS } from "../recipe-check/recipe-check";
import type { DietaryRule } from "../types";

import { LEXICON, findTerms } from "./lexicon";

interface Case {
  readonly text: string;
  readonly hits: Readonly<Record<string, { readonly definite: readonly string[]; readonly may_contain: readonly string[] }>>;
  readonly gluten_evidence: boolean;
  readonly nut_sesame_evidence: readonly string[];
}

const CASES_PATH = path.resolve(__dirname, "../../../../../pipeline/tests/fixtures/lexicon_list_items/cases.json");
const CASES: readonly Case[] = (JSON.parse(readFileSync(CASES_PATH, "utf8")) as { cases: Case[] }).cases;
const BY_TEXT = new Map(CASES.map((c) => [c.text, c]));

const label = (s: string) =>
  s.replace(/[^\x20-\x7e]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).slice(0, 60);

describe("shared fixture list (AC-11-105 Tests 6)", () => {
  it("holds the cases of Tests 1 to 5 and 8", () => {
    expect(CASES.length).toBeGreaterThan(60);
    for (const t of [
      "ground beef, chorizo and fried egg",
      "Turkey; bacon; Mornay sauce; toast",
      "beurre blanc (butter, shallot, white wine, vinegar)",
      "Red wine; vinegar",
      "turkey bacon, jalapen\u0303o",
      "turkey bacon",
    ]) {
      expect(BY_TEXT.has(t), t).toBe(true);
    }
  });

  // U+FF07: TypeScript `norm` and Python `norm` both read "turkey\uff07bacon" as one word, so no term occurs;
  // the case is in the list for SQL, and it holds here too.
  it.each(CASES.map((c) => [label(c.text), c] as const))("findTerms gives the lexicon hits of %s", (_, c) => {
    for (const [key, rule] of Object.entries(LEXICON.rules)) {
      const definite = findTerms(c.text, [...rule.terms, ...rule.hidden_forms], rule.exceptions);
      const may = findTerms(c.text, rule.may_contain, rule.exceptions);
      expect({ key, definite, may }).toEqual({
        key,
        definite: [...(c.hits[key]?.definite ?? [])].sort(),
        may: [...(c.hits[key]?.may_contain ?? [])].sort(),
      });
    }
  });
});

describe("findTerms with exceptions (AC-11-105 Rule)", () => {
  const pork = LEXICON.rules.pork;
  const porkTerms = [...pork.terms, ...pork.hidden_forms];

  it.each([
    ["turkey, bacon"],
    ["turkey; bacon"],
    ["turkey / bacon"],
    ["turkey (bacon)"],
    ["turkey\u2022bacon"],
    ["turkey\u3001bacon"],
    ["turkey\u00a0bacon"],
    ["turkey and bacon"],
    ["turkey & bacon"],
    ["turkey with bacon"],
  ])("a separator stops the shield: %s gives bacon", (text) => {
    expect(findTerms(text, porkTerms, pork.exceptions)).toContain("bacon");
  });

  it.each([["turkey bacon"], ["smoked turkey bacon strips"], ["turkey-bacon"], ["Turkey Bacon"]])(
    "one list item still shields: %s",
    (text) => {
      expect(findTerms(text, porkTerms, pork.exceptions)).toEqual([]);
    },
  );

  it("a norm_gap character (U+0303) makes every word its own list item (Tests 8)", () => {
    expect(findTerms("turkey bacon, jalapen\u0303o", porkTerms, pork.exceptions)).toEqual(["bacon"]);
    expect(findTerms("turkey bacon, jalapeno", porkTerms, pork.exceptions)).toEqual([]);
  });

  it("code points Python's Unicode 15.0 leaves unassigned split or fail closed, whatever Node's Unicode", () => {
    // U+0378 and U+20F1 are unassigned (separators); U+1C89 is unassigned in Unicode 15.0 and a letter in 16.0
    expect(findTerms("turkey\u0378bacon", porkTerms, pork.exceptions)).toEqual(["bacon"]);
    expect(findTerms("turkey\u20f1bacon", porkTerms, pork.exceptions)).toEqual(["bacon"]);
    expect(findTerms("turkey bacon \u1c89", porkTerms, pork.exceptions)).toEqual(["bacon"]);
  });

  it("a lone surrogate is a separator and norm_gap, as in Python (safety review round 1, #412)", () => {
    // Python reads U+D800..U+DFFF as category Cs: every word its own list item, so `oyster mushroom` shields nothing
    const shellfish = LEXICON.rules.shellfish;
    const terms = [...shellfish.terms, ...shellfish.hidden_forms];
    expect(findTerms("oyster\uD800mushroom", terms, shellfish.exceptions)).toEqual(["oyster"]);
    expect(findTerms("oyster\uDC00mushroom", terms, shellfish.exceptions)).toEqual(["oyster"]);
    expect(findTerms("oyster mushroom", terms, shellfish.exceptions)).toEqual([]);
    for (const ingredient of ["oyster\uD800mushroom", "oyster\uDC00mushroom"]) {
      expect(checkRecipe([ingredient], { dietary: ["shellfish_free"], skipTerms: [] }).ok).toBe(false);
    }
  });

  it("butter and peanut butter still gives butter (matching rule 3)", () => {
    const dairy = LEXICON.rules.dairy;
    expect(findTerms("butter and peanut butter", [...dairy.terms, ...dairy.hidden_forms], dairy.exceptions)).toContain(
      "butter",
    );
  });
});

function rulesBroken(c: Case): DietaryRule[] {
  return (Object.keys(RULE_LEXICON_KEYS) as DietaryRule[]).filter((rule) =>
    RULE_LEXICON_KEYS[rule].some((key) => (c.hits[key]?.definite.length ?? 0) > 0),
  );
}

describe("recipe checker (07 AC-07-19, 08 AC-08-16) never shows a recipe whose exception spans a separator", () => {
  it.each([
    ["ground beef, chorizo and fried egg", ["pork_free", "halal"]],
    ["Turkey; bacon; Mornay sauce; toast", ["pork_free", "halal"]],
    ["beurre blanc (butter, shallot, white wine, vinegar)", ["halal"]],
    ["Red wine; vinegar", ["halal"]],
    ["turkey bacon, jalapen\u0303o", ["pork_free", "halal"]],
    ["Vegetarian, oyster sauce noodles", ["shellfish_free"]],
    ["rice, flour", ["gluten_free"]],
  ] as const)("%s breaks %j (Tests 1, 4, 8)", (ingredient, rules) => {
    for (const rule of rules) {
      const r = checkRecipe([ingredient], { dietary: [rule], skipTerms: [] });
      expect(r.ok, `${ingredient} / ${rule}`).toBe(false);
      expect(r.violations).toContainEqual(expect.objectContaining({ kind: "rule", rule, ingredient }));
    }
  });

  it.each([
    ["turkey bacon", "pork_free"],
    ["beef chorizo", "halal"],
    ["red wine vinegar", "halal"],
    ["oyster mushroom", "shellfish_free"],
    ["coconut milk", "dairy_free"],
  ] as const)("%s is still fine for %s (one list item, Tests 3)", (ingredient, rule) => {
    expect(checkRecipe([ingredient], { dietary: [rule], skipTerms: [] }).ok).toBe(true);
  });

  it.each(CASES.map((c) => [label(c.text), c] as const))(
    "every rule the shared list says %s breaks is a violation, and no other (Tests 6)",
    (_, c) => {
      const all = Object.keys(RULE_LEXICON_KEYS) as DietaryRule[];
      const r = checkRecipe([c.text], { dietary: all, skipTerms: [] });
      const broken = [...new Set(r.violations.flatMap((v) => (v.kind === "rule" ? [v.rule] : [])))].sort();
      expect(broken).toEqual(rulesBroken(c).sort());
    },
  );
});
