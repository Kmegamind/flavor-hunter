// Issue #245: taste-profile tags, the show rules (AC-12-19, AC-05-28). Spec: docs/features/12-taste-model.md.
// Synthetic fixture only (tests/taste/fixtures.ts, "Tag fixture"); no staged CSV row, no owner answer.
//
// Interface these tests ask for (apps/web/src/engine/taste/tags/):
//   tagsFor(profile, catalog, { isEligible, rules? }) -> Tag[]   (rules default to TAG_RULES)
//   TagRule = { tag_id, name, match: Partial<Record<SlotName, string>> }   (a dish matches when every listed slot equals)
//   Tag     = { tag_id, name, examples: version_id[], n_evidence }
//   hideTag(profile, rule) / unhideTag(profile, tag_id)   (AC-12-20; see hide.test.ts)
//
// Every expected value is worked out by hand in .agent-handoff/245/tests.md. Positive = a Crave (or favourite) or
// Would order answer; evidence = the positive dishes that match the rule; positive share = positives / (positives +
// Wouldn't order) among matching dishes (No impression teaches nothing, user story 2, so it is not in the share).
// Constants are read from TASTE_CONSTANTS; the precondition block checks that the hand-built scenarios sit on the
// intended side of each table value, so a change to the table fails there first, with a clear message.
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
import { createProfile, replay, undo, type Answer, type TasteEvent, type TasteProfile } from "../index";
import { hideTag, tagsFor, type Tag, type TagRule } from "./index";

const base = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const ans = (d: SyntheticDish, answer: Answer): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer });
const allEligible = { isEligible: () => true };
const ids = (tags: readonly Tag[]) => tags.map((t) => t.tag_id);

/** A rule over all three slots of `s` (the [main] + [pattern] + [carrier] shape of the naming rules). */
function ruleOf(tag_id: string, s: TagSlots): TagRule {
  return { tag_id, name: `Synthetic tag ${tag_id}`, match: { main: s.main, pattern: s.pattern, carrier: s.carrier } };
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

const SS: TagSlots = { main: "chicken", pattern: "sweet_salty", carrier: "rice_cooked_dry" };
const SS_DISHES = tagSeries("ss", 4, SS);
/** Single-slot rule: its C is C[pattern, sweet_salty] of AC-12-13. */
const R_SS_PATTERN: TagRule = { tag_id: "sweet_salty_any", name: "Synthetic sweet-salty", match: { pattern: "sweet_salty" } };
const R_SS_FULL = ruleOf("chicken_sweet_salty_rice", SS);

const ORDER_DISHES = DISJOINT_TAG_SLOTS.map((s, k) => tagSeries(`o${k + 1}`, 4, s));
const ORDER_RULES = DISJOINT_TAG_SLOTS.map((s, k) => ruleOf(`T${k + 1}`, s));

const EX: TagSlots = { main: "beef", pattern: "sweet_savoury", carrier: "porridge" };
const EX_DISHES = tagSeries("ex", 5, EX);
const R_EX = ruleOf("beef_sweet_savoury_porridge", EX);

describe("preconditions: the hand-built scenarios against the constants table", () => {
  it("TAG_MIN_EVIDENCE - 1 positives is below the evidence floor and TAG_MIN_EVIDENCE meets it", () => {
    expect(K.TAG_MIN_EVIDENCE).toBeGreaterThanOrEqual(2);
    expect(GAME_DISHES.length).toBe(K.TAG_MIN_EVIDENCE + 1);
  });
  it("3/4 and 15/20 meet TAG_POS_SHARE; 3/5 and 14/19 (0.7368...) do not", () => {
    expect(3 / 4).toBeGreaterThanOrEqual(K.TAG_POS_SHARE);
    expect(15 / 20).toBeGreaterThanOrEqual(K.TAG_POS_SHARE);
    expect(3 / 5).toBeLessThan(K.TAG_POS_SHARE);
    expect(14 / 19).toBeLessThan(K.TAG_POS_SHARE);
  });
  it("the ordering scenario has more qualifying tags than TAG_MAX_SHOWN", () => {
    expect(ORDER_RULES.length).toBeGreaterThan(K.TAG_MAX_SHOWN);
  });
  it("the share scenarios use 3 positive dishes, which meets TAG_MIN_EVIDENCE", () => {
    expect(3).toBeGreaterThanOrEqual(K.TAG_MIN_EVIDENCE);
  });
});

describe("evidence: at least TAG_MIN_EVIDENCE Crave or Would order dishes match the rule (AC-12-19)", () => {
  const n = K.TAG_MIN_EVIDENCE;

  it("no tag with TAG_MIN_EVIDENCE - 1 positive dishes (share 1, C > 0: only evidence blocks it)", () => {
    const events = GAME_DISHES.slice(0, n - 1).map((d, i) => ans(d, i % 2 === 0 ? "crave" : "would_order"));
    expect(tagsAfter(events, GAME_DISHES, [R_GAME])).toEqual([]);
  });

  it("the tag shows with exactly TAG_MIN_EVIDENCE positive dishes", () => {
    const events = GAME_DISHES.slice(0, n).map((d, i) => ans(d, i % 2 === 0 ? "crave" : "would_order"));
    const tags = tagsAfter(events, GAME_DISHES, [R_GAME]);
    expect(ids(tags)).toEqual([R_GAME.tag_id]);
    expect(tags[0].n_evidence).toBe(n);
    expect(tags[0].name).toBe(R_GAME.name);
  });

  it("a No impression answer is not evidence", () => {
    const events = [
      ...GAME_DISHES.slice(0, n - 1).map((d) => ans(d, "crave")),
      ans(GAME_DISHES[n - 1], "no_impression"),
    ];
    expect(tagsAfter(events, GAME_DISHES, [R_GAME])).toEqual([]);
  });

  it("a Wouldn't order answer is not evidence", () => {
    const events = [
      ...GAME_DISHES.slice(0, n - 1).map((d) => ans(d, "crave")),
      ans(GAME_DISHES[n - 1], "wouldnt_order"),
    ];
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

  it("No impression answers do not lower the positive share (3 Crave + 1 No impression shows)", () => {
    const events = [...GAME_DISHES.slice(0, n).map((d) => ans(d, "crave")), ans(GAME_DISHES[n], "no_impression")];
    expect(ids(tagsAfter(events, GAME_DISHES, [R_GAME]))).toEqual([R_GAME.tag_id]);
  });
});

describe("positive share >= TAG_POS_SHARE (AC-12-19)", () => {
  const S = SHARE_DISHES;

  it("3 Crave + 1 Wouldn't order: share 3/4 = 0.75, shows (C = (3 x 1.0 - 0.3) / (4 + 2) = 0.45)", () => {
    const events = [...S.slice(0, 3).map((d) => ans(d, "crave")), ans(S[3], "wouldnt_order")];
    const tags = tagsAfter(events, S, [R_SHARE]);
    expect(ids(tags)).toEqual([R_SHARE.tag_id]);
    expect(tags[0].n_evidence).toBe(3);
  });

  it("3 Crave + 2 Wouldn't order: share 3/5 = 0.6, no tag", () => {
    const events = [...S.slice(0, 3).map((d) => ans(d, "crave")), ...S.slice(3, 5).map((d) => ans(d, "wouldnt_order"))];
    expect(tagsAfter(events, S, [R_SHARE])).toEqual([]);
  });

  it("15 Would order + 5 Wouldn't order: share 15/20 = 0.75 exactly, shows (C = (4.5 - 1.5) / 22 > 0)", () => {
    const events = [...S.slice(0, 15).map((d) => ans(d, "would_order")), ...S.slice(15, 20).map((d) => ans(d, "wouldnt_order"))];
    const tags = tagsAfter(events, S, [R_SHARE]);
    expect(ids(tags)).toEqual([R_SHARE.tag_id]);
    expect(tags[0].n_evidence).toBe(15);
  });

  it("14 Would order + 5 Wouldn't order: share 14/19 = 0.7368421053 (just under 0.75), no tag", () => {
    // Evidence 14 >= 3 and C = (14 x 0.3 - 5 x 0.3) / (19 + 2) = 2.7 / 21 = 0.1285714286 > 0: only the share blocks it.
    const events = [...S.slice(0, 14).map((d) => ans(d, "would_order")), ...S.slice(15, 20).map((d) => ans(d, "wouldnt_order"))];
    expect(tagsAfter(events, S, [R_SHARE])).toEqual([]);
  });
});

describe("C value positive (AC-12-19 with AC-12-20)", () => {
  // With V_LIKE = -V_NO, >= 3 positives and share >= 0.75 always give C > 0 (tests.md), so the C clause can only bind
  // after a hidden tag has dropped a slot value's C by V_NO. Single-slot rule {pattern: sweet_salty}: its C is
  // C[pattern, sweet_salty] = (3 x 0.3 - 0.3) / (4 + 2) = 0.6 / 6 = 0.1.
  const catalog = catalogOf(SS_DISHES);
  const events = [...SS_DISHES.slice(0, 3).map((d) => ans(d, "would_order")), ans(SS_DISHES[3], "wouldnt_order")];
  const p = replay(base(), events, catalog);

  it("shows while C[pattern, sweet_salty] = 0.1 > 0", () => {
    expect(ids(tagsFor(p, catalog, { ...allEligible, rules: [R_SS_PATTERN] }))).toEqual([R_SS_PATTERN.tag_id]);
  });

  it("does not show once hiding another tag with that pattern drops it to 0.1 + V_NO = -0.2", () => {
    const hidden = hideTag(p, R_SS_FULL);
    expect(tagsFor(hidden, catalog, { ...allEligible, rules: [R_SS_PATTERN, R_SS_FULL] })).toEqual([]);
  });
});

describe("at most TAG_MAX_SHOWN, ordered by newest Crave, then most specific (AC-12-19)", () => {
  const dishes = ORDER_DISHES.flat();
  const crave3 = (k: number) => ORDER_DISHES[k].slice(0, 3).map((d) => ans(d, "crave"));

  it("six qualifying tags (each 3 Crave, share 1, C = 3 / 5 = 0.6): the newest Crave first, cut at TAG_MAX_SHOWN", () => {
    const events = [0, 1, 2, 3, 4, 5].flatMap(crave3);
    const tags = tagsAfter(events, dishes, ORDER_RULES);
    expect(tags).toHaveLength(K.TAG_MAX_SHOWN);
    expect(ids(tags)).toEqual(["T6", "T5", "T4", "T3", "T2", "T1"].slice(0, K.TAG_MAX_SHOWN));
  });

  it("the order follows the newest Crave, not the order of the rules or of the first answer", () => {
    // T1 gets two Craves first, then T2..T6 three each, then T1's third Crave: T1's newest Crave is the newest of all.
    const t1 = ORDER_DISHES[0];
    const events = [ans(t1[0], "crave"), ans(t1[1], "crave"), ...[1, 2, 3, 4, 5].flatMap(crave3), ans(t1[2], "crave")];
    expect(ids(tagsAfter(events, dishes, [...ORDER_RULES].reverse()))).toEqual(
      ["T1", "T6", "T5", "T4", "T3", "T2"].slice(0, K.TAG_MAX_SHOWN),
    );
  });

  it("a later Would order is not a newer star", () => {
    // T1: 3 Crave, then T2: 3 Crave, then a Would order on a 4th T1 dish. Newest star: T2 (C 0.6) before T1
    // (C = (3 + 0.3) / (4 + 2) = 0.55).
    const events = [...crave3(0), ...crave3(1), ans(ORDER_DISHES[0][3], "would_order")];
    expect(ids(tagsAfter(events, dishes, ORDER_RULES.slice(0, 2)))).toEqual(["T2", "T1"]);
  });

  const SP = DISJOINT_TAG_SLOTS[1]; // chicken, sour_savoury, broth
  const BROAD: TagRule = { tag_id: "broad", name: "Synthetic broad", match: { pattern: SP.pattern, carrier: SP.carrier } };
  const NARROW: TagRule = {
    tag_id: "narrow",
    name: "Synthetic narrow",
    match: { main: SP.main, pattern: SP.pattern, carrier: SP.carrier },
  };

  it("same evidence and same newest Crave: the more specific tag first, whatever the rule order", () => {
    const events = crave3(1);
    expect(ids(tagsAfter(events, dishes, [BROAD, NARROW]))).toEqual(["narrow", "broad"]);
    expect(ids(tagsAfter(events, dishes, [NARROW, BROAD]))).toEqual(["narrow", "broad"]);
  });

  it("the newest Crave decides before specificity", () => {
    // A pork dish with the same pattern and carrier, craved last, is evidence for BROAD only.
    const pork = tagDish("sp-pork", { ...SP, main: "pork" });
    const events = [...crave3(1), ans(pork, "crave")];
    expect(ids(tagsAfter(events, [...dishes, pork], [NARROW, BROAD]))).toEqual(["broad", "narrow"]);
  });
});

describe("2-3 example dishes the user answered, Crave first (AC-12-19, AC-05-28)", () => {
  const E = EX_DISHES;

  it("Craves come before Would orders; a Wouldn't order dish is never an example", () => {
    // Share 4/5 = 0.8; n_evidence 4; C = (0.3 + 1 + 0.3 + 1 - 0.3) / (5 + 2) = 2.3 / 7 = 0.3285714286.
    const events = [ans(E[0], "would_order"), ans(E[1], "crave"), ans(E[2], "would_order"), ans(E[3], "crave"), ans(E[4], "wouldnt_order")];
    const [tag] = tagsAfter(events, E, [R_EX]);
    expect(tag.tag_id).toBe(R_EX.tag_id);
    expect(tag.n_evidence).toBe(4);
    expect(tag.examples).toHaveLength(3);
    expect([...tag.examples.slice(0, 2)].sort()).toEqual([E[1].version_id, E[3].version_id].sort());
    expect([E[0].version_id, E[2].version_id]).toContain(tag.examples[2]);
    expect(tag.examples).not.toContain(E[4].version_id);
  });

  it("one Crave and three Would orders: the Crave leads, then two of the Would orders", () => {
    const events = [ans(E[1], "would_order"), ans(E[2], "would_order"), ans(E[3], "would_order"), ans(E[0], "crave")];
    const [tag] = tagsAfter(events, E, [R_EX]);
    expect(tag.examples).toHaveLength(3);
    expect(tag.examples[0]).toBe(E[0].version_id);
    for (const id of tag.examples.slice(1)) expect([E[1], E[2], E[3]].map((d) => d.version_id)).toContain(id);
    expect(new Set(tag.examples).size).toBe(3);
  });

  it("every example is a dish of the tag's evidence (matches the rule, answered Crave or Would order)", () => {
    const other = tagDish("ex-other", { ...EX, main: "pork" });
    const events = [...E.slice(0, 3).map((d) => ans(d, "would_order")), ans(other, "crave")];
    const [tag] = tagsAfter(events, [...E, other], [R_EX]);
    expect(tag.examples).not.toContain(other.version_id);
    for (const id of tag.examples) expect(E.slice(0, 3).map((d) => d.version_id)).toContain(id);
  });
});

describe("dietary floor on the tag examples (CLAUDE.md: every surface that shows dishes)", () => {
  // The examples are dish names on My Taste. The shared eligibility function (07) is passed in as isEligible, as in
  // filterCandidate; it refuses a dish that breaks a rule and a dish with unknown composition for a rule (AC-07-03).
  const E = EX_DISHES;
  const catalog = catalogOf(E);
  const events = [ans(E[0], "would_order"), ans(E[1], "crave"), ans(E[2], "would_order"), ans(E[3], "crave")];
  const p = replay(base(), events, catalog);
  const BREAKS_RULE = E[1].version_id; // stands for status not_compatible for one of the user's rules
  const UNKNOWN = E[2].version_id; // stands for status unknown for one of the user's rules
  const isEligible = (d: { version_id: string }) => d.version_id !== BREAKS_RULE && d.version_id !== UNKNOWN;

  it("an example the dietary floor refuses (rule broken or composition unknown) never appears", () => {
    const tags = tagsFor(p, catalog, { isEligible, rules: [R_EX] });
    for (const t of tags) {
      expect(t.examples).not.toContain(BREAKS_RULE);
      expect(t.examples).not.toContain(UNKNOWN);
    }
  });

  it("when the floor refuses every dish, no example dish appears at all", () => {
    const tags = tagsFor(p, catalog, { isEligible: () => false, rules: [R_EX] });
    for (const t of tags) expect(t.examples).toEqual([]);
  });

  it("a tag that shows still has at least 2 examples", () => {
    const tags = tagsFor(p, catalog, { isEligible, rules: [R_EX] });
    for (const t of tags) expect(t.examples.length).toBeGreaterThanOrEqual(2);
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

  it("exposes the tag id, name, example dish ids and evidence count; no other number (no score, C or share; AC-05 Data)", () => {
    const [tag] = tagsFor(replay(base(), events, catalog), catalog, { ...allEligible, rules: ORDER_RULES });
    expect(tag).toMatchObject({ tag_id: "T1", name: ORDER_RULES[0].name, n_evidence: 3 });
    expect([...tag.examples].sort()).toEqual(t1.slice(0, 3).map((d) => d.version_id).sort());
    const numeric = Object.entries(tag).filter(([, v]) => typeof v === "number").map(([k]) => k);
    expect(numeric).toEqual(["n_evidence"]);
  });
});
