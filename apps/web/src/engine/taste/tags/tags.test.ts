// Issue #245: taste-profile tags, the selection, ranking and example rules (AC-12-19 as rewritten 2026-12-24 in the
// spec-gap sweep, AC-05-28). Spec: docs/features/12-taste-model.md. Synthetic fixture only (tests/taste/fixtures.ts,
// "Tag fixture"); no staged CSV row, no owner answer. Appendix A's own tag list is tested in appendix.test.ts.
//
// Interface these tests ask for (apps/web/src/engine/taste/tags/):
//   tagsFor(profile, catalog, { isEligible, rules? }) -> Tag[]   (rules default to TAG_RULES)
//   TagRule = { tag_id, name, group: "A" | "B" | "C" | "D" | "E", match: Partial<Record<SlotName, string>> }; a dish
//     matches when every listed slot equals. Extra fields an implementation needs (negations, source strengths)
//     must be optional, so the plain rules below still type-check.
//   Tag = { tag_id, name, examples: version_id[], n_evidence }   (n_evidence = number of positive dishes)
//   hideTag(profile, rule) / unhideTag(profile, tag_id)   (AC-12-20; see hide.test.ts)
//
// Rules as tested (AC-12-19): positive = Crave (or favourite) or Would order; share = positives / (positives +
// Wouldn't order) over the matching answered dishes (No impression left out); C = mean of C[s, v] over the defining
// slots; rank = evidence (TAG_EVIDENCE_CRAVE per Crave + TAG_EVIDENCE_LIKE per Would order), then the newest Crave,
// then the most specific (more defining slots), then tag_id (coordinator default). Every expected value is worked
// out by hand in .agent-handoff/245/tests.md. The preconditions block checks the scenarios against the table values.
import { describe, expect, it } from "vitest";

import {
  DISJOINT_TAG_SLOTS,
  catalogOf,
  deepFreeze,
  tagDish,
  tagSeries,
  type SyntheticDish,
  type TagSlots,
} from "../../../../tests/taste/fixtures";
import { TASTE_CONSTANTS as K } from "../../config/taste-constants";
import { eligible } from "../../eligibility/eligibility";
import { makeDish, makeRules } from "../../eligibility/test-fixtures";
import type { Dish } from "../../types";
import { createProfile, replay, undo, type Answer, type TasteEvent, type TasteProfile } from "../index";
import { hideTag, tagsFor, type Tag, type TagRule } from "./index";

const base = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const ans = (d: SyntheticDish, answer: Answer): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer });
const allEligible = { isEligible: () => true };
const ids = (tags: readonly Tag[]) => tags.map((t) => t.tag_id);
const vids = (ds: readonly SyntheticDish[]) => ds.map((d) => d.version_id);

/** A group-A rule on main + the combined pattern x carrier slot of `s` (2 defining slots). */
function ruleOf(tag_id: string, s: TagSlots): TagRule {
  return {
    tag_id,
    name: `Synthetic tag ${tag_id}`,
    group: "A",
    match: { main: s.main, pattern_carrier: `${s.pattern}|${s.carrier}` },
  };
}

function tagsAfter(events: readonly TasteEvent[], dishes: readonly SyntheticDish[], rules: readonly TagRule[]) {
  const catalog = catalogOf(dishes);
  return tagsFor(replay(base(), events, catalog), catalog, { ...allEligible, rules });
}

// ---- scenario data ----

const GAME: TagSlots = { main: "game", pattern: "sour_savoury", carrier: "broth" };
const GAME_DISHES = tagSeries("game", K.TAG_MIN_EVIDENCE + 1, GAME);
const R_GAME = ruleOf("game_sour_savoury_broth", GAME);

const SHARE: TagSlots = { main: "insect", pattern: "funky_savoury", carrier: "dry_stirfry" };
const SHARE_DISHES = tagSeries("share", 20, SHARE);
const R_SHARE = ruleOf("insect_funky_savoury_dry_stirfry", SHARE);

const ORDER_DISHES = DISJOINT_TAG_SLOTS.map((s, k) => tagSeries(`o${k + 1}`, 5, s));
const ORDER_RULES = DISJOINT_TAG_SLOTS.map((s, k) => ruleOf(`T${k + 1}`, s));

const EX: TagSlots = { main: "beef", pattern: "sweet_salty", carrier: "porridge" };
const EX_DISHES = tagSeries("ex", 5, EX);
const R_EX = ruleOf("beef_sweet_salty_porridge", EX);

describe("preconditions: the hand-built scenarios against the constants table", () => {
  it("evidence floor: TAG_MIN_EVIDENCE >= 2 and the series has TAG_MIN_EVIDENCE + 1 dishes", () => {
    expect(K.TAG_MIN_EVIDENCE).toBeGreaterThanOrEqual(2);
    expect(GAME_DISHES.length).toBe(K.TAG_MIN_EVIDENCE + 1);
    expect(3).toBeGreaterThanOrEqual(K.TAG_MIN_EVIDENCE);
  });
  it("3/4 and 15/20 meet TAG_POS_SHARE; 3/5 and 14/19 (0.7368...) do not", () => {
    expect(3 / 4).toBeGreaterThanOrEqual(K.TAG_POS_SHARE);
    expect(15 / 20).toBeGreaterThanOrEqual(K.TAG_POS_SHARE);
    expect(3 / 5).toBeLessThan(K.TAG_POS_SHARE);
    expect(14 / 19).toBeLessThan(K.TAG_POS_SHARE);
  });
  it("evidence weights: 3 Crave + 1 Would order > 3 Crave > 3 Would order (10 > 9 > 3)", () => {
    expect(3 * K.TAG_EVIDENCE_CRAVE + K.TAG_EVIDENCE_LIKE).toBeGreaterThan(3 * K.TAG_EVIDENCE_CRAVE);
    expect(3 * K.TAG_EVIDENCE_CRAVE).toBeGreaterThan(3 * K.TAG_EVIDENCE_LIKE);
    expect(4 * K.TAG_EVIDENCE_CRAVE).toBeGreaterThan(3 * K.TAG_EVIDENCE_CRAVE + 2 * K.TAG_EVIDENCE_LIKE);
  });
  it("the ordering scenario has more qualifying tags than TAG_MAX_SHOWN", () => {
    expect(ORDER_RULES.length).toBeGreaterThan(K.TAG_MAX_SHOWN);
  });
  it("examples: TAG_EXAMPLES_MIN = 2 <= TAG_EXAMPLES_MAX = 3 and a dish may serve TAG_EXAMPLE_MAX_TAGS = 2 tags", () => {
    expect([K.TAG_EXAMPLES_MIN, K.TAG_EXAMPLES_MAX, K.TAG_EXAMPLE_MAX_TAGS]).toEqual([2, 3, 2]);
  });
});

describe("evidence: at least TAG_MIN_EVIDENCE Crave or Would order dishes match the rule (AC-12-19)", () => {
  const n = K.TAG_MIN_EVIDENCE;

  it("no tag with TAG_MIN_EVIDENCE - 1 positive dishes (share 1, C > 0: only evidence blocks it)", () => {
    const events = GAME_DISHES.slice(0, n - 1).map((d, i) => ans(d, i % 2 === 0 ? "crave" : "would_order"));
    expect(tagsAfter(events, GAME_DISHES, [R_GAME])).toEqual([]);
  });

  it("the tag shows with exactly TAG_MIN_EVIDENCE positive dishes; n_evidence counts them", () => {
    const events = GAME_DISHES.slice(0, n).map((d, i) => ans(d, i % 2 === 0 ? "crave" : "would_order"));
    const tags = tagsAfter(events, GAME_DISHES, [R_GAME]);
    expect(ids(tags)).toEqual([R_GAME.tag_id]);
    expect(tags[0].n_evidence).toBe(n);
    // The name may carry a main prefix (all dishes share main game; appendix.test.ts tests the prefix rule).
    expect(tags[0].name.toLowerCase()).toContain(R_GAME.name.toLowerCase());
  });

  it("a No impression answer is not evidence", () => {
    const events = [...GAME_DISHES.slice(0, n - 1).map((d) => ans(d, "crave")), ans(GAME_DISHES[n - 1], "no_impression")];
    expect(tagsAfter(events, GAME_DISHES, [R_GAME])).toEqual([]);
  });

  it("a Wouldn't order answer is not evidence", () => {
    const events = [...GAME_DISHES.slice(0, n - 1).map((d) => ans(d, "crave")), ans(GAME_DISHES[n - 1], "wouldnt_order")];
    expect(tagsAfter(events, GAME_DISHES, [R_GAME])).toEqual([]);
  });

  it("an onboarding favourite counts as Crave evidence", () => {
    const events: TasteEvent[] = GAME_DISHES.slice(0, n).map((d) => ({ kind: "favourite", version_id: d.version_id }));
    expect(ids(tagsAfter(events, GAME_DISHES, [R_GAME]))).toEqual([R_GAME.tag_id]);
  });

  it("dishes that miss one slot of the rule are not evidence", () => {
    const other = tagSeries("game-other", n, { ...GAME, carrier: "porridge" });
    const events = [...GAME_DISHES.slice(0, n - 1), ...other].map((d) => ans(d, "crave"));
    expect(tagsAfter(events, [...GAME_DISHES, ...other], [R_GAME])).toEqual([]);
  });

  it("No impression answers are left out of the share (3 Crave + 1 No impression shows)", () => {
    const events = [...GAME_DISHES.slice(0, n).map((d) => ans(d, "crave")), ans(GAME_DISHES[n], "no_impression")];
    expect(ids(tagsAfter(events, GAME_DISHES, [R_GAME]))).toEqual([R_GAME.tag_id]);
  });
});

describe("share = (Crave + Would order) / (Crave + Would order + Wouldn't order) >= TAG_POS_SHARE (AC-12-19)", () => {
  const S = SHARE_DISHES;

  it("3 Crave + 1 Wouldn't order: 3/4 = 0.75, shows", () => {
    const events = [...S.slice(0, 3).map((d) => ans(d, "crave")), ans(S[3], "wouldnt_order")];
    const tags = tagsAfter(events, S, [R_SHARE]);
    expect(ids(tags)).toEqual([R_SHARE.tag_id]);
    expect(tags[0].n_evidence).toBe(3);
  });

  it("3 Crave + 2 Wouldn't order: 3/5 = 0.6, no tag", () => {
    const events = [...S.slice(0, 3).map((d) => ans(d, "crave")), ...S.slice(3, 5).map((d) => ans(d, "wouldnt_order"))];
    expect(tagsAfter(events, S, [R_SHARE])).toEqual([]);
  });

  it("15 Would order + 5 Wouldn't order: 15/20 = 0.75 exactly, shows", () => {
    const events = [...S.slice(0, 15).map((d) => ans(d, "would_order")), ...S.slice(15, 20).map((d) => ans(d, "wouldnt_order"))];
    const tags = tagsAfter(events, S, [R_SHARE]);
    expect(ids(tags)).toEqual([R_SHARE.tag_id]);
    expect(tags[0].n_evidence).toBe(15);
  });

  it("14 Would order + 5 Wouldn't order: 14/19 = 0.7368421053 (just under 0.75), no tag", () => {
    const events = [...S.slice(0, 14).map((d) => ans(d, "would_order")), ...S.slice(15, 20).map((d) => ans(d, "wouldnt_order"))];
    expect(tagsAfter(events, S, [R_SHARE])).toEqual([]);
  });
});

describe("C = mean of C[s, v] over the defining slots, must be > 0 (AC-12-19 with AC-12-20)", () => {
  // Rule {main: pork, carrier: light_sauce}. Its dishes: 3 Would order + 1 Wouldn't order (share 3/4). Two more pork
  // Craves on another carrier raise C[main, pork] but are not evidence (carrier plain).
  //   C[main, pork]           = (0.9 - 0.3 + 2.0) / (6 + 2) = 0.325
  //   C[carrier, light_sauce] = (0.9 - 0.3) / (4 + 2)       = 0.1
  const MQ = tagSeries("mq", 4, { main: "pork", pattern: "clean_savoury", carrier: "light_sauce" });
  const MZ = tagSeries("mz", 2, { main: "pork", pattern: "sweet_salty", carrier: "plain" });
  const catalog = catalogOf([...MQ, ...MZ]);
  const events = [...MQ.slice(0, 3).map((d) => ans(d, "would_order")), ans(MQ[3], "wouldnt_order"), ...MZ.map((d) => ans(d, "crave"))];
  const p = replay(base(), events, catalog);
  const R: TagRule = { tag_id: "pork_light_sauce", name: "Synthetic pork light sauce", group: "A", match: { main: "pork", carrier: "light_sauce" } };
  const H_CARRIER: TagRule = { tag_id: "h_carrier", name: "Synthetic light sauce", group: "A", match: { carrier: "light_sauce" } };
  const H_MAIN: TagRule = { tag_id: "h_main", name: "Synthetic pork", group: "A", match: { main: "pork" } };
  const shown = (q: TasteProfile) => ids(tagsFor(q, catalog, { ...allEligible, rules: [R] }));

  it("shows at C = (0.325 + 0.1) / 2 = 0.2125", () => {
    expect(shown(p)).toEqual([R.tag_id]);
  });

  it("still shows after hiding {carrier: light_sauce}: C = (0.325 + (0.1 - 0.3)) / 2 = 0.0625 > 0 (a mean, not a min)", () => {
    expect(shown(hideTag(p, H_CARRIER))).toEqual([R.tag_id]);
  });

  it("hidden after also hiding {main: pork}: C = ((0.325 - 0.3) + (0.1 - 0.3)) / 2 = -0.0875", () => {
    expect(shown(hideTag(hideTag(p, H_CARRIER), H_MAIN))).toEqual([]);
  });

  it("a pattern x carrier tag reads the combined slot once for C (naming rule 8: 2 conditions for rank, one slot for C)", () => {
    // Rule {main: pork, pattern_carrier: rich_savoury|porridge}; its dishes are 3 Would orders.
    //   C[main, pork]            = 0.9 / (3 + 2) = 0.18
    //   C[pattern_carrier, r|p]  = 0.18, then hiding {pattern_carrier: r|p} gives 0.18 - 0.3 = -0.12
    //   one slot:  (0.18 - 0.12) / 2      =  0.03 > 0, shows
    //   (counted twice it would be (0.18 - 0.12 - 0.12) / 3 = -0.02 and hide the tag)
    const PC = tagSeries("pc1", 3, { main: "pork", pattern: "rich_savoury", carrier: "porridge" });
    const cat = catalogOf(PC);
    const q = replay(base(), PC.map((d) => ans(d, "would_order")), cat);
    const R_PC: TagRule = { tag_id: "pork_rich_porridge", name: "Synthetic pork porridge", group: "A", match: { main: "pork", pattern_carrier: "rich_savoury|porridge" } };
    const H_PC: TagRule = { tag_id: "h_pc", name: "Synthetic porridge", group: "A", match: { pattern_carrier: "rich_savoury|porridge" } };
    expect(ids(tagsFor(hideTag(q, H_PC), cat, { ...allEligible, rules: [R_PC] }))).toEqual([R_PC.tag_id]);
  });
});

describe("evidence is counted per concept, not per version (AC-12-19 with AC-12-25)", () => {
  // An answer on any version of a concept counts as answering the dish (AC-12-25); "TAG_MIN_EVIDENCE dishes" are
  // concepts. Every version in these scenarios has the same slots and the same answer (no disagreement between
  // versions; that case is an open question in tests.md).
  const n = K.TAG_MIN_EVIDENCE;
  const va = tagDish("gv", { ...GAME, variant: "a" });
  const vb = tagDish("gv", { ...GAME, variant: "b" });

  it("Crave on two versions of one dish plus TAG_MIN_EVIDENCE - 2 other dishes: TAG_MIN_EVIDENCE - 1 dishes, no tag", () => {
    const others = GAME_DISHES.slice(0, n - 2);
    const events = [ans(va, "crave"), ans(vb, "crave"), ...others.map((d) => ans(d, "crave"))];
    expect(tagsAfter(events, [...GAME_DISHES, va, vb], [R_GAME])).toEqual([]);
  });

  it("TAG_MIN_EVIDENCE dishes, one of them answered on two versions: n_evidence = TAG_MIN_EVIDENCE, not + 1", () => {
    const others = GAME_DISHES.slice(0, n - 1);
    const events = [ans(va, "crave"), ...others.map((d) => ans(d, "crave")), ans(vb, "crave")];
    const tags = tagsAfter(events, [...GAME_DISHES, va, vb], [R_GAME]);
    expect(ids(tags)).toEqual([R_GAME.tag_id]);
    expect(tags[0].n_evidence).toBe(n);
  });

  it("evidence weight per concept: T2 3 Crave + 1 Would order (10) ranks before T1 3 Crave dishes + a second version (9, not 12)", () => {
    // T1 is answered last, so it has the newest Crave: only the weight can put T2 first.
    const t1 = ORDER_DISHES[0];
    const t1b = tagDish("o1-0", { ...DISJOINT_TAG_SLOTS[0], variant: "b" });
    const t2 = ORDER_DISHES[1];
    const events = [
      ...t2.slice(0, 3).map((d) => ans(d, "crave")),
      ans(t2[3], "would_order"),
      ...t1.slice(0, 3).map((d) => ans(d, "crave")),
      ans(t1b, "crave"),
    ];
    expect(3 * K.TAG_EVIDENCE_CRAVE + K.TAG_EVIDENCE_LIKE).toBeGreaterThan(3 * K.TAG_EVIDENCE_CRAVE);
    expect(4 * K.TAG_EVIDENCE_CRAVE).toBeGreaterThan(3 * K.TAG_EVIDENCE_CRAVE + K.TAG_EVIDENCE_LIKE);
    const tags = tagsAfter(events, [...ORDER_DISHES.flat(), t1b], ORDER_RULES.slice(0, 2));
    expect(ids(tags)).toEqual(["T2", "T1"]);
    expect(tags.map((t) => t.n_evidence)).toEqual([4, 3]);
  });
});

describe("rank: evidence, then the newest Crave, then the most specific, then tag_id; at most TAG_MAX_SHOWN (AC-12-19)", () => {
  const dishes = ORDER_DISHES.flat();
  const crave3 = (k: number) => ORDER_DISHES[k].slice(0, 3).map((d) => ans(d, "crave"));
  const would3 = (k: number) => ORDER_DISHES[k].slice(0, 3).map((d) => ans(d, "would_order"));

  it("six tags with equal evidence (3 Crave = 9 each): the newest Crave first, cut at TAG_MAX_SHOWN", () => {
    const events = [0, 1, 2, 3, 4, 5].flatMap(crave3);
    const tags = tagsAfter(events, dishes, ORDER_RULES);
    expect(tags).toHaveLength(K.TAG_MAX_SHOWN);
    expect(ids(tags)).toEqual(["T6", "T5", "T4", "T3", "T2", "T1"].slice(0, K.TAG_MAX_SHOWN));
  });

  it("equal evidence: the order follows the newest Crave, not the rule order or the first answer", () => {
    const t1 = ORDER_DISHES[0];
    const events = [ans(t1[0], "crave"), ans(t1[1], "crave"), ...[1, 2, 3, 4, 5].flatMap(crave3), ans(t1[2], "crave")];
    expect(ids(tagsAfter(events, dishes, [...ORDER_RULES].reverse()))).toEqual(
      ["T1", "T6", "T5", "T4", "T3", "T2"].slice(0, K.TAG_MAX_SHOWN),
    );
  });

  it("answering Crave again on a dish makes it the newest Crave: T1 re-Craved after T2 ranks first", () => {
    // T1 and T2 have 3 Craves each (9 = 9). T2's Craves come after T1's, then the user Craves T1's first dish again
    // (for example on Today): T1 now holds the newest star.
    const events = [...crave3(0), ...crave3(1), ans(ORDER_DISHES[0][0], "crave")];
    expect(ids(tagsAfter(events, dishes, ORDER_RULES.slice(0, 2)))).toEqual(["T1", "T2"]);
  });

  it("evidence ranks before the newest Crave: T1 3 Crave + 1 Would order (10) before T2 3 Crave (9, newer star)", () => {
    const events = [...crave3(0), ans(ORDER_DISHES[0][3], "would_order"), ...crave3(1)];
    expect(ids(tagsAfter(events, dishes, ORDER_RULES.slice(0, 2)))).toEqual(["T1", "T2"]);
  });

  it("T1 4 Crave (12) > T2 3 Crave + 2 Would order (11) > T3 3 Crave (9), though T3 has the newest Crave", () => {
    const events = [
      ...ORDER_DISHES[0].slice(0, 4).map((d) => ans(d, "crave")),
      ...crave3(1),
      ...ORDER_DISHES[1].slice(3, 5).map((d) => ans(d, "would_order")),
      ...crave3(2),
    ];
    expect(ids(tagsAfter(events, dishes, ORDER_RULES.slice(0, 3)))).toEqual(["T1", "T2", "T3"]);
  });

  it("a Crave weighs more than a Would order: 3 Crave (9) before a later 3 Would order (3)", () => {
    const events = [...crave3(1), ...would3(0)];
    expect(ids(tagsAfter(events, dishes, ORDER_RULES.slice(0, 2)))).toEqual(["T2", "T1"]);
  });

  it("equal evidence and no Crave at all: the more specific tag first", () => {
    const s0 = DISJOINT_TAG_SLOTS[0];
    const s1 = DISJOINT_TAG_SLOTS[1];
    const TWO: TagRule = { tag_id: "b_two", name: "Synthetic two", group: "A", match: { main: s0.main, pattern_carrier: `${s0.pattern}|${s0.carrier}` } };
    const ONE: TagRule = { tag_id: "a_one", name: "Synthetic one", group: "A", match: { pattern_carrier: `${s1.pattern}|${s1.carrier}` } };
    expect(ids(tagsAfter([...would3(0), ...would3(1)], dishes, [ONE, TWO]))).toEqual(["b_two", "a_one"]);
    expect(ids(tagsAfter([...would3(1), ...would3(0)], dishes, [TWO, ONE]))).toEqual(["b_two", "a_one"]);
  });

  it("equal evidence, no Crave, equally specific: tag_id order (coordinator default)", () => {
    const Y = { ...ruleOf("a_y", DISJOINT_TAG_SLOTS[1]) };
    const X = { ...ruleOf("b_x", DISJOINT_TAG_SLOTS[0]) };
    expect(ids(tagsAfter([...would3(0), ...would3(1)], dishes, [X, Y]))).toEqual(["a_y", "b_x"]);
    expect(ids(tagsAfter([...would3(1), ...would3(0)], dishes, [Y, X]))).toEqual(["a_y", "b_x"]);
  });

  const SP = DISJOINT_TAG_SLOTS[1]; // poultry, sour_savoury, broth
  const BROAD: TagRule = { tag_id: "broad", name: "Synthetic broad", group: "A", match: { pattern_carrier: `${SP.pattern}|${SP.carrier}` } };
  const NARROW: TagRule = {
    tag_id: "narrow",
    name: "Synthetic narrow",
    group: "A",
    match: { main: SP.main, pattern_carrier: `${SP.pattern}|${SP.carrier}` },
  };

  it("same evidence and same newest Crave: the more specific tag first, whatever the rule order", () => {
    const events = crave3(1);
    expect(ids(tagsAfter(events, dishes, [BROAD, NARROW]))).toEqual(["narrow", "broad"]);
    expect(ids(tagsAfter(events, dishes, [NARROW, BROAD]))).toEqual(["narrow", "broad"]);
  });

  it("most specific: a pattern x carrier slot counts as 2 conditions, so it ranks before a 1-condition tag (naming rule 8)", () => {
    // Same 3 Craves for both rules (same evidence 9, same newest Crave). PC_ONLY has one combined slot = 2
    // conditions; ONE_SLOT has 1. The tag_ids are chosen so the tag_id tie-break alone would give the opposite order.
    const PC_ONLY: TagRule = { tag_id: "b_pc", name: "Synthetic pc", group: "A", match: { pattern_carrier: `${SP.pattern}|${SP.carrier}` } };
    const ONE_SLOT: TagRule = { tag_id: "a_main", name: "Synthetic main", group: "A", match: { main: SP.main } };
    const events = crave3(1);
    expect(ids(tagsAfter(events, dishes, [ONE_SLOT, PC_ONLY]))).toEqual(["b_pc", "a_main"]);
    expect(ids(tagsAfter(events, dishes, [PC_ONLY, ONE_SLOT]))).toEqual(["b_pc", "a_main"]);
  });

  it("equal evidence: the newest Crave decides before specificity", () => {
    const s2 = DISJOINT_TAG_SLOTS[2];
    const s3 = DISJOINT_TAG_SLOTS[3];
    const LESS: TagRule = { tag_id: "less", name: "Synthetic less", group: "A", match: { pattern_carrier: `${s2.pattern}|${s2.carrier}` } };
    const MORE = { ...ruleOf("more", s3) };
    expect(ids(tagsAfter([...crave3(3), ...crave3(2)], dishes, [MORE, LESS]))).toEqual(["less", "more"]);
  });
});

describe("a parent tag (groups C, D, E) is hidden when a shown child covers all its evidence (AC-12-19)", () => {
  const PARENT: TagRule = { tag_id: "parent_mala", name: "Synthetic mala", group: "D", match: { pattern: "mala" } };
  const CHILD: TagRule = { tag_id: "child_mala_broth", name: "Synthetic mala broth", group: "A", match: { pattern_carrier: "mala|broth" } };
  const broth = tagSeries("mb", 3, { main: "varies", pattern: "mala", carrier: "broth" });
  const dry = tagDish("md", { main: "varies", pattern: "mala", carrier: "dry_stirfry" });
  const dishes = [...broth, dry];

  it("all mala evidence is mala broth: only the child shows", () => {
    expect(ids(tagsAfter(broth.map((d) => ans(d, "crave")), dishes, [PARENT, CHILD]))).toEqual([CHILD.tag_id]);
  });

  it("one more mala dish on another carrier: the parent shows too (evidence 12 before 9)", () => {
    const events = [...broth, dry].map((d) => ans(d, "crave"));
    expect(ids(tagsAfter(events, dishes, [PARENT, CHILD]))).toEqual([PARENT.tag_id, CHILD.tag_id]);
  });

  it("a group A tag is never hidden this way, even with the same evidence as a more specific one", () => {
    const BROAD_A: TagRule = { ...PARENT, tag_id: "broad_a", group: "A" };
    // Both have one defining slot, so the order between them is not asserted here; both must show.
    const shown = ids(tagsAfter(broth.map((d) => ans(d, "crave")), dishes, [BROAD_A, CHILD]));
    expect(shown.sort()).toEqual(["broad_a", CHILD.tag_id]);
  });
});

describe("examples: TAG_EXAMPLES_MIN to TAG_EXAMPLES_MAX, Crave first (AC-12-19, AC-05-28)", () => {
  const E = EX_DISHES;

  it("Craves newest first, then Would orders newest first; a Wouldn't order dish is never an example", () => {
    const events = [ans(E[0], "would_order"), ans(E[1], "crave"), ans(E[2], "would_order"), ans(E[3], "crave"), ans(E[4], "wouldnt_order")];
    const [tag] = tagsAfter(events, E, [R_EX]);
    expect(tag.n_evidence).toBe(4);
    expect(tag.examples).toEqual(vids([E[3], E[1], E[2]]));
  });

  it("one Crave and three Would orders: the Crave, then the two newest Would orders", () => {
    const events = [ans(E[1], "would_order"), ans(E[2], "would_order"), ans(E[3], "would_order"), ans(E[0], "crave")];
    const [tag] = tagsAfter(events, E, [R_EX]);
    expect(tag.examples).toEqual(vids([E[0], E[3], E[2]]));
  });

  it("one example per concept: two versions of one dish give one example (the newest)", () => {
    const va = tagDish("exv", { ...EX, variant: "a" });
    const vb = tagDish("exv", { ...EX, variant: "b" });
    const events = [ans(va, "crave"), ans(E[0], "crave"), ans(E[1], "would_order"), ans(vb, "crave")];
    const [tag] = tagsAfter(events, [...E, va, vb], [R_EX]);
    expect(tag.examples).toEqual(vids([vb, E[0], E[1]]));
  });

  it("every example is a dish of the tag's evidence", () => {
    const other = tagDish("ex-other", { ...EX, main: "pork" });
    const events = [...E.slice(0, 3).map((d) => ans(d, "would_order")), ans(other, "crave")];
    const [tag] = tagsAfter(events, [...E, other], [R_EX]);
    expect(tag.examples).toEqual(vids([E[2], E[1], E[0]]));
  });

  it("a dish is the example on at most TAG_EXAMPLE_MAX_TAGS shown tags; each tag keeps 2-3 examples", () => {
    // Three Craves d0-d2 match all three tags; each tag also has two Would order dishes of its own.
    const shared = tagSeries("sh", 3, { main: "beef", pattern: "mala", carrier: "broth", crisp: "crisp_skin" });
    const a = tagSeries("sa", 2, { main: "beef", pattern: "mala", carrier: "porridge" });
    const b = tagSeries("sb", 2, { main: "beef", pattern: "clean_savoury", carrier: "broth" });
    const c = tagSeries("sc", 2, { main: "beef", pattern: "sour_savoury", carrier: "fried_dry", crisp: "crisp_skin" });
    const rules: TagRule[] = [
      { tag_id: "by_pattern", name: "Synthetic mala", group: "A", match: { pattern: "mala" } },
      { tag_id: "by_carrier", name: "Synthetic broth", group: "A", match: { carrier: "broth" } },
      { tag_id: "by_crisp", name: "Synthetic crisp skin", group: "B", match: { texture: "crisp_skin" } },
    ];
    const events = [...[...a, ...b, ...c].map((d) => ans(d, "would_order")), ...shared.map((d) => ans(d, "crave"))];
    const tags = tagsAfter(events, [...shared, ...a, ...b, ...c], rules);
    expect(ids(tags).sort()).toEqual(["by_carrier", "by_crisp", "by_pattern"]);
    const uses = new Map<string, number>();
    for (const t of tags) {
      expect(t.examples.length, t.tag_id).toBeGreaterThanOrEqual(K.TAG_EXAMPLES_MIN);
      expect(t.examples.length, t.tag_id).toBeLessThanOrEqual(K.TAG_EXAMPLES_MAX);
      for (const id of t.examples) uses.set(id, (uses.get(id) ?? 0) + 1);
      // Crave first within each tag's examples.
      const isCrave = t.examples.map((id) => vids(shared).includes(id));
      expect(isCrave, t.tag_id).toEqual([...isCrave].sort((x, y) => Number(y) - Number(x)));
    }
    for (const [id, n] of uses) expect(n, id).toBeLessThanOrEqual(K.TAG_EXAMPLE_MAX_TAGS);
  });
});

describe("dietary floor on the examples (AC-12-19; CLAUDE.md: every surface that shows dishes)", () => {
  // The shared eligibility function (07) is passed in as isEligible, as in filterCandidate; it refuses a dish that
  // breaks a rule and a dish with unknown composition for a rule (AC-07-03).
  const E = EX_DISHES;
  const catalog = catalogOf(E);
  const BREAKS_RULE = E[1].version_id; // stands for status not_compatible for one of the user's rules
  const UNKNOWN = E[2].version_id; // stands for status unknown for one of the user's rules
  const isEligible = (d: { version_id: string }) => d.version_id !== BREAKS_RULE && d.version_id !== UNKNOWN;

  it("a refused dish still counts as evidence but is never an example", () => {
    const p = replay(base(), [ans(E[0], "would_order"), ans(E[1], "crave"), ans(E[2], "would_order"), ans(E[3], "crave")], catalog);
    const [tag] = tagsFor(p, catalog, { isEligible, rules: [R_EX] });
    expect(tag.n_evidence).toBe(4);
    expect(tag.examples).toEqual(vids([E[3], E[0]]));
  });

  it("refused dishes keep a tag at the evidence floor: 3 Craves with one refused still show, 2 examples", () => {
    const p = replay(base(), [ans(E[3], "crave"), ans(E[1], "crave"), ans(E[4], "crave")], catalog);
    const [tag] = tagsFor(p, catalog, { isEligible, rules: [R_EX] });
    expect(tag.n_evidence).toBe(3);
    expect(tag.examples).toEqual(vids([E[4], E[3]]));
  });

  it("a tag with no showable example is hidden", () => {
    const p = replay(base(), E.slice(0, 3).map((d) => ans(d, "crave")), catalog);
    expect(tagsFor(p, catalog, { isEligible: () => false, rules: [R_EX] })).toEqual([]);
  });

  it("no shown tag ever lists a refused dish", () => {
    const p = replay(base(), E.slice(0, 4).map((d) => ans(d, "crave")), catalog);
    for (const t of tagsFor(p, catalog, { isEligible, rules: [R_EX] })) {
      expect(t.examples).not.toContain(BREAKS_RULE);
      expect(t.examples).not.toContain(UNKNOWN);
    }
  });

  // ---- tag names (safety review #245, finding 1 and 2) ----
  // The real shared eligibility function `eligible()` (07) decides, with a shellfish_free rule. Each fixture dish gets
  // a catalog Dish (makeDish) with its dietary statuses: shellfish dishes are not_compatible for shellfish_free, one
  // is unknown (unknown composition); every other dish is compatible. Refused dishes still count as evidence and
  // share (owner answer 11); only names and examples are filtered.
  const SHELLFISH_RULE = makeRules(["shellfish_free"]);
  const NO_RULE = makeRules([]);
  /** Names that put forward shellfish (main label of `shellfish` = "Shellfish", naming rule 6 as of 2026-12-24). */
  const SHELLFISH_WORDS = /shrimp|crab|shellfish/i;

  function dietaryCatalog(refused: readonly SyntheticDish[], unknown: readonly SyntheticDish[], ok: readonly SyntheticDish[]) {
    const byId = new Map<string, Dish>();
    for (const d of refused) byId.set(d.version_id, makeDish({ dishId: d.version_id, conceptId: d.concept_id, dietary: { shellfish_free: "not_compatible", fish_free: "not_compatible" } }));
    for (const d of unknown) byId.set(d.version_id, makeDish({ dishId: d.version_id, conceptId: d.concept_id, dietary: { shellfish_free: "unknown", fish_free: "unknown" } }));
    for (const d of ok) byId.set(d.version_id, makeDish({ dishId: d.version_id, conceptId: d.concept_id }));
    return (rules: typeof SHELLFISH_RULE) => (d: { version_id: string }) => {
      const dish = byId.get(d.version_id);
      if (!dish) throw new Error(`test: no dietary row for ${d.version_id}`);
      return eligible(dish, rules).ok;
    };
  }

  it("regression: 3 refused shellfish + 2 eligible mala broths never give the name Shellfish mala broth", () => {
    // Before the shellfish rule the user Craved 3 shellfish mala broths (2 not_compatible, 1 unknown), plus a tofu and
    // a vegetable mala broth. Evidence 5 (refused dishes count), but only 2 dishes are showable, and their mains
    // differ, so no main reaches TAG_MAIN_PREFIX_MIN among them: the name may not carry any main prefix.
    const shellfish = tagSeries("sf", 3, { main: "shellfish", pattern: "mala", carrier: "broth" });
    const okDishes = [
      tagDish("ok-0", { main: "tofu_soy", pattern: "mala", carrier: "broth" }),
      tagDish("ok-1", { main: "vegetable", pattern: "mala", carrier: "broth" }),
    ];
    const dishes = [...shellfish, ...okDishes];
    const cat = catalogOf(dishes);
    const isEligibleFor = dietaryCatalog(shellfish.slice(0, 2), shellfish.slice(2), okDishes);
    const p = replay(base(), dishes.map((d) => ans(d, "crave")), cat);

    const tags = tagsFor(p, cat, { isEligible: isEligibleFor(SHELLFISH_RULE) });
    for (const t of tags) {
      expect(t.name, t.tag_id).not.toMatch(SHELLFISH_WORDS);
      for (const id of t.examples) expect(vids(okDishes), `${t.tag_id} example`).toContain(id);
    }
    const mala = tags.find((t) => /mala broth/i.test(t.name));
    if (mala) {
      expect(mala.name).toBe("Mala broth");
      expect(mala.n_evidence).toBe(5); // refused dishes still count as evidence
    }

    // Control: without the rule the same answers do give the shellfish prefix, so the test above is not vacuous.
    const control = tagsFor(p, cat, { isEligible: isEligibleFor(NO_RULE) });
    expect(control.map((t) => t.name)).toContain("Shellfish mala broth");
  });

  it("default TAG_RULES with refused dishes mixed in: every shown name and example comes from eligible dishes only", () => {
    // Refused (shellfish_free not_compatible or unknown): 3 shellfish mala broths with coconut 0.6 (Mala broth,
    // Coconut broth, Mala), 1 shellfish sour_spicy fried_dry with crisp fried coating (a second pattern, so a
    // standalone Shellfish main tag is possible). Eligible: 2 tofu and vegetable mala broths, 3 pork dishes with
    // crisp fried coating on fried_dry over 3 patterns (Crispy fried, Pork prefix, a standalone Pork tag), and a
    // poultry mala dry_stirfry (Mala spans two carriers).
    const refused = [
      ...tagSeries("rs", 3, { main: "shellfish", pattern: "mala", carrier: "broth", sources: { coconut: 0.6 } }),
      tagDish("rs-x", { main: "shellfish", pattern: "sour_spicy", carrier: "fried_dry", crisp: "fried_coating" }),
    ];
    const unknown = [tagDish("ru-0", { main: "shellfish", pattern: "mala", carrier: "broth", sources: { coconut: 0.6 } })];
    const okDishes = [
      tagDish("ok-a", { main: "tofu_soy", pattern: "mala", carrier: "broth" }),
      tagDish("ok-b", { main: "vegetable", pattern: "mala", carrier: "broth" }),
      tagDish("ok-c", { main: "pork", pattern: "sour_savoury", carrier: "fried_dry", crisp: "fried_coating" }),
      tagDish("ok-d", { main: "pork", pattern: "funky_savoury", carrier: "fried_dry", crisp: "fried_coating" }),
      tagDish("ok-e", { main: "pork", pattern: "rich_savoury", carrier: "fried_dry", crisp: "fried_coating" }),
      tagDish("ok-f", { main: "poultry", pattern: "mala", carrier: "dry_stirfry" }),
    ];
    const dishes = [...refused, ...unknown, ...okDishes];
    const cat = catalogOf(dishes);
    const isEligibleFor = dietaryCatalog(refused, unknown, okDishes);
    const p = replay(base(), dishes.map((d) => ans(d, "crave")), cat);
    const refusedIds = new Set(vids([...refused, ...unknown]));

    const tags = tagsFor(p, cat, { isEligible: isEligibleFor(SHELLFISH_RULE) });
    expect(tags.length).toBeGreaterThan(0);
    const uses = new Map<string, number>();
    for (const t of tags) {
      for (const id of t.examples) {
        expect(refusedIds.has(id), `${t.tag_id} example ${id}`).toBe(false);
        uses.set(id, (uses.get(id) ?? 0) + 1);
      }
      expect(t.examples.length, t.tag_id).toBeGreaterThanOrEqual(K.TAG_EXAMPLES_MIN);
      // Shellfish and coconut appear only on refused dishes: no name may put them forward.
      expect(t.name, t.tag_id).not.toMatch(SHELLFISH_WORDS);
      expect(t.name, t.tag_id).not.toMatch(/coconut/i);
    }
    for (const [id, n] of uses) expect(n, id).toBeLessThanOrEqual(K.TAG_EXAMPLE_MAX_TAGS);

    // Control: without the rule, the refused dishes do surface (shellfish names, coconut names, shellfish examples).
    const control = tagsFor(p, cat, { isEligible: isEligibleFor(NO_RULE) });
    const names = control.map((t) => t.name);
    expect(names.some((n) => SHELLFISH_WORDS.test(n))).toBe(true);
    expect(control.some((t) => t.examples.some((id) => refusedIds.has(id)))).toBe(true);
  });
});

describe("replay consistency with the #242 profile (AC-12-08, PRD rule 4)", () => {
  const t1 = ORDER_DISHES[0];
  const dishes = ORDER_DISHES.flat();
  const catalog = catalogOf(dishes);
  const events = t1.slice(0, 3).map((d) => ans(d, "crave"));

  it("undoing one of the 3 Craves removes the tag, same as never giving it", () => {
    const undone = undo(base(), events, 2, catalog);
    const never = replay(base(), events.slice(0, 2), catalog);
    expect(tagsFor(undone, catalog, { ...allEligible, rules: ORDER_RULES })).toEqual([]);
    expect(tagsFor(undone, catalog, { ...allEligible, rules: ORDER_RULES })).toEqual(
      tagsFor(never, catalog, { ...allEligible, rules: ORDER_RULES }),
    );
  });

  it("moving a Crave to Wouldn't order (share 2/3) removes the tag, same as answering Wouldn't order first", () => {
    const moved = replay(base(), [...events, { kind: "list_move", version_id: t1[2].version_id, to: "wouldnt_order" }], catalog);
    const direct = replay(base(), [...events.slice(0, 2), ans(t1[2], "wouldnt_order")], catalog);
    expect(tagsFor(moved, catalog, { ...allEligible, rules: ORDER_RULES })).toEqual([]);
    expect(tagsFor(moved, catalog, { ...allEligible, rules: ORDER_RULES })).toEqual(
      tagsFor(direct, catalog, { ...allEligible, rules: ORDER_RULES }),
    );
  });

  it("is pure: same input, same tags; never changes the profile or the catalog", () => {
    const p = deepFreeze(replay(base(), events, catalog));
    const frozenCatalog = catalogOf(dishes.map((d) => deepFreeze(d)));
    const a = tagsFor(p, frozenCatalog, { ...allEligible, rules: ORDER_RULES });
    const b = tagsFor(p, frozenCatalog, { ...allEligible, rules: ORDER_RULES });
    expect(a).toEqual(b);
    expect(ids(a)).toEqual(["T1"]);
  });

  it("no tag for a new profile (the UI then lists the starting dishes, AC-05-28)", () => {
    expect(tagsFor(base(), catalog, { ...allEligible, rules: ORDER_RULES })).toEqual([]);
  });

  it("exposes the tag id, name, example dish ids and evidence count; no other number (05 Data, AC-05-29)", () => {
    const [tag] = tagsFor(replay(base(), events, catalog), catalog, { ...allEligible, rules: ORDER_RULES });
    expect(tag).toMatchObject({ tag_id: "T1", n_evidence: 3 });
    expect(tag.name.toLowerCase()).toContain(ORDER_RULES[0].name.toLowerCase());
    expect(tag.examples).toEqual(vids([t1[2], t1[1], t1[0]]));
    const numeric = Object.entries(tag).filter(([, v]) => typeof v === "number").map(([k]) => k);
    expect(numeric).toEqual(["n_evidence"]);
  });
});
