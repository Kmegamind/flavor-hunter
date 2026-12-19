import type { ReactNode } from "react";

import type { FlavourGrammar, GrammarIngredient } from "../../../engine/types";
import type { DishCardModel, DishCardSlots } from "../../../features/dish-card/dish-card";
import { metaLine, type MetaInput } from "../../../features/dish-card/meta";
import { DietTagsStub, SafetyNotesStub } from "../../../features/dish-card/slots";

/**
 * Made-up sample cards for the dev-only /dev/card page (issue #64). No user data and no database read: every value
 * is written here. Place names and flags stand in for places-table rows (JP and NL as in the e2e places seed, and
 * the made-up "Testland" with no flag). The meta lines go through the real metaLine(), so the page shows each case
 * of AC-02-15 and AC-02-16: time + difficulty, the key-ingredient fallback, a findability word, and no line.
 */

const ing = (ingredient: string): GrammarIngredient => ({ ingredient, prominence: 1, drives: [] });
const grammar = (base: string[], body: string[]): FlavourGrammar => ({ base: base.map(ing), body: body.map(ing), accent: [] });

const practicality = (over: Partial<MetaInput>): MetaInput => ({
  makeTimeMin: null,
  homeMakeDifficulty: null,
  eatOutUs: null,
  flavourGrammar: grammar([], []),
  ...over,
});

export interface CardFixture {
  readonly id: string;
  readonly card: DishCardModel;
  readonly slots?: Partial<DishCardSlots>;
}

const dietAndNotes = (tags: Parameters<typeof DietTagsStub>[0]["tags"], notes: string[]): Partial<DishCardSlots> => {
  const out: { dietTags: ReactNode; safetyNotes?: ReactNode } = { dietTags: <DietTagsStub tags={tags} /> };
  if (notes.length > 0) out.safetyNotes = <SafetyNotesStub notes={notes} />;
  return out;
};

export const COOK_CARDS: readonly CardFixture[] = [
  {
    id: "cook-time",
    card: {
      name: "Oyakodon",
      nativeName: { text: "\u89aa\u5b50\u4e3c", lang: "ja" },
      description: "Chicken and egg simmered in a sweet soy and dashi broth, spooned over a bowl of rice.",
      emoji: "\u{1F35A}",
      tileHue: 30,
      place: { name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
      tag: "taste_of_home",
      meta: metaLine("cook", practicality({ makeTimeMin: 25, homeMakeDifficulty: 1 })),
      reason: "Sweet soy, soft egg and rice: a quick bowl that tastes like home.",
      flavourRows: [
        { label: "Sweet", level: 3, note: "just_right" },
        { label: "Umami", level: 4, note: "just_right" },
        { label: "Salty", level: 2, note: null },
      ],
    },
    slots: dietAndNotes(
      [
        { kind: "contains", label: "Has meat" },
        { kind: "fits", label: "Dairy-free" },
      ],
      [],
    ),
  },
  {
    id: "cook-fallback",
    card: {
      name: "Harvest bean stew",
      nativeName: null,
      description: "White beans, squash and smoked paprika cooked down slowly until thick, with crusty bread.",
      emoji: "\u{1F372}",
      tileHue: 140,
      place: { name: "Testland", flag: null },
      tag: "you_loved_this",
      meta: metaLine(
        "cook",
        practicality({ flavourGrammar: grammar(["stock", "tomato"], ["white beans", "squash", "onion", "garlic", "paprika"]) }),
      ),
      reason: "Smoky and gentle, close to the stews you loved.",
      flavourRows: [
        { label: "Smoky spice", level: 3, note: "just_right" },
        { label: "Richness", level: 3, note: null },
      ],
    },
    slots: dietAndNotes([{ kind: "fits", label: "Vegetarian" }], []),
  },
];

export const EAT_OUT_CARDS: readonly CardFixture[] = [
  {
    id: "eat-findable",
    card: {
      name: "Stamppot",
      nativeName: null,
      description: "Potatoes mashed with kale, served with a smoked sausage and a pool of gravy.",
      emoji: "\u{1F954}",
      tileHue: 200,
      place: { name: "Netherlands", flag: "\u{1F1F3}\u{1F1F1}" },
      tag: "new_for_you",
      meta: metaLine("eat", practicality({ eatOutUs: 3 })),
      reason: "Hearty and mild, a new region for you without going out on a limb.",
      flavourRows: [
        { label: "Salty", level: 3, note: "just_right" },
        { label: "Richness", level: 4, note: "bolder" },
        { label: "Sour", level: 1, note: null },
      ],
    },
    slots: dietAndNotes(
      [
        { kind: "contains", label: "Has meat" },
        { kind: "unknown", label: "Gluten" },
      ],
      ["Ask for it without the sausage."],
    ),
  },
  {
    id: "eat-no-meta",
    card: {
      name: "Testland flatbread",
      nativeName: null,
      description: "A thin griddled flatbread folded around herbs and soft cheese.",
      emoji: null,
      tileHue: 50,
      place: { name: "Testland", flag: null },
      tag: null,
      meta: metaLine("eat", practicality({})),
      reason: "Herby and light for a smaller appetite.",
      flavourRows: [{ label: "Herbs", level: 4, note: null }],
    },
  },
];
