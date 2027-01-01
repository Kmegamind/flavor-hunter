// Issue 424, AC-11-113 [safety] (docs/features/11-data-model.md): a text and its canonically equivalent spellings
// (Unicode NFC and NFD) give the same lexicon words in TypeScript, as in SQL and Python
// (pipeline/tests/test_nfc_parity_424.py holds the SQL and Python side of the same cases).
// Tests 1 (words), 3 (TypeScript paths), 4 (property, TypeScript side) and 5 (fail closed, TypeScript side).
// Non-ASCII test text is written as Unicode escapes.
import { describe, expect, it } from "vitest";

import { checkRecipe } from "../recipe-check/recipe-check";
import { LEXICON, findTerms, matchesSkip, norm } from "./lexicon";

const nfc = (s: string) => s.normalize("NFC");
const nfd = (s: string) => s.normalize("NFD");

// [NFC spelling, NFD spelling, the words every side must give]
const PAIRS: readonly [string, string, string][] = [
  ["cr\u00e8me fra\u00eeche", "cre\u0300me frai\u0302che", "creme fraiche"],
  ["n\u01b0\u1edbc m\u1eafm", "nu\u031bo\u031b\u0301c ma\u0306\u0301m", "nuoc mam"],
  ["m\u1eafm t\u00f4m", "ma\u0306\u0301m to\u0302m", "mam tom"],
  ["jalape\u00f1o", "jalapen\u0303o", "jalapeno"],
];

describe("AC-11-113 Tests 1: words", () => {
  it.each(PAIRS)("the pair is the NFC and NFD spelling of one text (%s)", (a, b) => {
    expect(nfc(a)).toBe(a);
    expect(nfd(a)).toBe(b);
    expect(a).not.toBe(b);
  });

  it.each(PAIRS)("norm gives the listed words for both spellings (%s)", (a, b, want) => {
    expect([norm(a), norm(b)]).toEqual([want, want]);
  });
});

// Letters whose NFD starts with a special letter of `norm` (U+00C6, U+00E6, U+00D8, U+00F8) and a mark: `norm` maps the
// special letters BEFORE its NFKD step, so it reads the NFD spelling as "ae" / "o" and the NFC spelling as "\u00e6" /
// "\u00f8" (found by the test writer of issue 424; Python `fold` does the same). AC-11-113 Rule asks
// norm(t) = norm(NFC(t)) for every t.
// Since spec 1f39d26 (AC-11-113 Where, test 1) the special-letter map runs after NFKD: both spellings give ae / o.
const SPECIAL_WANT: readonly [string, string][] = [
  ["\u01e2", "ae"], ["\u01e3", "ae"], ["\u01fc", "ae"], ["\u01fd", "ae"], ["\u01fe", "o"], ["\u01ff", "o"],
];
// AC-11-113 Where: the five compatibility forms whose NFKD is a special letter
const COMPAT_WANT: readonly [string, string][] = [
  ["\u{1d2d}", "ae"], ["\u{10783}", "ae"], ["\u{a7f9}", "oe"], ["\u{107a2}", "o"], ["\u{1d6a4}", "i"],
];

describe("AC-11-113 Rule: every code point", () => {
  it.each(SPECIAL_WANT)("norm reads the composed special letter %s like its NFD spelling (%s)", (letter, want) => {
    const text = `smo${letter}rrebrod`;
    expect(norm(nfd(text))).toBe(norm(text));
    expect(norm(text)).toBe(`smo${want}rrebrod`);
  });

  it.each(COMPAT_WANT)("norm folds the compatibility form %s to %s", (char, want) => {
    expect(norm(char)).toBe(want);
    expect(norm(`egg ${char} egg`)).toBe(`egg ${want} egg`);
  });

  it("norm(NFD(c)) = norm(c) for every code point c whose NFD differs from c", () => {
    const bad: string[] = [];
    for (let cp = 0xa0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      const d = nfd(c);
      if (d !== c && norm(d) !== norm(c)) bad.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("AC-11-113 Tests 3: TypeScript paths", () => {
  it("findTerms with the fish rule's hidden forms finds nuoc mam in the NFD and the NFC text", () => {
    const fish = LEXICON.rules.fish;
    for (const text of ["n\u01b0\u1edbc m\u1eafm dipping sauce", "nu\u031bo\u031b\u0301c ma\u0306\u0301m dipping sauce"]) {
      expect(findTerms(text, fish.hidden_forms, fish.exceptions)).toContain("nuoc mam");
    }
  });

  it("matchesSkip matches an NFD ingredient with an NFC skip term and the other way round", () => {
    expect(matchesSkip("jalapen\u0303o peppers", "jalape\u00f1o")).toBe(true);
    expect(matchesSkip("jalape\u00f1o peppers", "jalapen\u0303o")).toBe(true);
  });

  it("the recipe checker reports the same dairy violation for an NFD line as for its NFC twin", () => {
    const strip = (line: string) => {
      const r = checkRecipe([line], { dietary: ["dairy_free"], skipTerms: [] });
      return {
        ok: r.ok,
        rulesHit: r.rulesHit,
        violations: r.violations.map((v) => (v.kind === "rule" ? { kind: v.kind, rule: v.rule, term: v.term } : v)),
      };
    };
    const decomposed = strip("2 tbsp cre\u0300me frai\u0302che");
    const composed = strip("2 tbsp cr\u00e8me fra\u00eeche");
    expect(composed).toEqual({
      ok: false,
      rulesHit: ["dairy_free"],
      violations: [{ kind: "rule", rule: "dairy_free", term: "creme fraiche" }],
    });
    expect(decomposed).toEqual(composed);
  });
});

describe("AC-11-113 Tests 5: fail closed", () => {
  it("an NFD text keeps every word its own list item: bacon for pork and halal; its NFC twin gives none", () => {
    for (const key of ["pork", "halal"]) {
      const e = LEXICON.rules[key];
      const terms = [...e.terms, ...e.hidden_forms];
      expect(findTerms("turkey bacon, jalapen\u0303o", terms, e.exceptions)).toEqual(["bacon"]);
      expect(findTerms("turkey bacon, jalape\u00f1o", terms, e.exceptions)).toEqual([]);
    }
  });
});

// ------------------------------------------------------------------------------- Tests 4: property

const PROPERTY_SEED = 4242026;
const PROPERTY_N = 20_000;

/** mulberry32: a small seeded generator, so the strings are the same on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCodePoint(a + i));

/**
 * Random strings of 1 to 8 tokens from the alphabet of AC-11-103 test 3: Latin letters with and without accents
 * (Vietnamese letters with two marks among them), combining marks, CJK, digits, ASCII punctuation, separators and
 * joiners.
 */
function propertyStrings(seed: number, n: number): string[] {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const ascii = [...range(0x41, 0x5a), ...range(0x61, 0x7a)];
  const latin = [...ascii, ...range(0xc0, 0x24f).filter((c) => /\p{L}/u.test(c)), ...range(0x1e00, 0x1eff)];
  const vietnamese = range(0x1ea0, 0x1ef9);
  const combining = [...range(0x300, 0x36f), ...range(0x1ab0, 0x1abe), ...range(0x20d0, 0x20f0)];
  const punct = [..."!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"];
  const named = [" ", "\t", "-", "'", "\u2010", "\u2011", "\u2018", "\u2019", "\u2013", "\u00a0", "\u3000", "\u3001",
    "\uff0c", "\u00b7", "\n", "&"];
  const word = (chars: readonly string[]) => {
    let w = Array.from({ length: int(1, 6) }, () => pick(chars)).join("");
    if (r() < 0.4) {
      const i = int(0, w.length);
      w = w.slice(0, i) + Array.from({ length: int(1, 2) }, () => pick(combining)).join("") + w.slice(i);
    }
    return w;
  };
  const makers: (() => string)[] = [
    () => word(latin),
    () => word(vietnamese),
    () => Array.from({ length: int(1, 3) }, () => String.fromCodePoint(int(0x4e00, 0x9fff))).join(""),
    () => pick(combining),
    () => String(int(0, 999)),
    () => pick(punct),
    () => pick(named),
  ];
  const glue = ["", " ", " ", "-", ", "];
  return Array.from({ length: n }, () =>
    Array.from({ length: int(1, 8) }, () => pick(makers)() + pick(glue)).join(""),
  );
}

describe("AC-11-113 Tests 4: property", () => {
  it(`norm(NFD(s)) = norm(NFC(s)) on ${PROPERTY_N} seeded strings (seed ${PROPERTY_SEED})`, () => {
    const texts = propertyStrings(PROPERTY_SEED, PROPERTY_N);
    console.log(`#424 property test: seed ${PROPERTY_SEED}, ${texts.length} strings`);
    expect(texts.length).toBeGreaterThanOrEqual(20_000);
    expect(texts.filter((s) => nfd(s) !== nfc(s)).length).toBeGreaterThan(PROPERTY_N / 4);
    const bad = texts.filter((s) => norm(nfd(s)) !== norm(nfc(s)));
    expect(bad.slice(0, 5)).toEqual([]);
  });
});
