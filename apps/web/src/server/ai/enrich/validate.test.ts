/**
 * Issue #98: checks on generated enrichment (docs/features/08-ai.md AC-08-22). A native name is kept only if its
 * script matches its language tag and it differs from the English name; a description follows the banned-term rule
 * of reasons and stays one neutral line.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { MAX_DESCRIPTION_WORDS, checkNativeName, descriptionCheck, validateDescription } from "./validate";

const PAD_THAI = "\u0e1c\u0e31\u0e14\u0e44\u0e17\u0e22";
const BIBIMBAP = "\ube44\ube54\ubc25";

describe("checkNativeName (AC-08-22)", () => {
  it("keeps a name whose script matches its tag, with the tag in BCP 47 form", () => {
    expect(checkNativeName({ name: ` ${PAD_THAI} `, lang: "TH" }, "Pad thai")).toEqual({
      ok: true,
      name: PAD_THAI,
      lang: "th",
    });
  });

  it("rejects a name whose script does not match the tag", () => {
    expect(checkNativeName({ name: BIBIMBAP, lang: "ja" }, "Bibimbap")).toEqual({ ok: false, why: "script_mismatch" });
    expect(checkNativeName({ name: "Pad thai", lang: "th" }, "Thai noodles")).toEqual({
      ok: false,
      why: "script_mismatch",
    });
  });

  it("rejects a name that is the English name again (case, spaces and accents ignored)", () => {
    expect(checkNativeName({ name: "Pot au feu", lang: "fr" }, "Pot-au-feu")).toEqual({ ok: false, why: "same_as_english" });
    expect(checkNativeName({ name: "Pot-au-feu", lang: "fr" }, "Beef stew")).toEqual({
      ok: true,
      name: "Pot-au-feu",
      lang: "fr",
    });
  });

  it("rejects an empty name or a missing or malformed tag", () => {
    expect(checkNativeName({ name: "", lang: "th" }, "Pad thai")).toEqual({ ok: false, why: "missing" });
    expect(checkNativeName({ name: PAD_THAI, lang: null }, "Pad thai")).toEqual({ ok: false, why: "missing" });
    expect(checkNativeName({ name: PAD_THAI, lang: "thai language" }, "Pad thai")).toEqual({
      ok: false,
      why: "script_mismatch",
    });
  });
});

describe("validateDescription", () => {
  it("accepts one neutral line", () => {
    expect(validateDescription("Stir-fried rice noodles with tamarind, fish sauce and crushed peanuts.")).toBe("ok");
    expect(validateDescription("A slow-cooked beef broth. Served with bread on the side.")).toBe("ok");
  });

  it.each([
    "An exotic noodle dish with peanuts.",
    "A weird but tasty soup.",
    "Surprisingly light rice noodles.",
    "An acquired taste for many.",
    "Our AI picked this soup.",
    "A 95% match for spicy food.",
  ])("discards a banned term: %s", (text) => expect(validateDescription(text)).toBe("banned_term"));

  it("discards text addressed to the reader or written as the app", () => {
    expect(validateDescription("You will love these noodles.")).toBe("invalid");
    expect(validateDescription("We think this soup is warming.")).toBe("invalid");
  });

  it("discards text that is not one line", () => {
    expect(validateDescription("")).toBe("invalid");
    expect(validateDescription("Rice noodles.\nWith peanuts.")).toBe("invalid");
    expect(validateDescription("One. Two. Three sentences here.")).toBe("invalid");
    expect(validateDescription(`${Array.from({ length: MAX_DESCRIPTION_WORDS + 1 }, () => "word").join(" ")}.`)).toBe(
      "invalid",
    );
  });
});

// Issue #374 (docs/features/08-ai.md AC-08-29): the description check also names the rule that failed, so the
// `ai_call` event can count `description.<rule>` codes. Interface these tests fix:
//   descriptionCheck(raw) -> { verdict: DescriptionVerdict; rule: "multi_line" | "empty" | "banned_term" |
//                              "sentences" | "too_long" | "not_neutral" | null }
// `verdict` is always validateDescription(raw); `rule` is null exactly when the verdict is "ok", otherwise the first
// check that fails, in the order validate.ts runs them (multi_line, empty, banned_term, sentences, too_long,
// not_neutral).
describe("descriptionCheck (AC-08-29)", () => {
  const words = (n: number, word = "rice") => `${Array.from({ length: n }, () => word).join(" ")}.`;

  it("passes a good description with no rule", () => {
    expect(descriptionCheck("Stir-fried rice noodles with tamarind, fish sauce and crushed peanuts.")).toEqual({
      verdict: "ok",
      rule: null,
    });
  });

  it.each([
    ["multi_line", "Rice noodles.\nWith peanuts.", "invalid"],
    ["empty", "", "invalid"],
    ["empty", "   ", "invalid"],
    ["banned_term", "An exotic noodle dish with peanuts.", "banned_term"],
    ["sentences", "Noodles. Broth. Pork on top.", "invalid"],
    ["sentences", "...", "invalid"],
    ["too_long", words(MAX_DESCRIPTION_WORDS + 1), "invalid"],
    ["not_neutral", "Noodles you eat with chopsticks.", "invalid"],
    ["not_neutral", "Our favourite rice noodles.", "invalid"],
  ] as const)("names rule %s for %j", (rule, text, verdict) => {
    expect(descriptionCheck(text)).toEqual({ verdict, rule });
  });

  it("names only the first failing rule, in validate.ts order", () => {
    // multi_line before not_neutral
    expect(descriptionCheck("You eat it hot.\nWith bread.")).toEqual({ verdict: "invalid", rule: "multi_line" });
    // banned_term before sentences, too_long and not_neutral
    expect(descriptionCheck(`An exotic dish you share. ${words(MAX_DESCRIPTION_WORDS + 1)} Third one.`)).toEqual({
      verdict: "banned_term",
      rule: "banned_term",
    });
    // sentences before too_long
    expect(descriptionCheck(`One. Two. ${words(MAX_DESCRIPTION_WORDS + 1)}`)).toEqual({ verdict: "invalid", rule: "sentences" });
    // too_long before not_neutral
    expect(descriptionCheck(words(MAX_DESCRIPTION_WORDS + 1, "you"))).toEqual({ verdict: "invalid", rule: "too_long" });
  });

  it("always gives the same verdict as validateDescription", () => {
    for (const text of [
      "",
      "Rice noodles.\nWith peanuts.",
      "An exotic noodle dish with peanuts.",
      "A 95% match for spicy food.",
      "One. Two. Three sentences here.",
      words(MAX_DESCRIPTION_WORDS + 1),
      "You will love these noodles.",
      "A slow-cooked beef broth. Served with bread on the side.",
    ]) {
      expect(descriptionCheck(text).verdict).toBe(validateDescription(text));
    }
  });
});
