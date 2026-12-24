// Issue #245: tag definitions as data (TAG_RULES) match Appendix A of docs/features/12-taste-model.md, and every tag
// name follows the naming rules (AC-12-19; Appendix A naming rules 1-7; AC-05-28; AC-08-24 fixed templates).
import { describe, expect, it } from "vitest";

import { BANNED_TERMS } from "../../templates/wording";
import { TAG_RULES } from "./index";

/** Appendix A, groups A-E: the 49 tags, by group, with tag 3 under its default name. */
const APPENDIX_A: Readonly<Record<"A" | "B" | "C" | "D" | "E", readonly string[]>> = {
  A: [
    "Sweet-savoury sauce",
    "Sweet & sour sauce",
    "Sweet-sour-spicy sauce",
    "Dry mala",
    "Mala broth",
    "Hot & sour broth",
    "Hot & sour salad",
    "Chilli-oil cold dish",
    "Spicy-savoury sauce",
    "Dry & spicy",
    "Clear savoury broth",
    "Clean & savoury",
    "Sweet-savoury grill",
    "Coconut broth",
    "Curry sauce",
  ],
  B: ["Crispy-bottom rice", "Crispy skin", "Crispy fried", "Crispy & sauced", "Crisp-fried bottom", "Crispy pancake"],
  C: ["Sauce over rice", "Noodle soup", "Tossed noodles", "Cold-dressed", "Shared pot", "Wraps & buns", "Dumplings", "Wok hei"],
  D: ["Mala", "Hot & sour", "Sweet-savoury", "Sweet & sour", "Spicy-savoury", "Clean savoury"],
  E: [
    "Citrusy",
    "Fresh herbs",
    "Sichuan pepper",
    "Soy & bean paste",
    "Sea umami",
    "Caramelised",
    "Smoky & charred",
    "Coconut",
    "Creamy",
    "Cheesy",
    "Nutty",
    "Earthy mushroom",
    "Fruity-tart",
    "Warm spices",
  ],
};
/** "Optional, if the funk split lands" (Appendix A): allowed, not required. */
const OPTIONAL = ["Pickled & tangy", "Funky-fermented"];
const ALL_NAMES = Object.values(APPENDIX_A).flat();

/**
 * Words that label the eater (naming rule 2: Lover, Fan, Addict, Sweet tooth, Adventurous eater, Foodie, "You
 * are..."; intensity or rank words Extreme, Hardcore, Super, Pro), plus other person labels from the retired identity
 * phrases (AC-05-02: devotee, seeker, curious) and first or second person words.
 */
const PERSON_LABELS: readonly RegExp[] = [
  /\blovers?\b/i,
  /\bfans?\b/i,
  /\baddicts?\b/i,
  /\bsweet tooth\b/i,
  /\badventurous\b/i,
  /\beaters?\b/i,
  /\bfoodies?\b/i,
  /\byou\b/i,
  /\byour\b/i,
  /\byou're\b/i,
  /\bextreme\b/i,
  /\bhardcore\b/i,
  /\bsuper\b/i,
  /\bpro\b/i,
  /\bdevotees?\b/i,
  /\bseekers?\b/i,
  /\bcurious\b/i,
  /\benthusiasts?\b/i,
  /\bjunkies?\b/i,
  /\bpeople\b/i,
  /\bi\b/i,
  /\bme\b/i,
  /\bmy\b/i,
];

describe("TAG_RULES is Appendix A as data (AC-12-19)", () => {
  it("has the 49 tags of groups A-E, each once, and nothing outside Appendix A", () => {
    expect(ALL_NAMES).toHaveLength(49);
    const names = TAG_RULES.map((r) => r.name);
    for (const n of ALL_NAMES) expect(names, n).toContain(n);
    for (const n of names) expect([...ALL_NAMES, ...OPTIONAL], n).toContain(n);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(Object.entries(APPENDIX_A).flatMap(([g, ns]) => ns.map((n) => [n, g])))("%s is in group %s", (name, group) => {
    expect(TAG_RULES.find((r) => r.name === name)?.group).toBe(group);
  });

  it("has unique tag ids", () => {
    expect(new Set(TAG_RULES.map((r) => r.tag_id)).size).toBe(TAG_RULES.length);
  });
});

describe("tag names follow the naming rules (AC-12-19, Appendix A rules 1-7)", () => {
  const names = [...ALL_NAMES, "Yu xiang (fish-fragrant) sauce"];

  it.each(names)("%s names the food, never the eater (rule 2)", (name) => {
    for (const label of PERSON_LABELS) expect(name, `person label ${label}`).not.toMatch(label);
  });

  it.each(names)("%s uses no banned term (product rule 7)", (name) => {
    for (const banned of BANNED_TERMS) expect(name.toLowerCase(), `banned ${banned}`).not.toMatch(banned);
  });

  it.each(ALL_NAMES)("%s: 1-3 words ('&' not counted), UK spelling, no digit or enum spelling, never salty", (name) => {
    const words = name.split(/\s+/).filter((w) => w !== "&");
    expect(words.length).toBeGreaterThanOrEqual(1);
    expect(words.length).toBeLessThanOrEqual(3);
    expect(name).not.toMatch(/\bsavory\b|\bflavor\b/i);
    expect(name).not.toMatch(/\d|_/);
    expect(name).not.toMatch(/\bsalty\b/i);
  });

  it("every rule name in TAG_RULES passes the person-label and banned-term checks", () => {
    for (const r of TAG_RULES) {
      for (const label of PERSON_LABELS) expect(r.name, `${r.tag_id} ${label}`).not.toMatch(label);
      for (const banned of BANNED_TERMS) expect(r.name.toLowerCase(), `${r.tag_id} ${banned}`).not.toMatch(banned);
    }
  });

  it("the person-label check catches the labels it is meant to catch", () => {
    for (const bad of ["Braise Lover", "Noodle fan", "Chilli addict", "Sweet tooth", "Adventurous eater", "Foodie pick", "You are a mala person", "Extreme heat", "Hardcore mala", "Super crispy", "Pro griller", "Warm-spice devotee"]) {
      expect(PERSON_LABELS.some((re) => re.test(bad)), bad).toBe(true);
    }
    for (const ok of ALL_NAMES) expect(PERSON_LABELS.some((re) => re.test(ok)), ok).toBe(false);
  });
});
