// Issue #245: hiding a taste-profile tag ("Not right"), AC-12-20, with Undo (PRD rule 4, AC-05-28).
// Spec: docs/features/12-taste-model.md. Synthetic fixture only (tests/taste/fixtures.ts, "Tag fixture").
//
// Interface these tests ask for (apps/web/src/engine/taste/tags/):
//   hideTag(profile, rule) -> profile      stores the tag as hidden (profile.hidden_tags, entries with `tag_id`)
//   unhideTag(profile, tag_id) -> profile  the Undo
// The hidden state lives in the profile (coordinator default: the server loads it from the #247 table
// user_hidden_tags into profile.hidden_tags), so slotStats / scoreDish (#242) read it: each slot value that defines a
// hidden tag has its C lowered by V_NO (C + V_NO) once, however many hidden tags share it (AC-12-20 as rewritten
// 2026-12-24). A pattern x carrier rule defines the one combined pattern_carrier slot (coordinator default).
// Expected values are worked out by hand in
// .agent-handoff/245/tests.md. SLOT_WEIGHTS sum to 5.0. Tolerance 1e-9.
import { describe, expect, it } from "vitest";

import { DISJOINT_TAG_SLOTS, catalogOf, deepFreeze, tagDish, tagSeries, type SyntheticDish } from "../../../../tests/taste/fixtures";
import { TASTE_CONSTANTS as K } from "../../config/taste-constants";
import {
  createProfile,
  replay,
  scoreDish,
  slotStats,
  type Answer,
  type TasteEvent,
  type TasteProfile,
} from "../index";
import { TAG_RULES, hideTag, mainTagRule, tagsFor, unhideTag, type TagRule } from "./index";

const DIGITS = 9;
const base = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const ans = (d: SyntheticDish, answer: Answer): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer });
const allEligible = { isEligible: () => true };
const hiddenIds = (p: TasteProfile) =>
  (p as unknown as { hidden_tags: readonly { tag_id: string }[] }).hidden_tags.map((h) => h.tag_id);

// Three Crave dishes with the same slots: every slot value they have gets C = 3 x V_CRAVE / (3 + SHRINK_K) = 0.6.
const H = { main: "game", pattern: "sour_savoury", carrier: "broth" };
const H_DISHES = tagSeries("hide", 3, H);
/** Not answered; shares pattern, carrier, texture and format with H, not main (no aroma source: empty aroma, #268). */
const X = tagDish("hide-x", { ...H, main: "insect" });
const catalog = catalogOf([...H_DISHES, X]);
const events = H_DISHES.map((d) => ans(d, "crave"));
const p = replay(base(), events, catalog);

const R_PATTERN: TagRule = {
  tag_id: "sour_savoury_any",
  name: "Synthetic sour-savory",
  group: "D",
  match: { pattern: "sour_savoury" },
};
/** Main + the one combined pattern x carrier slot (coordinator default): 2 defining slots. */
const R_FULL: TagRule = {
  tag_id: "game_sour_savoury_broth",
  name: "Synthetic game broth",
  group: "A",
  match: { main: "game", pattern_carrier: "sour_savoury|broth" },
};
/** Shares the slot value pattern = sour_savoury with R_PATTERN. */
const R_SHARED: TagRule = {
  tag_id: "game_sour_savoury",
  name: "Synthetic game sour-savory",
  group: "A",
  match: { main: "game", pattern: "sour_savoury" },
};

describe("hiding a tag stores it as hidden (AC-12-20)", () => {
  it("a new profile has no hidden tag", () => {
    expect(hiddenIds(base())).toEqual([]);
  });

  it("the hidden tag is stored and no longer shows, even though its evidence still qualifies", () => {
    expect(tagsFor(p, catalog, { ...allEligible, rules: [R_PATTERN] }).map((t) => t.tag_id)).toEqual([R_PATTERN.tag_id]);
    const hidden = hideTag(p, R_PATTERN);
    expect(hiddenIds(hidden)).toEqual([R_PATTERN.tag_id]);
    // C[pattern, sour_savoury] after the hide = 0.6 + V_NO = 0.3 > 0, 3 Craves, share 1: hidden, not filtered out.
    expect(tagsFor(hidden, catalog, { ...allEligible, rules: [R_PATTERN] })).toEqual([]);
  });

  it("changes no other profile field (anchors, answers, ceilings, lists, familiarity)", () => {
    const hidden = hideTag(p, R_FULL);
    expect({ ...hidden, hidden_tags: (p as unknown as { hidden_tags: unknown }).hidden_tags }).toEqual(p);
  });

  it("never changes its input, and the result is plain JSON", () => {
    const frozen = deepFreeze(replay(base(), events, catalog));
    const hidden = hideTag(frozen, R_FULL);
    expect(frozen).toEqual(p);
    expect(JSON.parse(JSON.stringify(hidden))).toEqual(hidden);
  });

  it("a hidden tag frees its place for the next tag (TAG_MAX_SHOWN still applies)", () => {
    const series = DISJOINT_TAG_SLOTS.map((s, k) => tagSeries(`h${k + 1}`, 3, s));
    const rules: TagRule[] = DISJOINT_TAG_SLOTS.map((s, k) => ({
      tag_id: `T${k + 1}`,
      name: `Synthetic T${k + 1}`,
      group: "A",
      match: { main: s.main, pattern_carrier: `${s.pattern}|${s.carrier}` },
    }));
    const cat = catalogOf(series.flat());
    const q = replay(base(), series.flat().map((d) => ans(d, "crave")), cat);
    const shown = tagsFor(hideTag(q, rules[5]), cat, { ...allEligible, rules }).map((t) => t.tag_id);
    expect(shown).toEqual(["T5", "T4", "T3", "T2", "T1"].slice(0, K.TAG_MAX_SHOWN));
  });
});

describe("its slot values' C drop by V_NO for future scoring (AC-12-20)", () => {
  it("before the hide, every slot value of the three Craves has C = 3 / (3 + 2) = 0.6", () => {
    const c = slotStats(p, catalog);
    expect(c.pattern.sour_savoury).toBeCloseTo(0.6, DIGITS);
    expect(c.carrier.broth).toBeCloseTo(0.6, DIGITS);
    expect(c.main.game).toBeCloseTo(0.6, DIGITS);
  });

  it("single-slot rule {pattern: sour_savoury}: C[pattern, sour_savoury] = 0.6 + V_NO = 0.3; every other cell unchanged", () => {
    const before = slotStats(p, catalog);
    const after = slotStats(hideTag(p, R_PATTERN), catalog);
    expect(after.pattern.sour_savoury).toBeCloseTo(0.3, DIGITS);
    expect(after.pattern.sour_savoury).toBeCloseTo(before.pattern.sour_savoury + K.V_NO, DIGITS);
    for (const s of ["pattern_carrier", "main_plain", "carrier", "main", "aroma", "texture", "format"] as const) {
      expect(after[s], s).toEqual(before[s]);
    }
  });

  it("rule {main, pattern_carrier}: C[main, game] and C[pattern_carrier, sour_savoury|broth] drop to 0.3; pattern and carrier do not", () => {
    const before = slotStats(p, catalog);
    const after = slotStats(hideTag(p, R_FULL), catalog);
    expect(after.main.game).toBeCloseTo(0.3, DIGITS);
    expect(after.pattern_carrier["sour_savoury|broth"]).toBeCloseTo(0.3, DIGITS);
    for (const s of ["pattern", "carrier", "main_plain", "aroma", "texture", "format"] as const) {
      expect(after[s], s).toEqual(before[s]);
    }
  });

  it("two hidden tags sharing pattern = sour_savoury: that value drops by V_NO once (0.3, not 0.0)", () => {
    const after = slotStats(hideTag(hideTag(p, R_PATTERN), R_SHARED), catalog);
    expect(after.pattern.sour_savoury).toBeCloseTo(0.3, DIGITS);
    expect(after.main.game).toBeCloseTo(0.3, DIGITS);
    const other = slotStats(hideTag(hideTag(p, R_SHARED), R_PATTERN), catalog);
    expect(other).toEqual(after);
  });

  it("hiding a tag that is already hidden changes nothing", () => {
    const once = hideTag(p, R_PATTERN);
    expect(hideTag(once, R_PATTERN)).toEqual(once);
    expect(slotStats(hideTag(once, R_PATTERN), catalog).pattern.sour_savoury).toBeCloseTo(0.3, DIGITS);
  });

  it("unhiding one of two tags that share a value keeps the drop for the other", () => {
    const both = hideTag(hideTag(p, R_PATTERN), R_SHARED);
    const after = slotStats(unhideTag(both, R_PATTERN.tag_id), catalog);
    expect(after.pattern.sour_savoury).toBeCloseTo(0.3, DIGITS);
  });

  // #268: these dishes have no aroma source, so their aroma is empty and adds nothing (was C["none"] = 0.6, i.e.
  // 0.6 x 0.6 = 0.36 of the weighted sum: 2.04 -> 1.68 before, 1.86 -> 1.50 after; the score change is the same).
  it("scoreDish reads the drop: combination 1.68 / 5 = 0.336 -> 1.50 / 5 = 0.3; score down by 0.2 x 0.036 = 0.0072", () => {
    const before = scoreDish(X, p, catalog);
    const after = scoreDish(X, hideTag(p, R_PATTERN), catalog);
    expect(before.combination).toBeCloseTo(0.336, DIGITS);
    expect(after.combination).toBeCloseTo(0.3, DIGITS);
    expect(after.nearest_loved).toBeCloseTo(before.nearest_loved, DIGITS);
    expect(after.penalty).toBe(before.penalty);
    expect(after.score - before.score).toBeCloseTo(-0.0072, DIGITS);
  });
});

describe("Undo restores (PRD rule 4) and replay keeps the hidden state (AC-12-08)", () => {
  it("unhideTag after hideTag gives back the same profile, slot statistics and tags", () => {
    const restored = unhideTag(hideTag(p, R_PATTERN), R_PATTERN.tag_id);
    expect(restored).toEqual(p);
    expect(slotStats(restored, catalog)).toEqual(slotStats(p, catalog));
    expect(tagsFor(restored, catalog, { ...allEligible, rules: [R_PATTERN] }).map((t) => t.tag_id)).toEqual([R_PATTERN.tag_id]);
  });

  it("unhiding one tag keeps the other hidden", () => {
    const both = hideTag(hideTag(p, R_PATTERN), R_FULL);
    expect(hiddenIds(unhideTag(both, R_PATTERN.tag_id))).toEqual([R_FULL.tag_id]);
  });

  it("hiding commutes with replaying answers: hide then answer equals answer then hide", () => {
    expect(replay(hideTag(base(), R_FULL), events, catalog)).toEqual(hideTag(p, R_FULL));
  });

  it("a hidden tag stays hidden when the profile is rebuilt from the answers", () => {
    const rebuilt = replay(hideTag(base(), R_PATTERN), events, catalog);
    expect(hiddenIds(rebuilt)).toEqual([R_PATTERN.tag_id]);
    expect(tagsFor(rebuilt, catalog, { ...allEligible, rules: [R_PATTERN] })).toEqual([]);
  });

  it("Undo after later answers equals the profile of a user who never hid the tag", () => {
    const later = replay(hideTag(base(), R_PATTERN), events, catalog);
    expect(unhideTag(later, R_PATTERN.tag_id)).toEqual(p);
  });
});

// ---- round 5 (owner approved 2026-12-24): default TAG_RULES, standalone main tag, source tags, multi-value slots ----
//
// These tests call hideTag(profile, rule, catalog). The catalog is the third argument because AC-12-20 now drops
// V_NO only on the values a multi-value tag's own evidence dishes have, which needs the dishes' slots. An
// implementation that works this out later (in slotStats) may ignore the argument; it must be optional so the
// two-argument calls above still type-check.

const FREE = ["funky_savoury", "sour_savoury", "rich_savoury"];
const ruleNamed = (name: string): TagRule => {
  const r = TAG_RULES.find((x) => x.name === name);
  if (!r) throw new Error(`test: no TAG_RULES entry named ${name}`);
  return r;
};
const namesOf = (q: TasteProfile, cat: ReturnType<typeof catalogOf>, rules?: readonly TagRule[]) =>
  tagsFor(q, cat, { ...allEligible, ...(rules ? { rules } : {}) }).map((t) => t.name);

describe("hiding a standalone main tag (AC-12-20; correctness review finding 8.1)", () => {
  // 3 fish Craves over 3 patterns and 3 carriers: the only tag is the standalone main tag "Fish".
  // C[main, fish] = 3 x 1.0 / (3 + 2) = 0.6; after the hide 0.6 + V_NO = 0.3.
  const SPREAD = [
    { pattern: "mala", carrier: "broth" },
    { pattern: "sour_spicy", carrier: "fried_dry" },
    { pattern: "clean_savoury", carrier: "plain" },
  ];
  const FISH = SPREAD.map((s, i) => tagDish(`mf-${i}`, { main: "fish", ...s }));
  const cat = catalogOf(FISH);
  const q = replay(base(), FISH.map((d) => ans(d, "crave")), cat);
  const rule = mainTagRule("fish");

  it("the main tag shows before, is stored as hidden and no longer shows after", () => {
    expect(rule).toBeDefined();
    expect(namesOf(q, cat)).toEqual(["Fish"]);
    const hidden = hideTag(q, rule!, cat);
    expect(hiddenIds(hidden)).toEqual([rule!.tag_id]);
    expect(tagsFor(hidden, cat, allEligible)).toEqual([]);
  });

  it("C[main, fish] drops from 0.6 to 0.3; every other slot is unchanged", () => {
    const before = slotStats(q, cat);
    const after = slotStats(hideTag(q, rule!, cat), cat);
    expect(before.main.fish).toBeCloseTo(0.6, DIGITS);
    expect(after.main.fish).toBeCloseTo(0.3, DIGITS);
    for (const s of ["pattern", "carrier", "pattern_carrier", "main_plain", "aroma", "texture", "format"] as const) {
      expect(after[s], s).toEqual(before[s]);
    }
  });
});

describe("hiding a flavor-source tag with no slot behind it only hides the tag (AC-12-20, 2026-12-24)", () => {
  // numbing, marine and fermented_bean are not aroma families, so no slot holds them. For each, 3 Craves of its own
  // with that source at 0.6, over 3 patterns (span 3 >= TAG_SOURCE_SPAN_MIN) and 3 mains (no prefix): Sichuan
  // pepper, Sea umami and Soy & bean paste all show. (Own dishes per source, so the TAG_EXAMPLE_MAX_TAGS cap does
  // not starve the third tag of examples.)
  const FAMILIES = ["numbing", "marine", "fermented_bean"];
  const dishes = FAMILIES.flatMap((family) =>
    ["pork", "beef", "lamb_goat"].map((main, i) =>
      tagDish(`src-${family}-${i}`, { main, pattern: FREE[i], carrier: "plain", sources: { [family]: 0.6 } }),
    ),
  );
  const Y = tagDish("src-y", { main: "pork", pattern: "funky_savoury", carrier: "plain", sources: { numbing: 0.6, marine: 0.6, fermented_bean: 0.6 } });
  const cat = catalogOf([...dishes, Y]);
  const q = replay(base(), dishes.map((d) => ans(d, "crave")), cat);
  const NAMES = ["Sichuan pepper", "Sea umami", "Soy & bean paste"];

  it("precondition: all three source tags show", () => {
    expect([...namesOf(q, cat)].sort()).toEqual([...NAMES].sort());
  });

  it.each(NAMES)("hiding %s: stored, no longer shown, the other two still show", (name) => {
    const hidden = hideTag(q, ruleNamed(name), cat);
    expect(hiddenIds(hidden)).toEqual([ruleNamed(name).tag_id]);
    const shown = namesOf(hidden, cat);
    expect(shown).not.toContain(name);
    expect([...shown].sort()).toEqual(NAMES.filter((n) => n !== name).sort());
  });

  it.each(NAMES)("hiding %s changes no slot statistic and no score", (name) => {
    const hidden = hideTag(q, ruleNamed(name), cat);
    expect(slotStats(hidden, cat)).toEqual(slotStats(q, cat));
    expect(scoreDish(Y, hidden, cat)).toEqual(scoreDish(Y, q, cat));
  });
});

describe("a tag with several values on one slot: hide and C use only its evidence dishes' values (AC-12-19, AC-12-20)", () => {
  // Crispy & sauced (Appendix A tag 19): C = thick sauce and X = any crisp element.
  const CS = ruleNamed("Crispy & sauced");

  it("evidence all fried_coating: hiding drops texture fried_coating and carrier thick_sauce only (0.6 -> 0.3)", () => {
    const ds = ["pork", "beef", "lamb_goat"].map((main, i) =>
      tagDish(`csa-${i}`, { main, pattern: FREE[i], carrier: "thick_sauce", crisp: "fried_coating" }),
    );
    const cat = catalogOf(ds);
    const q = replay(base(), ds.map((d) => ans(d, "crave")), cat);
    expect(namesOf(q, cat, [CS])).toEqual(["Crispy & sauced"]);
    const before = slotStats(q, cat);
    const after = slotStats(hideTag(q, CS, cat), cat);
    expect(before.texture.fried_coating).toBeCloseTo(0.6, DIGITS);
    expect(after.texture.fried_coating).toBeCloseTo(0.3, DIGITS);
    expect(after.carrier.thick_sauce).toBeCloseTo(0.3, DIGITS);
    // No other crisp element gets a C: rice_crust, crisp_skin, pan_fried_base, crisp_flatbread, crunchy_topping.
    expect(Object.keys(after.texture)).toEqual(["fried_coating"]);
  });

  it("evidence fried_coating x2 + crisp_skin x1: both drop (0.5 -> 0.2, 1/3 -> 1/30); rice_crust untouched, so its score holds", () => {
    const ds = [
      tagDish("csb-0", { main: "pork", pattern: FREE[0], carrier: "thick_sauce", crisp: "fried_coating" }),
      tagDish("csb-1", { main: "beef", pattern: FREE[1], carrier: "thick_sauce", crisp: "fried_coating" }),
      tagDish("csb-2", { main: "lamb_goat", pattern: FREE[2], carrier: "thick_sauce", crisp: "crisp_skin" }),
    ];
    // Shares no hidden value: carrier light_sauce, crisp rice_crust.
    const Y = tagDish("csb-y", { main: "egg", pattern: "funky_savoury", carrier: "light_sauce", crisp: "rice_crust" });
    const cat = catalogOf([...ds, Y]);
    const q = replay(base(), ds.map((d) => ans(d, "crave")), cat);
    expect(namesOf(q, cat, [CS])).toEqual(["Crispy & sauced"]);
    const hidden = hideTag(q, CS, cat);
    const after = slotStats(hidden, cat);
    expect(after.texture.fried_coating).toBeCloseTo(2 / 4 + K.V_NO, DIGITS);
    expect(after.texture.crisp_skin).toBeCloseTo(1 / 3 + K.V_NO, DIGITS);
    expect(Object.keys(after.texture).sort()).toEqual(["crisp_skin", "fried_coating"]);
    expect(scoreDish(Y, hidden, cat).combination).toBeCloseTo(scoreDish(Y, q, cat).combination, DIGITS);
  });

  it("C = mean over the slots; the texture slot is the mean over its distinct evidence values, not over dishes", () => {
    // Evidence (thick_sauce with a crisp element; share 4/4):
    //   1 fried_coating Crave, 3 crisp_skin Would orders (mains differ: no standalone main tag from them).
    // Not evidence (carrier or crisp element misses the rule), but they set the C cells:
    //   8 fried_coating Craves on carrier plain, 30 crisp_skin Wouldn't orders on carrier plain,
    //   20 thick_sauce Wouldn't orders with no crisp element.
    //   C[texture, fried_coating] = (1 + 8) / (9 + 2)               =  9 / 11   =  0.818182
    //   C[texture, crisp_skin]    = (0.9 - 9) / (33 + 2)            = -8.1 / 35 = -0.231429
    //   C[carrier, thick_sauce]   = (1 + 0.9 - 6) / (24 + 2)        = -4.1 / 26 = -0.157692
    //   texture over distinct values: (0.818182 - 0.231429) / 2      =  0.293377
    //   tag C = (-0.157692 + 0.293377) / 2 = 0.067842 > 0: shows.
    //   (Averaged over the 4 dishes instead: texture (0.818182 - 3 x 0.231429) / 4 = 0.030974, tag C = -0.063359.)
    const fc = tagDish("csm-fc", { main: "pork", pattern: FREE[0], carrier: "thick_sauce", crisp: "fried_coating" });
    const cs = ["beef", "lamb_goat", "egg"].map((main, i) =>
      tagDish(`csm-cs-${i}`, { main, pattern: FREE[i], carrier: "thick_sauce", crisp: "crisp_skin" }),
    );
    const fcPlain = tagSeries("csm-fp", 8, { main: "vegetable", pattern: "sour_savoury", carrier: "plain", crisp: "fried_coating" });
    const csPlain = tagSeries("csm-cp", 30, { main: "game", pattern: "sour_savoury", carrier: "plain", crisp: "crisp_skin" });
    const thickNone = tagSeries("csm-tn", 20, { main: "insect", pattern: "sour_savoury", carrier: "thick_sauce" });
    const all = [fc, ...cs, ...fcPlain, ...csPlain, ...thickNone];
    const cat = catalogOf(all);
    const events = [
      ans(fc, "crave"),
      ...cs.map((d) => ans(d, "would_order")),
      ...fcPlain.map((d) => ans(d, "crave")),
      ...csPlain.map((d) => ans(d, "wouldnt_order")),
      ...thickNone.map((d) => ans(d, "wouldnt_order")),
    ];
    const q = replay(base(), events, cat);
    const c = slotStats(q, cat);
    expect(c.texture.fried_coating).toBeCloseTo(9 / 11, DIGITS);
    expect(c.texture.crisp_skin).toBeCloseTo(-8.1 / 35, DIGITS);
    expect(c.carrier.thick_sauce).toBeCloseTo(-4.1 / 26, DIGITS);
    const shown = tagsFor(q, cat, { ...allEligible, rules: [CS] });
    expect(shown.map((t) => t.tag_id)).toContain(CS.tag_id);
    expect(shown.find((t) => t.tag_id === CS.tag_id)?.n_evidence).toBe(4);
  });

  it("round 6 guard: an allowed value no evidence dish has (rice_crust) is not in the mean, however low its C", () => {
    // Evidence: 3 fried_coating Craves on thick_sauce. Not evidence: 30 rice_crust Wouldn't orders on plain, 40
    // thick_sauce Wouldn't orders with no crisp element.
    //   C[texture, fried_coating] = 3 / (3 + 2)              =  0.6
    //   C[texture, rice_crust]    = -9 / (30 + 2)            = -0.28125
    //   C[carrier, thick_sauce]   = (3 - 12) / (43 + 2)      = -0.2
    //   evidence values only: tag C = (-0.2 + 0.6) / 2      =  0.2 > 0: shows.
    //   (Over every allowed value with a C: texture (0.6 - 0.28125) / 2 = 0.159375, tag C = -0.0203125: hidden.)
    const ev = ["pork", "beef", "lamb_goat"].map((main, i) =>
      tagDish(`csr-${i}`, { main, pattern: FREE[i], carrier: "thick_sauce", crisp: "fried_coating" }),
    );
    const rc = tagSeries("csr-rc", 30, { main: "vegetable", pattern: "sour_savoury", carrier: "plain", crisp: "rice_crust" });
    const tn = tagSeries("csr-tn", 40, { main: "insect", pattern: "sour_savoury", carrier: "thick_sauce" });
    const cat = catalogOf([...ev, ...rc, ...tn]);
    const q = replay(
      base(),
      [...ev.map((d) => ans(d, "crave")), ...rc.map((d) => ans(d, "wouldnt_order")), ...tn.map((d) => ans(d, "wouldnt_order"))],
      cat,
    );
    const c = slotStats(q, cat);
    expect(c.texture.fried_coating).toBeCloseTo(0.6, DIGITS);
    expect(c.texture.rice_crust).toBeCloseTo(-9 / 32, DIGITS);
    expect(c.carrier.thick_sauce).toBeCloseTo(-0.2, DIGITS);
    expect(namesOf(q, cat, [CS])).toEqual(["Crispy & sauced"]);
  });
});
