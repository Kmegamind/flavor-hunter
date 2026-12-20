/**
 * Issue #98 (AC-08-22): a generated native name is kept only if its script matches its BCP 47 tag. Same cases as
 * pipeline/tests/test_scripts.py, so the app and the pipeline apply one rule. Native text is written as Unicode
 * escapes (English-only rule for committed files).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { LANGUAGE_SCRIPTS, bcp47, scriptMatches, scriptsOf } from "./script";

const LU_ROU_FAN_HANT = "\u6ef7\u8089\u98ef";
const LU_ROU_FAN_HANS = "\u5364\u8089\u996d";
const RAMEN_KATA = "\u30e9\u30fc\u30e1\u30f3";
const BIBIMBAP = "\ube44\ube54\ubc25";
const PAD_THAI = "\u0e1c\u0e31\u0e14\u0e44\u0e17\u0e22";
const BORSCHT = "\u0431\u043e\u0440\u0449";
const RAWON_JAVANESE = "\ua9ab\ua9ae\ua9ba\ua9b4\ua9a4\ua9c0";

describe("scriptsOf", () => {
  it.each([
    [LU_ROU_FAN_HANT, ["Han"]],
    [RAMEN_KATA, ["Kana"]],
    ["\u304a\u597d\u307f\u713c\u304d", ["Han", "Kana"]],
    [BIBIMBAP, ["Hangul"]],
    [PAD_THAI, ["Thai"]],
    [BORSCHT, ["Cyrillic"]],
    ["Pot-au-feu 2", ["Latin"]],
    ["Ph\u1edf b\u00f2", ["Latin"]],
    [RAWON_JAVANESE, ["Javanese"]],
    ["123 - !", []],
  ])("%s is written in %j", (text, expected) => {
    expect([...scriptsOf(text)].sort()).toEqual([...expected].sort());
  });
});

describe("bcp47", () => {
  it.each([
    ["zh", "zh"],
    ["zh-hant", "zh-Hant"],
    ["zh-tw", "zh-TW"],
    ["nan-latn-tailo", "nan-Latn-tailo"],
    ["pt-br", "pt-BR"],
    ["JA", "ja"],
  ])("%s -> %s", (code, tag) => expect(bcp47(code)).toBe(tag));

  it.each(["", "not a tag", "simple", "x"])("%j is not a tag", (code) => expect(bcp47(code)).toBeNull());
});

describe("scriptMatches (AC-08-22)", () => {
  it.each([
    [LU_ROU_FAN_HANT, "zh-Hant", true],
    [LU_ROU_FAN_HANS, "zh", true],
    [LU_ROU_FAN_HANT, "yue", true],
    ["Lu rou fan", "zh", false],
    ["lu rou fan", "zh-Latn-pinyin", true],
    [RAMEN_KATA, "ja", true],
    ["\u304a\u597d\u307f\u713c\u304d", "ja", true],
    [BIBIMBAP, "ko", true],
    [BIBIMBAP, "ja", false],
    [PAD_THAI, "th", true],
    ["Pad thai", "th", false],
    [BORSCHT, "uk", true],
    [BORSCHT, "fr", false],
    ["Pot-au-feu", "fr", true],
    ["Djuve\u010d", "sr-Latn", true],
    ["\u040f\u0443\u0432\u0435\u0447", "sr", true],
    [RAWON_JAVANESE, "jv", true],
    ["Rawon", "jv", true],
    ["123", "fr", false],
    [LU_ROU_FAN_HANT + " Lu", "zh", false],
    [LU_ROU_FAN_HANT, "not a tag", false],
  ])("%s under %s -> %s", (text, tag, ok) => expect(scriptMatches(text, tag)).toBe(ok));
});

describe("the language table", () => {
  it("is the pipeline's table (pipeline/src/flavor_pipeline/scripts.py LANGUAGE_SCRIPTS)", () => {
    // The languages the Python table names (directly or through CHINESE_LANGUAGES) are exactly ours, so a language
    // added or removed there fails here until ./script.ts follows.
    const py = readFileSync(resolve(__dirname, "../../../../../../pipeline/src/flavor_pipeline/scripts.py"), "utf-8");
    const block = py.slice(py.indexOf("CHINESE_LANGUAGES ="), py.indexOf("# BCP 47 script subtag"));
    const quoted = new Set([...block.matchAll(/"([a-z]{2,3})"/g)].map((m) => m[1]));
    expect(quoted.size).toBeGreaterThan(80);
    expect(Object.keys(LANGUAGE_SCRIPTS).sort()).toEqual([...quoted].sort());
    for (const lang of quoted) expect(LANGUAGE_SCRIPTS, lang).toHaveProperty(lang);
  });
});
