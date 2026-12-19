import { describe, expect, it } from "vitest";

import type { FlavourGrammar, GrammarIngredient } from "../../engine/types";
import { cookMeta, eatOutMeta, keyIngredientCount, metaLine, type MetaInput } from "./meta";

const ing = (ingredient: string, optional = false): GrammarIngredient => ({ ingredient, prominence: 1, drives: [], optional });

const grammar = (base: number, body: number, accent: number): FlavourGrammar => ({
  base: Array.from({ length: base }, (_, i) => ing(`base ${i}`)),
  body: Array.from({ length: body }, (_, i) => ing(`body ${i}`)),
  accent: Array.from({ length: accent }, (_, i) => ing(`accent ${i}`)),
});

const input = (over: Partial<MetaInput> = {}): MetaInput => ({
  makeTimeMin: null,
  homeMakeDifficulty: null,
  eatOutUs: null,
  flavourGrammar: grammar(2, 3, 1),
  ...over,
});

describe("Cook at home meta line (AC-02-15)", () => {
  it("shows time and difficulty when practicality data exists", () => {
    expect(cookMeta(input({ makeTimeMin: 35, homeMakeDifficulty: 1 }))).toEqual({ icon: "clock", text: "35 min · Easy" });
    expect(cookMeta(input({ makeTimeMin: 90, homeMakeDifficulty: 3 }))!.text).toBe("90 min · A project");
  });

  it("maps the 0-3 difficulty scale onto three words", () => {
    const words = [0, 1, 2, 3].map((d) => cookMeta(input({ makeTimeMin: 20, homeMakeDifficulty: d as 0 | 1 | 2 | 3 }))!.text);
    expect(words).toEqual(["20 min · Easy", "20 min · Easy", "20 min · Some effort", "20 min · A project"]);
  });

  it("falls back to '{n} key ingredients · …' when the time is unknown", () => {
    expect(cookMeta(input())).toEqual({ icon: "basket", text: "5 key ingredients · Easy" });
    expect(cookMeta(input({ homeMakeDifficulty: 2 }))!.text).toBe("5 key ingredients · Some effort");
  });

  it("derives the effort word from the ingredient count when difficulty is unknown too", () => {
    expect(cookMeta(input({ flavourGrammar: grammar(3, 4, 0) }))!.text).toBe("7 key ingredients · Some effort");
    expect(cookMeta(input({ flavourGrammar: grammar(4, 6, 0) }))!.text).toBe("10 key ingredients · A project");
  });

  it("omits the line when nothing is known about the dish", () => {
    expect(cookMeta(input({ flavourGrammar: grammar(0, 0, 0) }))).toBeNull();
  });

  it("counts base and body ingredients that are not optional; accents are finishes, not key ingredients", () => {
    expect(keyIngredientCount(grammar(2, 3, 4))).toBe(5);
    expect(keyIngredientCount({ base: [ing("stock")], body: [ing("rice"), ing("egg", true)], accent: [] })).toBe(2);
    expect(cookMeta(input({ flavourGrammar: { base: [], body: [ing("rice")], accent: [] } }))!.text).toBe(
      "1 key ingredient · Easy",
    );
  });
});

describe("Eat out meta line (AC-02-16)", () => {
  it("shows how easy the dish is to find from the US availability field", () => {
    const words = [1, 2, 3, 4, 5].map((n) => eatOutMeta(input({ eatOutUs: n as 1 | 2 | 3 | 4 | 5 }))!.text);
    expect(words).toEqual(["Harder to find", "Harder to find", "Findable", "Easy to find", "Easy to find"]);
    expect(eatOutMeta(input({ eatOutUs: 4 }))!.icon).toBe("fork");
  });

  it("is omitted when the field is empty, even when cooking data exists", () => {
    expect(eatOutMeta(input({ makeTimeMin: 35, homeMakeDifficulty: 1 }))).toBeNull();
  });

  it("never mentions distance, price or open status", () => {
    for (const n of [1, 2, 3, 4, 5] as const) {
      expect(eatOutMeta(input({ eatOutUs: n }))!.text).not.toMatch(/mile|km|\$|open|price|spot/i);
    }
  });
});

describe("metaLine", () => {
  it("picks the segment's line", () => {
    const dish = input({ makeTimeMin: 35, homeMakeDifficulty: 0, eatOutUs: 3 });
    expect(metaLine("cook", dish)!.text).toBe("35 min · Easy");
    expect(metaLine("eat", dish)!.text).toBe("Findable");
  });
});
