// Issue #245: hiding a taste-profile tag ("Not right"), AC-12-20, with Undo (PRD rule 4, AC-05-28).
// Spec: docs/features/12-taste-model.md. Synthetic fixture only (tests/taste/fixtures.ts, "Tag fixture").
//
// Interface these tests ask for (apps/web/src/engine/taste/tags/):
//   hideTag(profile, rule) -> profile      stores the tag as hidden (profile.hidden_tags, entries with `tag_id`)
//   unhideTag(profile, tag_id) -> profile  the Undo
// The hidden state lives in the profile, so slotStats / scoreDish (#242) read it: each slot value the rule lists has
// its C lowered by V_NO (C + V_NO) for future scoring. Expected values are worked out by hand in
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
import { hideTag, tagsFor, unhideTag, type TagRule } from "./index";

const DIGITS = 9;
const base = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const ans = (d: SyntheticDish, answer: Answer): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer });
const allEligible = { isEligible: () => true };
const hiddenIds = (p: TasteProfile) =>
  (p as unknown as { hidden_tags: readonly { tag_id: string }[] }).hidden_tags.map((h) => h.tag_id);

// Three Crave dishes with the same slots: every slot value they have gets C = 3 x V_CRAVE / (3 + SHRINK_K) = 0.6.
const H = { main: "game", pattern: "sour_savoury", carrier: "broth" };
const H_DISHES = tagSeries("hide", 3, H);
/** Not answered; shares pattern, carrier, aroma, texture and format with H, not main. */
const X = tagDish("hide-x", { ...H, main: "insect" });
const catalog = catalogOf([...H_DISHES, X]);
const events = H_DISHES.map((d) => ans(d, "crave"));
const p = replay(base(), events, catalog);

const R_PATTERN: TagRule = { tag_id: "sour_savoury_any", name: "Synthetic sour-savoury", match: { pattern: "sour_savoury" } };
const R_FULL: TagRule = { tag_id: "game_sour_savoury_broth", name: "Synthetic game broth", match: { ...H } };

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
    const rules: TagRule[] = DISJOINT_TAG_SLOTS.map((s, k) => ({ tag_id: `T${k + 1}`, name: `Synthetic T${k + 1}`, match: { ...s } }));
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

  it("three-slot rule {main, pattern, carrier}: each listed slot value drops by V_NO to 0.3", () => {
    const before = slotStats(p, catalog);
    const after = slotStats(hideTag(p, R_FULL), catalog);
    expect(after.main.game).toBeCloseTo(0.3, DIGITS);
    expect(after.pattern.sour_savoury).toBeCloseTo(0.3, DIGITS);
    expect(after.carrier.broth).toBeCloseTo(0.3, DIGITS);
    // Slots the rule does not list stay as they were (pattern_carrier is left open: tests.md, open question 4).
    for (const s of ["main_plain", "aroma", "texture", "format"] as const) expect(after[s], s).toEqual(before[s]);
  });

  it("scoreDish reads the drop: combination 2.04 / 5 = 0.408 -> 1.86 / 5 = 0.372; score down by 0.2 x 0.036 = 0.0072", () => {
    const before = scoreDish(X, p, catalog);
    const after = scoreDish(X, hideTag(p, R_PATTERN), catalog);
    expect(before.combination).toBeCloseTo(0.408, DIGITS);
    expect(after.combination).toBeCloseTo(0.372, DIGITS);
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
