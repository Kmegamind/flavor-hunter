// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { EligibilityNote } from "../../engine/eligibility/eligibility";
import { DIETARY_RULES, type DietaryRule } from "../../engine/types";
import { DishCard, type DishCardModel } from "../dish-card/dish-card";

import { DietTags, SafetyNotes, dietSlots } from "./diet-tags";
import { DIET_TAG_WORDS, dietDisplay, riskNotes } from "./model";

afterEach(cleanup);

// The notes eligible() gives for omit_on_request (OMIT_ON_REQUEST_NOTES); written out because feature code and its
// tests may not import the eligibility module by value (boundary test, AC-07-17).
const OMIT_NOTES: Partial<Record<DietaryRule, string>> = {
  vegetarian: "Ask for it without the meat.",
  vegan: "Ask for it without animal products.",
  pork_free: "Ask for it without the pork.",
};
const omit = (rule: DietaryRule): EligibilityNote => ({ rule, text: OMIT_NOTES[rule] as string });

describe("dietDisplay (AC-07-14) [safety]", () => {
  it("shows one tag per user rule, in rule order, with words for every rule", () => {
    const { tags } = dietDisplay({ rules: ["vegetarian", "dairy_free"], notes: [], hiddenIngredientRisks: null });
    expect(tags).toEqual([
      { kind: "fits", rule: "vegetarian", label: "Vegetarian" },
      { kind: "fits", rule: "dairy_free", label: "No dairy" },
    ]);
    for (const rule of DIETARY_RULES) expect(DIET_TAG_WORDS[rule].trim()).not.toBe("");
  });

  it("shows no diet tags for a user with no rules", () => {
    expect(dietDisplay({ rules: [], notes: [], hiddenIngredientRisks: null })).toEqual({ tags: [], notes: [] });
  });

  it('never words a fits tag as "...-free", which reads as an allergen-free claim (AC-07-15; owner, 2026-12-19)', () => {
    const rules = ["dairy_free", "egg_free", "fish_free", "shellfish_free", "tree_nut_free", "peanut_free", "gluten_free", "soy_free", "sesame_free"] as const;
    const { tags } = dietDisplay({ rules: [...rules], notes: [], hiddenIngredientRisks: null });
    expect(tags.map((t) => t.label)).toEqual([
      "No dairy", "No eggs", "No fish", "No shellfish", "No tree nuts", "No peanuts", "No gluten", "No soy", "No sesame",
    ]);
    for (const t of tags) expect(t.label).not.toMatch(/free/i);
  });

  it.each(["vegetarian", "vegan", "pork_free"] as const)(
    "never shows a fits tag for %s when the dish is only eligible on request; shows ask tag and note",
    (rule) => {
      const note = omit(rule);
      const { tags, notes } = dietDisplay({ rules: [rule], notes: [note], hiddenIngredientRisks: null });
      expect(tags).toHaveLength(1);
      expect(tags[0].kind).toBe("ask");
      expect(tags[0].label).toMatch(/^Ask without /);
      expect(notes).toEqual([note.text]);
    },
  );

  it("words the ask tags as AC-07-14 does", () => {
    const { tags } = dietDisplay({ rules: ["vegetarian"], notes: [omit("vegetarian")], hiddenIngredientRisks: null });
    expect(tags[0].label).toBe("Ask without the meat");
  });

  it("never claims a rule it does not recognise", () => {
    const { tags } = dietDisplay({ rules: ["no_raw_fish" as DietaryRule], notes: [], hiddenIngredientRisks: null });
    expect(tags).toEqual([]);
  });

  it("passes personal-limit notes through unchanged and adds no tag for them", () => {
    const skip: EligibilityNote = { limit: "skip", ingredient: "cilantro", text: "Skip the cilantro." };
    expect(dietDisplay({ rules: [], notes: [skip], hiddenIngredientRisks: null })).toEqual({ tags: [], notes: ["Skip the cilantro."] });
  });

  it("adds a Check with the cook note for every recorded hidden-ingredient risk, even with no rules", () => {
    const { notes } = dietDisplay({ rules: [], notes: [], hiddenIngredientRisks: "Fish sauce" });
    expect(notes).toEqual(["Check with the cook: fish sauce."]);
  });
});

describe("riskNotes", () => {
  it("splits several risks and keeps their words", () => {
    expect(riskNotes("Fish paste; curry paste may contain shrimp.")).toEqual([
      "Check with the cook: fish paste.",
      "Check with the cook: curry paste may contain shrimp.",
    ]);
  });

  it("keeps acronyms and proper nouns as written", () => {
    expect(riskNotes("MSG")).toEqual(["Check with the cook: MSG."]);
  });

  it("gives nothing for no recorded risk", () => {
    expect(riskNotes(null)).toEqual([]);
    expect(riskNotes("  ;  ")).toEqual([]);
  });
});

describe("DietTags and SafetyNotes (AC-07-14) [safety]", () => {
  it("never shows colour alone: every tag has its symbol and its word as text", () => {
    render(
      <DietTags
        tags={[
          { kind: "fits", rule: "dairy_free", label: "No dairy" },
          { kind: "ask", rule: "vegetarian", label: "Ask without the meat" },
        ]}
      />,
    );
    const items = within(screen.getByRole("list", { name: "Diet" })).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["No dairy", "Ask without the meat"]);
    for (const li of items) expect(li.querySelector("svg")).not.toBeNull();
    // Fits and ask carry different symbols, so the kind never rests on colour.
    expect(items[0].querySelector("svg")?.outerHTML).not.toBe(items[1].querySelector("svg")?.outerHTML);
  });

  it("shows each safety note as text with a warning icon", () => {
    render(<SafetyNotes notes={["Check with the cook: fish sauce.", "Skip the cilantro."]} />);
    const items = screen.getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["Check with the cook: fish sauce.", "Skip the cilantro."]);
    for (const li of items) expect(li.querySelector("svg")).not.toBeNull();
  });
});

describe("dietSlots on the dish card (AC-07-14) [safety]", () => {
  const card: DishCardModel = {
    name: "Pad kra pao",
    nativeName: null,
    description: "Stir-fried holy basil with chilli and garlic over rice.",
    emoji: null,
    tileHue: 40,
    place: { name: "Testland", flag: null },
    tag: null,
    meta: null,
    reason: "Hot, quick and savory.",
    flavourRows: [],
  };

  it("puts the tags and the omit, skip and risk notes on the card", () => {
    const slots = dietSlots({
      rules: ["pork_free", "peanut_free"],
      notes: [omit("pork_free"), { limit: "skip", ingredient: "cilantro", text: "Skip the cilantro." }],
      hiddenIngredientRisks: "Fish sauce",
    });
    render(<DishCard card={card} slots={slots} />);
    const article = screen.getByRole("article");
    const tags = article.querySelector('[data-part="diet-tags"]') as HTMLElement;
    expect(within(tags).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Ask without the pork",
      "No peanuts",
    ]);
    const notes = article.querySelector('[data-part="safety-notes"]') as HTMLElement;
    expect(within(notes).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Ask for it without the pork.",
      "Skip the cilantro.",
      "Check with the cook: fish sauce.",
    ]);
  });

  it("leaves both slots out when there is nothing to say", () => {
    expect(dietSlots({ rules: [], notes: [], hiddenIngredientRisks: null })).toEqual({});
  });

  it("never claims safe, allergen-free or guaranteed (AC-07-15)", () => {
    const slots = dietSlots({ rules: [...DIETARY_RULES], notes: [], hiddenIngredientRisks: "Fish sauce" });
    render(<DishCard card={card} slots={slots} />);
    expect(screen.getByRole("article").textContent).not.toMatch(/\bsafe\b|allergen-free|guarantee/i);
  });
});
