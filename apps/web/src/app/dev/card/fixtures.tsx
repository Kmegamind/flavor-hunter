import type { FlavourGrammar, GrammarIngredient } from "../../../engine/types";
import type { DishCardModel, DishCardSlots } from "../../../features/dish-card/dish-card";
import { metaLine, type MetaInput } from "../../../features/dish-card/meta";
import { dietSlots } from "../../../features/diet-tags/diet-tags";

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


export const COOK_CARDS: readonly CardFixture[] = [
  {
    id: "cook-time",
    card: {
      name: "Oyakodon",
      nativeName: { text: "\u89aa\u5b50\u4e3c", lang: "ja" },
      description: "Chicken and egg simmered in a sweet soy and dashi broth, spooned over a bowl of rice.",
      emoji: "\u{1F35A}",
      // A rice bowl: the tile draws its dish-form icon instead of the emoji (issue 285, DESIGN 4.6).
      eatFormat: "rice_plate",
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
    slots: dietSlots({ rules: ["dairy_free"], notes: [], hiddenIngredientRisks: null }),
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
    slots: dietSlots({
      rules: ["vegetarian", "peanut_free"],
      notes: [{ limit: "skip", ingredient: "cilantro", text: "Skip the cilantro." }],
      hiddenIngredientRisks: "Crusty bread may have sesame seeds",
    }),
  },
  {
    // A concept with more than one version: the version line after the native name (AC-02-14, issue 300).
    id: "cook-version",
    card: {
      name: "Fried rice",
      nativeName: { text: "\u86cb\u7092\u996d", lang: "zh" },
      description: "Day-old rice tossed hot in a wok with spring onion and a splash of soy.",
      emoji: "\u{1F35A}",
      eatFormat: "rice_plate",
      tileHue: 20,
      place: { name: "Testland", flag: null },
      tag: null,
      meta: metaLine("cook", practicality({ makeTimeMin: 15, homeMakeDifficulty: 1 })),
      reason: "Quick, savoury and close to the rice dishes you keep choosing.",
      flavourRows: [{ label: "Umami", level: 3, note: null }],
      version: { label: "With egg", note: "Wok-tossed with a whole egg until the grains are coated." },
    },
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
    slots: dietSlots({
      rules: ["pork_free"],
      notes: [{ rule: "pork_free", text: "Ask for it without the pork." }],
      hiddenIngredientRisks: null,
    }),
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

// Origin kinds (owner decision 2026-12-20, option B). Made-up dishes; places stand in for places-table rows.
const JP = { name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" };
const US = { name: "United States", flag: "\u{1F1FA}\u{1F1F8}" };
const MX = { name: "Mexico", flag: "\u{1F1F2}\u{1F1FD}" };

export const ORIGIN_CARDS: readonly CardFixture[] = [
  {
    id: "origin-fusion",
    card: {
      name: "Teriyaki chicken taco",
      nativeName: null,
      description: "Grilled chicken in a corn tortilla.",
      emoji: "\u{1F32E}",
      tileHue: 20,
      place: US,
      tag: null,
      meta: metaLine("eat", practicality({ eatOutUs: 3 })),
      reason: "Sweet glaze and charred corn, close to the bowls you love.",
      flavourRows: [
        { label: "Sweet", level: 3, note: "just_right" },
        { label: "Umami", level: 3, note: null },
      ],
      originKind: "fusion",
      inspiredBy: [JP, MX],
      originStory:
        "Food trucks on the West Coast started folding teriyaki chicken into warm corn tortillas, with a crunchy slaw " +
        "and a squeeze of lime. The glaze comes from the Japanese grill; the fold and the salsa come from the taqueria.",
      originBlurb: "Teriyaki-glazed chicken in a warm corn tortilla, with slaw and lime: a food-truck meeting of two grills.",
    },
  },
  {
    id: "origin-shared",
    card: {
      name: "Grilled corn on the cob",
      nativeName: null,
      description: "Sweet corn grilled over coals until charred in spots, brushed with butter or a glaze.",
      emoji: "\u{1F33D}",
      tileHue: 55,
      place: { name: "Street food", flag: null },
      tag: null,
      meta: metaLine("eat", practicality({ eatOutUs: 4 })),
      reason: "Smoky and sweet, an easy snack when you are peckish.",
      flavourRows: [{ label: "Sweet", level: 4, note: null }],
      originKind: "shared",
      inspiredBy: [MX, US, JP],
      originStory: null,
      originBlurb: null,
    },
  },
];
