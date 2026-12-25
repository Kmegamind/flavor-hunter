// Issue #245: the Appendix A tag list (TAG_RULES, the default rules) against the AC-12-19 rules for main prefixes,
// standalone main tags, flavor-source tags, Wok hei, Yu xiang and parent hiding. Spec: docs/features/12-taste-model.md
// (AC-12-19, Appendix A: US spelling, main first, owner 2026-12-24). Synthetic fixture only.
//
// A sample, not all 49 tags: the tests use only triggers whose v2.4 enum value is not in doubt (open question 6 of 12
// leaves the mapping of "thick sauce", "dry / crisp", "sweet-savory" and main labels open). Sampled: 3 (Yu xiang /
// Sweet-sour-spicy sauce), 5 Mala broth, 6 Hot & sour broth, 11 Clear savory broth, 14 Coconut broth, 16 Crispy-bottom
// rice, 17 Crispy skin, 18 Crispy fried, 19 Crispy & sauced, 20 Crisp-fried bottom, 21 Crispy pancake, 23 Noodle soup,
// 26 Shared pot, 28 Dumplings, 29 Wok hei, 30 Mala, 31 Hot & sour, 43 Coconut. Mapping used: pattern mala = mala,
// sour-spicy = sour_spicy, clean-savory = clean_savoury (enum value), sweet-sour-spicy = sweet_sour_spicy; carrier broth = broth,
// thick sauce = thick_sauce; crisp elements by their enum names; E noodles with broth = noodle_soup; shared pot =
// shared_pot; dumpling = dumpling_bun; S coconut = coconut, S roasted = roasted_smoky; main Fish = fish.
//
// Every scenario answers Crave on 3 or 4 dishes. Unless a test is about the main, the dishes have 3 different mains
// (pork, beef, lamb_goat), so no main prefix applies, and patterns without a group-D tag (funky_savoury,
// sour_savoury, rich_savoury) where the pattern is not the point.
import { describe, expect, it } from "vitest";

import { catalogOf, tagDish, type SyntheticDish, type TagSlots } from "../../../../tests/taste/fixtures";
import { TASTE_CONSTANTS as K } from "../../config/taste-constants";
import { createProfile, replay, type Answer, type TasteEvent } from "../index";
import { tagsFor, type Tag, type TagRule } from "./index";

const MAINS = ["pork", "beef", "lamb_goat", "egg"];
const FREE_PATTERNS = ["funky_savoury", "sour_savoury", "rich_savoury"];

/** Dishes from slot lists; answers default to Crave. Returns the shown tag names under the default TAG_RULES. */
function namesFor(slots: readonly TagSlots[], answers?: readonly Answer[]): string[] {
  const dishes: SyntheticDish[] = slots.map((s, i) => tagDish(`ap-${i}`, s));
  const catalog = catalogOf(dishes);
  const events: TasteEvent[] = dishes.map((d, i) => ({ kind: "answer", version_id: d.version_id, answer: answers?.[i] ?? "crave" }));
  const p = replay(createProfile({ home_countries: ["CN"] }), events, catalog);
  return tagsFor(p, catalog, { isEligible: () => true }).map((t) => t.name);
}

/** n dishes sharing `common`, with different mains (no prefix) unless `common` sets one. */
function many(n: number, common: Partial<TagSlots>, vary: (i: number) => Partial<TagSlots> = () => ({})): TagSlots[] {
  return Array.from({ length: n }, (_, i) => ({
    main: MAINS[i % MAINS.length],
    pattern: FREE_PATTERNS[i % FREE_PATTERNS.length],
    carrier: "plain",
    ...common,
    ...vary(i),
  }));
}

describe("preconditions: constants the scenarios are built on", () => {
  it("TAG_MAIN_PREFIX_MIN 3, TAG_MAIN_CRAVE_MIN 3, TAG_MAIN_PATTERNS_MIN 2, TAG_SOURCE_MIN 0.5, TAG_SOURCE_SPAN_MIN 2, TAG_WOK_HEI_ROASTED_MIN 0.4", () => {
    expect([K.TAG_MAIN_PREFIX_MIN, K.TAG_MAIN_CRAVE_MIN, K.TAG_MAIN_PATTERNS_MIN]).toEqual([3, 3, 2]);
    expect([K.TAG_SOURCE_MIN, K.TAG_SOURCE_SPAN_MIN, K.TAG_WOK_HEI_ROASTED_MIN]).toEqual([0.5, 2, 0.4]);
    expect(K.TAG_MIN_EVIDENCE).toBeLessThanOrEqual(3);
  });
});

describe("group A: pattern x carrier tags (sample)", () => {
  it.each([
    ["Mala broth", "mala", "broth"],
    ["Hot & sour broth", "sour_spicy", "broth"],
    ["Clear savory broth", "clean_savoury", "broth"],
  ])("%s from 3 Craves with pattern %s and carrier %s", (name, pattern, carrier) => {
    expect(namesFor(many(3, { pattern, carrier }))).toContain(name);
  });

  it("Coconut broth: broth with coconut >= TAG_SOURCE_MIN, across patterns", () => {
    expect(namesFor(many(3, { carrier: "broth", sources: { coconut: 0.6 } }))).toContain("Coconut broth");
  });
});

describe("group B: crispy element (sample)", () => {
  it.each([
    ["Crispy-bottom rice", "rice_crust"],
    ["Crispy skin", "crisp_skin"],
    ["Crisp-fried bottom", "pan_fried_base"],
    ["Crispy pancake", "crisp_flatbread"],
  ])("%s from 3 Craves with crisp element %s", (name, crisp) => {
    expect(namesFor(many(3, { crisp, carrier: "plain" }))).toContain(name);
  });

  it("Crispy fried: fried coating on a carrier other than thick sauce; not Crispy & sauced", () => {
    const names = namesFor(many(3, { crisp: "fried_coating", carrier: "fried_dry" }));
    expect(names).toContain("Crispy fried");
    expect(names).not.toContain("Crispy & sauced");
  });

  it("Crispy & sauced: a crisp element with thick sauce; not Crispy fried", () => {
    const names = namesFor(many(3, { crisp: "fried_coating", carrier: "thick_sauce" }));
    expect(names).toContain("Crispy & sauced");
    expect(names).not.toContain("Crispy fried");
  });
});

describe("group C: carrier and format (sample)", () => {
  it("Noodle soup: broth eaten as noodle soup", () => {
    expect(namesFor(many(3, { carrier: "broth", format: "noodle_soup" }))).toContain("Noodle soup");
  });
  it("Shared pot: eat format shared_pot", () => {
    expect(namesFor(many(3, { format: "shared_pot" }))).toContain("Shared pot");
  });
  it("Dumplings: eat format dumpling_bun", () => {
    expect(namesFor(many(3, { format: "dumpling_bun" }))).toContain("Dumplings");
  });
  it("Wok hei: dry stir-fry with roasted_smoky exactly TAG_WOK_HEI_ROASTED_MIN shows", () => {
    expect(namesFor(many(3, { carrier: "dry_stirfry", sources: { roasted_smoky: K.TAG_WOK_HEI_ROASTED_MIN } }))).toContain("Wok hei");
  });
  it("Wok hei: roasted_smoky below TAG_WOK_HEI_ROASTED_MIN (0.35) does not", () => {
    expect(namesFor(many(3, { carrier: "dry_stirfry", sources: { roasted_smoky: K.TAG_WOK_HEI_ROASTED_MIN - 0.05 } }))).not.toContain("Wok hei");
  });
});

describe("parent tags hide behind a child that covers all their evidence (AC-12-19)", () => {
  it("3 mala broth Craves: Mala broth shows, its parent Mala (D) does not", () => {
    const names = namesFor(many(3, { pattern: "mala", carrier: "broth" }));
    expect(names).toContain("Mala broth");
    expect(names).not.toContain("Mala");
  });
  it("a 4th mala Crave on another carrier: Mala shows as well", () => {
    const names = namesFor(many(4, { pattern: "mala", carrier: "broth" }, (i) => (i === 3 ? { carrier: "dry_stirfry" } : {})));
    expect(names).toContain("Mala broth");
    expect(names).toContain("Mala");
  });
  it("3 hot & sour broth Craves: Hot & sour (D) hides behind Hot & sour broth", () => {
    expect(namesFor(many(3, { pattern: "sour_spicy", carrier: "broth" }))).not.toContain("Hot & sour");
  });
  it("Coconut (E) hides behind Coconut broth when every coconut dish is a broth", () => {
    expect(namesFor(many(3, { carrier: "broth", sources: { coconut: 0.6 } }))).not.toContain("Coconut");
  });
});

describe("flavor-source tags (group E): S >= TAG_SOURCE_MIN and a span of patterns or carriers (AC-12-19)", () => {
  it("Coconut shows: coconut 0.6 on thick sauce over 3 patterns", () => {
    expect(namesFor(many(3, { carrier: "thick_sauce", sources: { coconut: 0.6 } }))).toContain("Coconut");
  });
  it("Coconut shows: one pattern (funky_savoury) over 3 carriers", () => {
    const carriers = ["thick_sauce", "light_sauce", "plain"];
    expect(namesFor(many(3, { pattern: "funky_savoury", sources: { coconut: 0.6 } }, (i) => ({ carrier: carriers[i] })))).toContain("Coconut");
  });
  it("no Coconut below TAG_SOURCE_MIN (0.45)", () => {
    expect(namesFor(many(3, { carrier: "thick_sauce", sources: { coconut: K.TAG_SOURCE_MIN - 0.05 } }))).not.toContain("Coconut");
  });
  it("no Coconut when all dishes share one pattern and one carrier (no span)", () => {
    expect(namesFor(many(3, { pattern: "funky_savoury", carrier: "thick_sauce", sources: { coconut: 0.6 } }))).not.toContain("Coconut");
  });
});

describe("main prefix and standalone main tag (AC-12-19, naming rule 6)", () => {
  const n = K.TAG_MAIN_PREFIX_MIN;

  it("TAG_MAIN_PREFIX_MIN dishes share main fish: main first, Fish mala broth (naming rule 4)", () => {
    const names = namesFor(many(n, { pattern: "mala", carrier: "broth", main: "fish" }));
    expect(names).toContain("Fish mala broth");
    expect(names).not.toContain("Mala broth");
  });

  it("main first on a US-spelled tag: Fish clear savory broth", () => {
    const names = namesFor(many(n, { pattern: "clean_savoury", carrier: "broth", main: "fish" }));
    expect(names).toContain("Fish clear savory broth");
  });

  it("one fewer fish dish: no prefix, the name is plain Mala broth", () => {
    const names = namesFor(many(n, { pattern: "mala", carrier: "broth" }, (i) => ({ main: i === 0 ? "pork" : "fish" })));
    expect(names).toContain("Mala broth");
  });

  it("main varies never gives a prefix", () => {
    expect(namesFor(many(n, { pattern: "mala", carrier: "broth", main: "varies" }))).toContain("Mala broth");
  });

  it("standalone main tag: TAG_MAIN_CRAVE_MIN fish Craves over 3 patterns and 3 carriers give one tag, naming fish", () => {
    const shapes: Partial<TagSlots>[] = [
      { pattern: "mala", carrier: "broth" },
      { pattern: "sour_spicy", carrier: "fried_dry" },
      { pattern: "clean_savoury", carrier: "plain" },
    ];
    const names = namesFor(many(K.TAG_MAIN_CRAVE_MIN, { main: "fish" }, (i) => shapes[i]));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/\bfish\b/i);
  });

  it("no standalone main tag when one of the fish dishes is a Would order, not a Crave", () => {
    const shapes: Partial<TagSlots>[] = [
      { pattern: "mala", carrier: "broth" },
      { pattern: "sour_spicy", carrier: "fried_dry" },
      { pattern: "clean_savoury", carrier: "plain" },
    ];
    expect(namesFor(many(3, { main: "fish" }, (i) => shapes[i]), ["crave", "crave", "would_order"])).toEqual([]);
  });

  it("no standalone main tag when the fish Craves share one pattern (span below TAG_MAIN_PATTERNS_MIN)", () => {
    // The only tag left is the pattern tag Mala (group D, 3 evidence; no child has 3), with its Fish prefix.
    const names = namesFor(many(3, { main: "fish", pattern: "mala" }, (i) => ({ carrier: ["broth", "fried_dry", "plain"][i] })));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/mala$/i);
  });
});

describe("Yu xiang only when every example dish is Chinese (AC-12-19, naming rule 7)", () => {
  it("3 Chinese sweet-sour-spicy thick-sauce Craves: Yu xiang (fish-fragrant) sauce", () => {
    const names = namesFor(many(3, { pattern: "sweet_sour_spicy", carrier: "thick_sauce", country: "CN" }));
    expect(names).toContain("Yu xiang (fish-fragrant) sauce");
    expect(names).not.toContain("Sweet-sour-spicy sauce");
  });

  it("one of the 3 examples is Thai: Sweet-sour-spicy sauce", () => {
    const names = namesFor(many(3, { pattern: "sweet_sour_spicy", carrier: "thick_sauce" }, (i) => ({ country: i === 1 ? "TH" : "CN" })));
    expect(names).toContain("Sweet-sour-spicy sauce");
    expect(names.some((x) => /yu xiang/i.test(x))).toBe(false);
  });

  it("a Thai Would order is evidence but not an example (the 3 Chinese Craves fill the examples): Yu xiang stays", () => {
    // 4 dishes (mains pork, beef, lamb_goat, egg: no prefix). Examples are Crave first, at most TAG_EXAMPLES_MAX = 3,
    // so the Thai Would order is evidence (n_evidence 4) but never an example; the rule reads the examples.
    expect(K.TAG_EXAMPLES_MAX).toBe(3);
    const names = namesFor(
      many(4, { pattern: "sweet_sour_spicy", carrier: "thick_sauce" }, (i) => ({ country: i === 3 ? "TH" : "CN" })),
      ["crave", "crave", "crave", "would_order"],
    );
    expect(names).toEqual(["Yu xiang (fish-fragrant) sauce"]);
  });

  it("never a main prefix: 3 Chinese fish dishes give exactly Yu xiang (fish-fragrant) sauce (naming rule 4 and 7)", () => {
    const names = namesFor(many(K.TAG_MAIN_PREFIX_MIN, { pattern: "sweet_sour_spicy", carrier: "thick_sauce", main: "fish", country: "CN" }));
    expect(names).toEqual(["Yu xiang (fish-fragrant) sauce"]);
  });

  it("never a main prefix in the other name either: 3 fish dishes, one Thai, give exactly Sweet-sour-spicy sauce", () => {
    const names = namesFor(
      many(K.TAG_MAIN_PREFIX_MIN, { pattern: "sweet_sour_spicy", carrier: "thick_sauce", main: "fish" }, (i) => ({ country: i === 1 ? "TH" : "CN" })),
    );
    expect(names).toEqual(["Sweet-sour-spicy sauce"]);
  });
});

describe("main labels in tag names (Appendix A naming rule 6, rewritten 2026-12-24; AC-12-19)", () => {
  // All 17 main_ingredient values of rubric v2.4. 15 have a label; mixed and varies have none.
  const LABELS: readonly [string, string][] = [
    ["pork", "Pork"],
    ["beef", "Beef"],
    ["lamb_goat", "Lamb & goat"],
    ["poultry", "Chicken & duck"],
    ["fish", "Fish"],
    ["shellfish", "Shellfish"],
    ["mixed_seafood", "Seafood"],
    ["game", "Game"],
    ["insect", "Insect"],
    ["tofu_soy", "Tofu & soy"],
    ["egg", "Egg"],
    ["vegetable", "Vegetable"],
    ["legume", "Bean"],
    ["grain_noodle", "Noodle & rice"],
    ["cheese_dairy", "Cheese & dairy"],
  ];
  const NO_LABEL = ["mixed", "varies"];
  /** Three Craves with one main over 3 patterns and 3 carriers: only the standalone main tag can show. */
  const SPREAD: Partial<TagSlots>[] = [
    { pattern: "mala", carrier: "broth" },
    { pattern: "sour_spicy", carrier: "fried_dry" },
    { pattern: "clean_savoury", carrier: "plain" },
  ];

  it("covers the 17 main_ingredient values once each", () => {
    const all = [...LABELS.map(([m]) => m), ...NO_LABEL];
    expect(new Set(all).size).toBe(17);
  });

  it.each(LABELS)("main %s: the prefix is %s, first in the name", (main, label) => {
    const names = namesFor(many(K.TAG_MAIN_PREFIX_MIN, { pattern: "mala", carrier: "broth", main }));
    expect(names).toEqual([`${label} mala broth`]);
  });

  it.each(LABELS)("main %s: the standalone main tag is named %s", (main, label) => {
    expect(namesFor(many(K.TAG_MAIN_CRAVE_MIN, { main }, (i) => SPREAD[i]))).toEqual([label]);
  });

  it.each(NO_LABEL)("main %s: no prefix (plain Mala broth)", (main) => {
    expect(namesFor(many(K.TAG_MAIN_PREFIX_MIN, { pattern: "mala", carrier: "broth", main }))).toEqual(["Mala broth"]);
  });

  it.each(NO_LABEL)("main %s: no standalone main tag", (main) => {
    expect(namesFor(many(K.TAG_MAIN_CRAVE_MIN, { main }, (i) => SPREAD[i]))).toEqual([]);
  });
});

describe("most specific: pattern x carrier counts as 2 conditions (naming rule 8, AC-12-19)", () => {
  it("3 mala-broth Craves with crisp skin: Mala broth (2 conditions) ranks before Crispy skin (1)", () => {
    // Same 3 dishes (evidence 9, same newest Crave) for both tags; Mala (D) hides behind Mala broth. With the
    // combined slot counted once, the two would tie and tag_id would decide.
    expect(namesFor(many(3, { pattern: "mala", carrier: "broth", crisp: "crisp_skin" }))).toEqual(["Mala broth", "Crispy skin"]);
  });
});

// ---- round 6 (owner answers 2026-12-24; spec commits 599957e, a7102e4) ----

/** Dishes from slot lists (ids `<prefix>-i`), answers default to Crave; the shown tags under `rules` (default TAG_RULES). */
function tagsWith(prefix: string, slots: readonly TagSlots[], rules?: readonly TagRule[], answers?: readonly Answer[]): { tags: Tag[]; ids: string[] } {
  const dishes: SyntheticDish[] = slots.map((s, i) => tagDish(`${prefix}-${i}`, s));
  const catalog = catalogOf(dishes);
  const events: TasteEvent[] = dishes.map((d, i) => ({ kind: "answer", version_id: d.version_id, answer: answers?.[i] ?? "crave" }));
  const p = replay(createProfile({ home_countries: ["CN"] }), events, catalog);
  return { tags: tagsFor(p, catalog, { isEligible: () => true, ...(rules ? { rules } : {}) }), ids: dishes.map((d) => d.version_id) };
}

describe("name length: 1-3 words, 4 with a main; words counted without & and the '& <word>' of a main label (Appendix A naming rule 5, AC-12-19)", () => {
  // Three Craves, one main, one pattern x carrier: the main prefix applies (TAG_MAIN_PREFIX_MIN 3) and no standalone
  // main tag shows (one pattern < TAG_MAIN_PATTERNS_MIN).
  const three = (main: string, pattern: string, carrier: string): TagSlots[] => many(K.TAG_MAIN_PREFIX_MIN, { main, pattern, carrier });

  it("guard: Cheese & dairy clear savory broth counts as 4 words and keeps its prefix (default TAG_RULES)", () => {
    const names = tagsWith("len-cd", three("cheese_dairy", "clean_savoury", "broth")).tags.map((t) => t.name);
    expect(names).toContain("Cheese & dairy clear savory broth");
    expect(names).not.toContain("Clear savory broth");
  });

  it("guard: Lamb & goat hot & sour broth counts as 4 words (Lamb, hot, sour, broth) and keeps its prefix", () => {
    const names = tagsWith("len-lg", three("lamb_goat", "sour_spicy", "broth")).tags.map((t) => t.name);
    expect(names).toContain("Lamb & goat hot & sour broth");
  });

  // Synthetic rules, added only here, not to TAG_RULES: no name in today's list reaches 5 words (naming rule 5).
  const SYN = (name: string): TagRule => ({ tag_id: "syn_len", name, group: "A", match: { pattern_carrier: "rich_savoury|broth" } });

  it.each([
    ["poultry", "Red savory broth", "Chicken & duck red savory broth"],
    ["lamb_goat", "Red & sour broth", "Lamb & goat red & sour broth"],
    ["pork", "Red savory broth", "Pork red savory broth"],
  ])("guard: main %s + synthetic 3-word base %s keeps the prefix: %s", (main, base, expected) => {
    const { tags } = tagsWith(`len-k-${main}`, three(main, "rich_savoury", "broth"), [SYN(base)]);
    expect(tags.map((t) => t.name)).toEqual([expected]);
  });

  it.each([
    ["pork", "Slow red savory broth"],
    ["poultry", "Slow red savory broth"],
    ["fish", "Slow hot & sour broth"],
  ])("main %s + synthetic 4-word base %s: over 4 words, so the prefix is dropped and the base name shows with the same examples", (main, base) => {
    const { tags, ids } = tagsWith(`len-d-${main}`, three(main, "rich_savoury", "broth"), [SYN(base)]);
    expect(tags.map((t) => t.name)).toEqual([base]);
    // The same examples the tag has with a prefix: all three Craves (TAG_EXAMPLES_MAX 3).
    expect([...tags[0].examples].sort()).toEqual([...ids].sort());
  });
});

describe("a flavor-source tag with no slot behind it: C = sum of its answered dishes' values / (count + SHRINK_K) (AC-12-19, 2026-12-24)", () => {
  // Per family (numbing, marine, fermented_bean; not aroma families, so no slot holds them): 3 Would orders and
  // 1 Wouldn't order with the source at 0.6 over 4 patterns and 4 mains, plus 2 No impression dishes with the source
  // (left out). Share 3 / 4 = 0.75 = TAG_POS_SHARE. C = (3 x 0.3 - 0.3) / (4 + 2) = 0.6 / 6 = 0.1 > 0: shows.
  // A C taken as a mean over zero slots (0 or NaN) would hide it. Under today's constants share >= 0.75 already
  // implies this C > 0, so only the sign is observable (tests.md, round 6).
  const PATTERNS = ["funky_savoury", "sour_savoury", "rich_savoury", "clean_savoury", "funky_savoury", "sour_savoury"];
  const ANSWERS: Answer[] = ["would_order", "would_order", "would_order", "wouldnt_order", "no_impression", "no_impression"];

  it.each([
    ["numbing", "Sichuan pepper"],
    ["marine", "Sea umami"],
    ["fermented_bean", "Soy & bean paste"],
  ])("source %s: %s shows at the share boundary with C = 0.1", (family, name) => {
    const slots = PATTERNS.map((pattern, i) => ({ main: MAINS[i % MAINS.length], pattern, carrier: "plain", sources: { [family]: 0.6 } }));
    expect(K.V_LIKE * 3 + K.V_NO).toBeCloseTo(0.6, 9);
    expect((K.V_LIKE * 3 + K.V_NO) / (4 + K.SHRINK_K)).toBeCloseTo(0.1, 9);
    const { tags } = tagsWith(`slotless-${family}`, slots, undefined, ANSWERS);
    expect(tags.map((t) => t.name)).toContain(name);
    expect(tags.find((t) => t.name === name)?.n_evidence).toBe(3);
  });
});
