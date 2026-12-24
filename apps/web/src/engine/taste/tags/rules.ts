// Taste-profile tag definitions as data (AC-12-19, docs/features/12-taste-model.md Appendix A).
//
// The 49 tags of Appendix A groups A-E. Appendix A writes its triggers in the research note's words ("thick sauce",
// "dry / crisp"); mapping them to the v2.4 enum values is open question 6, so the mapping used here is written once,
// in the TRIGGER_* lists below, and can change in one place. Tag names (and their spelling) live only in this file.
import { TASTE_CONSTANTS as K } from "../../config/taste-constants";
import type { SourceCondition, TagCondition } from "../types";

export type { SourceCondition, TagCondition };

/** Appendix A groups; "F" is the main-ingredient modifier, used only by the automatic standalone main tag. */
export type TagGroup = "A" | "B" | "C" | "D" | "E" | "F";

/**
 * One tag rule: its dish condition (TagCondition: `match`, `match_any`, `match_not`, `source`) plus its id, name and
 * group. The defining slots (AC-12-19: the slots a tag's C is the mean over, and that hiding it drops, AC-12-20) are
 * the `match` and `match_any` slots, plus the aroma slot for an aroma-family `source`.
 */
export interface TagRule extends TagCondition {
  readonly tag_id: string;
  readonly name: string;
  readonly group: TagGroup;
  /** The name used when every example dish is Chinese (Appendix A naming rule 7; tag 3 only). */
  readonly name_if_all_chinese?: string;
  /** The tag never takes a main prefix (Appendix A naming rule 4 and 7; tag 3 only). */
  readonly no_main_prefix?: boolean;
}

// ---- name forms (owner 2026-12-24: US spelling, main ingredient first; both change here only) ----

/** Countries whose dishes count as Chinese for naming rule 7 (the China region of AC-12-09). */
export const CHINESE_COUNTRIES: readonly string[] = Object.freeze(["CN", "HK", "TW", "MO"]);

/**
 * Main labels for the prefix and the standalone main tag (Appendix A naming rule 6). A main with no label here
 * (`varies`, `mixed`) never gives a prefix or a standalone tag.
 */
export const MAIN_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pork: "Pork",
  beef: "Beef",
  lamb_goat: "Lamb & goat",
  poultry: "Chicken & duck",
  fish: "Fish",
  shellfish: "Shellfish",
  mixed_seafood: "Seafood",
  game: "Game",
  insect: "Insect",
  tofu_soy: "Tofu & soy",
  egg: "Egg",
  vegetable: "Vegetable",
  legume: "Bean",
  grain_noodle: "Noodle & rice",
  cheese_dairy: "Cheese & dairy",
});

/** Words that keep their capital letter after a main prefix. */
const PROPER_WORDS: readonly string[] = ["Sichuan"];

/** A tag name with its main prefix: "[Main] [tag name]" (AC-12-19: the name starts with its main). */
export function withMainPrefix(mainLabel: string, name: string): string {
  const keep = PROPER_WORDS.some((w) => name.startsWith(`${w} `));
  return `${mainLabel} ${keep ? name : name.charAt(0).toLowerCase() + name.slice(1)}`;
}

/**
 * Appendix A naming rule 5: a name with a main prefix has at most this many words. Not a TASTE_CONSTANTS row: it is
 * a naming rule of Appendix A, not a scoring constant.
 */
export const TAG_NAME_MAX_WORDS_WITH_MAIN = 4;

/**
 * Words of a prefixed name as naming rule 5 counts them: "&" is not a word, and the "& <word>" part of a main label
 * is not counted ("Lamb & goat hot & sour broth" = Lamb, hot, sour, broth = 4).
 */
export function prefixedNameWords(mainLabel: string, name: string): number {
  const words = (s: string) => s.split(/\s+/).filter((w) => w !== "" && w !== "&");
  return words(mainLabel.split(" & ")[0]).length + words(name).length;
}

/** The tag id of the standalone main tag for `main`. */
export function mainTagId(main: string): string {
  return `main_${main}`;
}

/** The standalone main tag (AC-12-19; group F) for `main`, or undefined when the main has no label. */
export function mainTagRule(main: string): TagRule | undefined {
  const label = MAIN_LABELS[main];
  if (!label) return undefined;
  return { tag_id: mainTagId(main), name: label, group: "F", match: { main } };
}

// ---- trigger mapping (open question 6; provisional) ----

/** The combined pattern x carrier slot value, as the layer-3 slots carry it. */
export function patternCarrier(pattern: string, carrier: string): string {
  return `${pattern}|${carrier}`;
}

const P_SWEET_SAVOURY = ["sweet_salty"];
const P_SWEET_SOUR = ["sweet_sour_vinegar", "sweet_sour_fruit"];
const P_SWEET_SOUR_SPICY = ["sweet_sour_spicy"];
const P_MALA = ["mala"];
const P_SOUR_SPICY = ["sour_spicy"];
const P_SPICY_SAVOURY = ["spicy_savoury"];
const P_CLEAN_SAVOURY = ["clean_savoury"];

const C_THICK = ["thick_sauce"];
const C_THICK_OR_LIGHT = ["thick_sauce", "light_sauce"];
const C_LIGHT_OR_PLAIN = ["light_sauce", "plain"];
const C_DRY_CRISP = ["dry_stirfry", "dry_grill_roast", "fried_dry"];
const C_BROTH = ["broth"];
const C_COLD = ["cold_dressed"];

/** Every crisp element but `none` (tag 19 "X = any"). */
const X_ANY = ["rice_crust", "crisp_skin", "fried_coating", "pan_fried_base", "crisp_flatbread", "crunchy_topping"];

const src = (family: string, min: number = K.TAG_SOURCE_MIN): SourceCondition => ({ family, min });

/** A group A rule on the combined pattern x carrier slot: one value as `match`, several as `match_any`. */
function pc(
  tag_id: string,
  name: string,
  patterns: readonly string[],
  carriers: readonly string[],
  extra: Partial<TagRule> = {},
): TagRule {
  const values = patterns.flatMap((p) => carriers.map((c) => patternCarrier(p, c)));
  return values.length === 1
    ? { tag_id, name, group: "A", match: { pattern_carrier: values[0] }, ...extra }
    : { tag_id, name, group: "A", match: {}, match_any: { pattern_carrier: values }, ...extra };
}

function sourceTag(tag_id: string, name: string, family: string): TagRule {
  return { tag_id, name, group: "E", match: {}, source: src(family) };
}

/** Appendix A, groups A-E (49 tags). */
export const TAG_RULES: readonly TagRule[] = Object.freeze([
  // A. Pattern x carrier
  pc("sweet_savoury_sauce", "Sweet-savory sauce", P_SWEET_SAVOURY, C_THICK),
  pc("sweet_and_sour_sauce", "Sweet & sour sauce", P_SWEET_SOUR, C_THICK),
  pc("sweet_sour_spicy_sauce", "Sweet-sour-spicy sauce", P_SWEET_SOUR_SPICY, C_THICK_OR_LIGHT, {
    name_if_all_chinese: "Yu xiang (fish-fragrant) sauce",
    no_main_prefix: true,
  }),
  pc("dry_mala", "Dry mala", P_MALA, C_DRY_CRISP),
  pc("mala_broth", "Mala broth", P_MALA, C_BROTH),
  pc("hot_and_sour_broth", "Hot & sour broth", P_SOUR_SPICY, C_BROTH),
  pc("hot_and_sour_salad", "Hot & sour salad", P_SOUR_SPICY, C_COLD),
  pc("chilli_oil_cold_dish", "Chili-oil cold dish", P_SPICY_SAVOURY, C_COLD),
  pc("spicy_savoury_sauce", "Spicy-savory sauce", P_SPICY_SAVOURY, C_THICK),
  pc("dry_and_spicy", "Dry & spicy", P_SPICY_SAVOURY, C_DRY_CRISP),
  pc("clear_savoury_broth", "Clear savory broth", P_CLEAN_SAVOURY, C_BROTH),
  pc("clean_and_savoury", "Clean & savory", P_CLEAN_SAVOURY, C_LIGHT_OR_PLAIN),
  pc("sweet_savoury_grill", "Sweet-savory grill", P_SWEET_SAVOURY, C_DRY_CRISP, { source: src("roasted_smoky") }),
  { tag_id: "coconut_broth", name: "Coconut broth", group: "A", match: { carrier: "broth" }, source: src("coconut") },
  { tag_id: "curry_sauce", name: "Curry sauce", group: "A", match: { carrier: "thick_sauce" }, source: src("spicy_warm") },
  // B. Crispy element
  { tag_id: "crispy_bottom_rice", name: "Crispy-bottom rice", group: "B", match: { texture: "rice_crust" } },
  { tag_id: "crispy_skin", name: "Crispy skin", group: "B", match: { texture: "crisp_skin" } },
  {
    tag_id: "crispy_fried",
    name: "Crispy fried",
    group: "B",
    match: { texture: "fried_coating" },
    match_not: { carrier: C_THICK },
  },
  { tag_id: "crispy_and_sauced", name: "Crispy & sauced", group: "B", match: { carrier: "thick_sauce" }, match_any: { texture: X_ANY } },
  { tag_id: "crisp_fried_bottom", name: "Crisp-fried bottom", group: "B", match: { texture: "pan_fried_base" } },
  { tag_id: "crispy_pancake", name: "Crispy pancake", group: "B", match: { texture: "crisp_flatbread" } },
  // C. Carrier and how it is eaten (parents)
  { tag_id: "sauce_over_rice", name: "Sauce over rice", group: "C", match: { carrier: "thick_sauce", format: "rice_plate" } },
  { tag_id: "noodle_soup", name: "Noodle soup", group: "C", match: { carrier: "broth", format: "noodle_soup" } },
  {
    tag_id: "tossed_noodles",
    name: "Tossed noodles",
    group: "C",
    match: { format: "noodles_tossed" },
    match_not: { carrier: C_BROTH },
  },
  { tag_id: "cold_dressed", name: "Cold-dressed", group: "C", match: { carrier: "cold_dressed" } },
  { tag_id: "shared_pot", name: "Shared pot", group: "C", match: { format: "shared_pot" } },
  { tag_id: "wraps_and_buns", name: "Wraps & buns", group: "C", match: { format: "wrap_bread" } },
  { tag_id: "dumplings", name: "Dumplings", group: "C", match: { format: "dumpling_bun" } },
  {
    tag_id: "wok_hei",
    name: "Wok hei",
    group: "C",
    match: { carrier: "dry_stirfry" },
    source: src("roasted_smoky", K.TAG_WOK_HEI_ROASTED_MIN),
  },
  // D. Pattern only (parents)
  { tag_id: "mala", name: "Mala", group: "D", match: { pattern: "mala" } },
  { tag_id: "hot_and_sour", name: "Hot & sour", group: "D", match: { pattern: "sour_spicy" } },
  { tag_id: "sweet_savoury", name: "Sweet-savory", group: "D", match: { pattern: "sweet_salty" } },
  { tag_id: "sweet_and_sour", name: "Sweet & sour", group: "D", match: {}, match_any: { pattern: P_SWEET_SOUR } },
  { tag_id: "spicy_savoury", name: "Spicy-savory", group: "D", match: { pattern: "spicy_savoury" } },
  { tag_id: "clean_savoury", name: "Clean savory", group: "D", match: { pattern: "clean_savoury" } },
  // E. Flavor sources (parents)
  sourceTag("citrusy", "Citrusy", "citrusy"),
  sourceTag("fresh_herbs", "Fresh herbs", "herbal"),
  sourceTag("sichuan_pepper", "Sichuan pepper", "numbing"),
  sourceTag("soy_and_bean_paste", "Soy & bean paste", "fermented_bean"),
  sourceTag("sea_umami", "Sea umami", "marine"),
  sourceTag("caramelised", "Caramelized", "caramel"),
  sourceTag("smoky_and_charred", "Smoky & charred", "roasted_smoky"),
  sourceTag("coconut", "Coconut", "coconut"),
  sourceTag("creamy", "Creamy", "dairy_cream"),
  sourceTag("cheesy", "Cheesy", "cheesy"),
  sourceTag("nutty", "Nutty", "nutty"),
  sourceTag("earthy_mushroom", "Earthy mushroom", "mushroom"),
  sourceTag("fruity_tart", "Fruity-tart", "fruity"),
  sourceTag("warm_spices", "Warm spices", "spicy_warm"),
]);
