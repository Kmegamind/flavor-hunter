// Issue #268: the aroma slot matches on any shared source (AC-12-13 as rewritten 2026-12-24; owner decision, spec-gap
// sweep item 6), and hiding an aroma tag works when a dish carries two aromas (AC-12-19, AC-12-20; #245 review note
// on #268). Spec: docs/features/12-taste-model.md. Synthetic fixture only (tests/taste/fixtures.ts `tagDish`).
//
// Interface these tests ask for (no new export):
//   - the aroma slot of a dish is aromaOf(dish.flavour_sources): a SET of up to AROMA_SOURCES_MAX aroma families with
//     strength >= AROMA_SOURCE_MIN. The stored string `slots.aroma` is not read for matching or statistics
//     (test-writer default: one source of truth, the one AC-12-13 names).
//   - overlap / similarity: two dishes match on aroma when their sets share at least one source; an empty set
//     matches nothing (not even another empty set).
//   - slotStats(...).aroma is keyed by source: C[aroma, s] = sum of the answer values of the answered dishes whose
//     aroma set contains s, divided by (count + SHRINK_K). A dish with an empty set adds to no aroma cell.
//   - scoreDish: the aroma part of `combination` is the mean of C[aroma, s] over the candidate's sources (a source
//     no answered dish has counts as 0); an empty set gives 0 (test-writer default for 12 open question 5).
//   - an aroma tag's C is C[aroma, <its source>]; hiding it drops V_NO on that source's cell.
//
// Every expected value is worked out by hand in .agent-handoff/268/tests.md. SLOT_WEIGHTS sum to 5.0. Tolerance 1e-9.
import { describe, expect, it } from "vitest";

import { catalogOf, dims, tagDish, tagSeries, type SyntheticDish, type TagSlots } from "../../../tests/taste/fixtures";
import { TASTE_CONSTANTS as K, TASTE_ENGINE_VERSION } from "../config/taste-constants";
import {
  closeness,
  createProfile,
  overlap,
  replay,
  scoreDish,
  similarity,
  slotStats,
  type Answer,
  type TasteEvent,
  type TasteProfile,
} from "./index";
import { TAG_RULES, hideTag, tagsFor, type TagRule } from "./tags/index";

const TOL = 1e-9;
function near(actual: number, expected: number, label = "") {
  expect(Math.abs(actual - expected), `${label}: got ${actual}, expected ${expected}`).toBeLessThan(TOL);
}

const base = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const ans = (d: SyntheticDish, answer: Answer): TasteEvent => ({ kind: "answer", version_id: d.version_id, answer });
const allEligible = { isEligible: () => true };

/** Every dish here shares these 7 non-aroma slots, so overlap = (4.4 + 0.6 x aroma match) / 5. */
const SAME: TagSlots = { main: "game", pattern: "sour_savoury", carrier: "broth" };
const at = (concept: string, sources: Record<string, number>) => tagDish(concept, { ...SAME, sources });

const NO_AROMA = 4.4 / 5; // 0.88
const AROMA = 5.0 / 5; // 1.0

describe("preconditions (12 constants table)", () => {
  it("AROMA_SOURCES_MAX 2, AROMA_SOURCE_MIN 0.3, aroma weight 0.6, SLOT_WEIGHTS sum 5.0", () => {
    expect([K.AROMA_SOURCES_MAX, K.AROMA_SOURCE_MIN, K.SLOT_WEIGHTS.aroma]).toEqual([2, 0.3, 0.6]);
    near(Object.values(K.SLOT_WEIGHTS).reduce((s, w) => s + w, 0), 5, "slot weight sum");
  });
});

describe("two dishes match on aroma when they share at least one source (AC-12-13)", () => {
  const P = at("am-p", { coconut: 0.8, citrusy: 0.6 }); // aroma {coconut, citrusy}

  it("share one of two sources: they match (overlap 5 / 5)", () => {
    const Q = at("am-q", { citrusy: 0.7, herbal: 0.5 }); // {citrusy, herbal}
    near(overlap(P, Q), AROMA, "overlap");
    near(similarity(P, Q), 1, "sim = 0.5 x 1 + 0.5 x 1");
  });

  it("the same two sources in another order: a set, not a list, so they match", () => {
    const R = at("am-r", { citrusy: 0.8, coconut: 0.5 }); // {citrusy, coconut}, highest first is citrusy
    near(overlap(P, R), AROMA, "overlap");
  });

  it("disjoint sets do not match (overlap 4.4 / 5)", () => {
    const S = at("am-s", { herbal: 0.9, nutty: 0.4 });
    near(overlap(P, S), NO_AROMA, "overlap");
    near(similarity(P, S), 0.94, "sim = 0.5 x 1 + 0.5 x 0.88");
  });

  it("is symmetric", () => {
    const Q = at("am-q2", { citrusy: 0.7, herbal: 0.5 });
    near(overlap(Q, P), overlap(P, Q), "overlap");
    near(similarity(Q, P), similarity(P, Q), "sim");
  });

  it("a dish with no aroma source at or above AROMA_SOURCE_MIN has an empty aroma and matches nothing", () => {
    const E1 = at("am-e1", { numbing: 0.9, marine: 0.9, citrusy: 0.2 }); // only non-aroma families and a weak citrusy
    const E2 = at("am-e2", {}); // no source at all
    const E3 = at("am-e3", { numbing: 0.9, citrusy: 0.25 }); // same non-aroma source as E1
    near(overlap(E1, P), NO_AROMA, "empty vs {coconut, citrusy}");
    near(overlap(E1, E2), NO_AROMA, "empty vs empty");
    near(overlap(E1, E3), NO_AROMA, "empty vs empty, both carry numbing");
    near(overlap(E2, E2), NO_AROMA, "an empty dish against itself");
  });

  it("a shared non-aroma source (numbing, marine, fermented_bean, pickled, pungent_funk) is not an aroma match", () => {
    const W1 = at("am-w1", { numbing: 0.9, fermented_bean: 0.8, citrusy: 0.4 }); // {citrusy}
    const W2 = at("am-w2", { numbing: 0.9, fermented_bean: 0.8, herbal: 0.4 }); // {herbal}
    near(overlap(W1, W2), NO_AROMA, "overlap");
  });

  it("a source below AROMA_SOURCE_MIN does not count; one exactly at it does", () => {
    const below = at("am-below", { herbal: 0.5, citrusy: 0.29 }); // {herbal}
    const exact = at("am-exact", { herbal: 0.5, citrusy: K.AROMA_SOURCE_MIN }); // {herbal, citrusy}
    near(overlap(P, below), NO_AROMA, "citrusy 0.29");
    near(overlap(P, exact), AROMA, "citrusy 0.30");
  });

  it("only the top AROMA_SOURCES_MAX sources count: a shared third source is not a match", () => {
    const T = at("am-t", { herbal: 0.9, nutty: 0.8, citrusy: 0.7 }); // {herbal, nutty}; citrusy is third
    near(overlap(P, T), NO_AROMA, "overlap");
  });

  it("ties break alphabetically: {nutty, caramel, coconut} at 0.5 keeps caramel and coconut, so it matches P", () => {
    const U = at("am-u", { nutty: 0.5, caramel: 0.5, coconut: 0.5 }); // {caramel, coconut}
    const V = at("am-v", { nutty: 0.5, herbal: 0.5, caramel: 0.5 }); // {caramel, herbal}
    near(overlap(P, U), AROMA, "shares coconut");
    near(overlap(P, V), NO_AROMA, "caramel, herbal: disjoint");
  });

  it("reads the aroma from flavour_sources (aromaOf), not from the stored slot string", () => {
    const sameSources = { ...at("am-f1", { coconut: 0.8 }), slots: { ...P.slots, aroma: "herbal+nutty" } };
    const disjoint = { ...at("am-f2", { herbal: 0.8 }), slots: { ...P.slots, aroma: P.slots.aroma } };
    near(overlap(P, sameSources), AROMA, "shares coconut, whatever slots.aroma says");
    near(overlap(P, disjoint), NO_AROMA, "same slots.aroma string, disjoint sources");
  });
});

// ---- slot statistics and scoreDish (AC-12-13), hand-computed in tests.md ----
//
// Answered (every dish shares the 7 non-aroma slots of SAME):
//   D1 Crave         {coconut 0.8, citrusy 0.6}  -> {coconut, citrusy}   chili_heat 0.41 (closeness to BASE 0.95)
//   D2 Would order   {citrusy 0.9}               -> {citrusy}            sweet 0.51      (0.95)
//   D3 Wouldn't order{herbal 0.7, coconut 0.4}   -> {herbal, coconut}    umami 0.18      (0.90)
//   D4 Crave         {numbing 0.9}               -> {} (empty)           richness 0.08   (0.90)
// Candidates (BASE dims): X {citrusy 0.8, coconut 0.5}, Y {herbal 0.9, nutty 0.6}, Z {numbing 0.9} (empty).
const D1 = { ...at("as-d1", { coconut: 0.8, citrusy: 0.6 }), dims: dims({ chili_heat: 0.41 }) };
const D2 = { ...at("as-d2", { citrusy: 0.9 }), dims: dims({ sweet: 0.51 }) };
const D3 = { ...at("as-d3", { herbal: 0.7, coconut: 0.4 }), dims: dims({ umami: 0.18 }) };
const D4 = { ...at("as-d4", { numbing: 0.9 }), dims: dims({ richness: 0.08 }) };
const CX = at("as-x", { citrusy: 0.8, coconut: 0.5 });
const CY = at("as-y", { herbal: 0.9, nutty: 0.6 });
const CZ = at("as-z", { numbing: 0.9 });
const SCAT = catalogOf([D1, D2, D3, D4, CX, CY, CZ]);
const SP = replay(base(), [ans(D1, "crave"), ans(D2, "would_order"), ans(D3, "wouldnt_order"), ans(D4, "crave")], SCAT);

describe("slot statistics on the aroma slot are per source (AC-12-13)", () => {
  const C = slotStats(SP, SCAT);

  it("C[aroma, coconut] = (1 - 0.3) / (2 + 2) = 0.175 (D1, D3)", () => near(C.aroma.coconut ?? 0, 0.175, "coconut"));
  it("C[aroma, citrusy] = (1 + 0.3) / (2 + 2) = 0.325 (D1, D2)", () => near(C.aroma.citrusy ?? 0, 0.325, "citrusy"));
  it("C[aroma, herbal] = -0.3 / (1 + 2) = -0.1 (D3)", () => near(C.aroma.herbal ?? 0, -0.1, "herbal"));

  it("has exactly one cell per source: no joined value, no cell for D4's empty aroma", () => {
    expect(Object.keys(C.aroma).sort()).toEqual(["citrusy", "coconut", "herbal"]);
  });

  it("the other slots are unchanged by the rule: each shared value has C = 2.0 / (4 + 2) = 1/3", () => {
    near(C.pattern.sour_savoury ?? 0, 1 / 3, "pattern");
    near(C.main.game ?? 0, 1 / 3, "main");
    near(C.texture.none ?? 0, 1 / 3, "texture");
  });
});

describe("closeness, overlap and sim on the scoring fixture (AC-12-13)", () => {
  it("closeness: 0.95 to D1 and D2, 0.90 to D3 and D4 (S = 0.21 or 0.42; 1 - S / 4.2)", () => {
    for (const x of [CX, CY, CZ]) {
      near(closeness(x, D1), 0.95, `${x.version_id} D1`);
      near(closeness(x, D2), 0.95, `${x.version_id} D2`);
      near(closeness(x, D3), 0.9, `${x.version_id} D3`);
      near(closeness(x, D4), 0.9, `${x.version_id} D4`);
    }
  });

  // vs D1, D2, D3, D4
  const SIM: Record<string, [number, number, number, number]> = {
    x: [0.975, 0.975, 0.95, 0.89], // aroma match with D1 (same set), D2 (citrusy), D3 (coconut); not D4 (empty)
    y: [0.915, 0.915, 0.95, 0.89], // aroma match with D3 (herbal) only
    z: [0.915, 0.915, 0.89, 0.89], // empty: no aroma match
  };
  const CAND: Record<string, SyntheticDish> = { x: CX, y: CY, z: CZ };
  for (const [k, x] of Object.entries(CAND)) {
    [D1, D2, D3, D4].forEach((d, i) => {
      it(`sim(${k}, ${d.version_id}) = ${SIM[k][i]}`, () => near(similarity(x, d), SIM[k][i], "sim"));
    });
  }
});

describe("scoreDish with the aroma set (AC-12-13, hand-computed)", () => {
  const EXPECTED: Record<string, { nearest_loved: number; combination: number; penalty: number; score: number }> = {
    // aroma part: mean(C[citrusy] 0.325, C[coconut] 0.175) = 0.25; (22/15 + 0.6 x 0.25) / 5 = 97/300
    x: { nearest_loved: 0.975, combination: 97 / 300, penalty: 0.285, score: 1679 / 3000 }, // 0.5596666667
    // aroma part: mean(C[herbal] -0.1, C[nutty] 0 (unseen)) = -0.05; (22/15 - 0.03) / 5 = 431/1500
    y: { nearest_loved: 0.915, combination: 431 / 1500, penalty: 0.285, score: 7567 / 15000 }, // 0.5044666667
    // aroma part: empty set -> 0; (22/15) / 5 = 22/75
    z: { nearest_loved: 0.915, combination: 22 / 75, penalty: 0.267, score: 1571 / 3000 }, // 0.5236666667
  };
  const CAND: Record<string, SyntheticDish> = { x: CX, y: CY, z: CZ };

  for (const [k, x] of Object.entries(CAND)) {
    it(`${k}: nearest_loved, combination, penalty and score match the hand arithmetic`, () => {
      const r = scoreDish(x, SP, SCAT);
      near(r.nearest_loved, EXPECTED[k].nearest_loved, "nearest_loved");
      near(r.combination, EXPECTED[k].combination, "combination");
      near(r.penalty, EXPECTED[k].penalty, "penalty");
      near(r.score, EXPECTED[k].score, "score");
    });
  }

  it("ranks X > Z > Y: sharing an aroma with the Wouldn't order dish costs Y more than having no aroma", () => {
    const ranked = Object.entries(CAND)
      .map(([k, x]) => [k, scoreDish(x, SP, SCAT).score] as const)
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);
    expect(ranked).toEqual(["x", "z", "y"]);
  });
});

// ---- tags: an aroma tag's C and hiding it, with dishes that carry two aromas (AC-12-19, AC-12-20; #245 note) ----

const ruleNamed = (name: string): TagRule => {
  const r = TAG_RULES.find((x) => x.name === name);
  if (!r) throw new Error(`test: no TAG_RULES entry named ${name}`);
  return r;
};
const COCONUT = ruleNamed("Coconut");
const FREE = ["funky_savoury", "sour_savoury", "rich_savoury"];
const MAINS = ["pork", "beef", "lamb_goat"];
/** 3 Craves with coconut 0.6 (>= TAG_SOURCE_MIN) and citrusy 0.5 over 3 patterns and 3 mains, carrier plain. */
const COCO_CITRUS = FREE.map((pattern, i) =>
  tagDish(`ac-ev-${i}`, { main: MAINS[i], pattern, carrier: "plain", sources: { coconut: 0.6, citrusy: 0.5 } }),
);
const names = (q: TasteProfile, cat: ReturnType<typeof catalogOf>) => tagsFor(q, cat, allEligible).map((t) => t.name);

describe("an aroma tag's C uses the per-source value C[aroma, source] (AC-12-19; #245 note on #268)", () => {
  it("shows when C[aroma, coconut] > 0 even though the evidence's joined pair would be negative", () => {
    // + 12 Wouldn't orders {coconut 0.45, citrusy 0.4} (same pair, not tag matches: 0.45 < TAG_SOURCE_MIN)
    // + 10 Craves {coconut 0.45, mushroom 0.4} (not tag matches)
    // C[aroma, coconut] = (3 - 3.6 + 10) / (25 + 2) = 9.4 / 27 > 0: Coconut shows.
    // (Joined-pair reading: C["coconut+citrusy"] = (3 - 3.6) / (15 + 2) < 0: hidden.)
    const neg = tagSeries("ac-a-neg", 12, { main: "insect", pattern: "sour_savoury", carrier: "plain", sources: { coconut: 0.45, citrusy: 0.4 } });
    const pos = tagSeries("ac-a-pos", 10, { main: "vegetable", pattern: "sour_savoury", carrier: "plain", sources: { coconut: 0.45, mushroom: 0.4 } });
    const cat = catalogOf([...COCO_CITRUS, ...neg, ...pos]);
    const q = replay(
      base(),
      [...COCO_CITRUS.map((d) => ans(d, "crave")), ...neg.map((d) => ans(d, "wouldnt_order")), ...pos.map((d) => ans(d, "crave"))],
      cat,
    );
    near(slotStats(q, cat).aroma.coconut ?? 0, 9.4 / 27, "C[aroma, coconut]");
    expect(names(q, cat)).toContain("Coconut");
  });

  it("is hidden when C[aroma, coconut] < 0 even though the evidence's joined pair alone is positive", () => {
    // + 12 Wouldn't orders {citrusy 0.6, coconut 0.45}: set {citrusy, coconut}, not tag matches.
    // C[aroma, coconut] = (3 - 3.6) / (15 + 2) = -0.6 / 17 < 0: Coconut hidden.
    // (Joined-pair reading: C["coconut+citrusy"] = 3 / (3 + 2) = 0.6 > 0: shown.)
    const neg = tagSeries("ac-b-neg", 12, { main: "insect", pattern: "sour_savoury", carrier: "plain", sources: { citrusy: 0.6, coconut: 0.45 } });
    const cat = catalogOf([...COCO_CITRUS, ...neg]);
    const q = replay(base(), [...COCO_CITRUS.map((d) => ans(d, "crave")), ...neg.map((d) => ans(d, "wouldnt_order"))], cat);
    near(slotStats(q, cat).aroma.coconut ?? 0, -0.6 / 17, "C[aroma, coconut]");
    expect(names(q, cat)).not.toContain("Coconut");
  });

  it("uses its own source only, not the mean over every source its evidence carries", () => {
    // + 12 Wouldn't orders {coconut 0.45} and 20 Craves {citrusy 0.6}, none a Coconut tag match.
    // C[aroma, coconut] = (3 - 3.6) / (15 + 2) = -0.6 / 17 < 0: Coconut hidden.
    // C[aroma, citrusy] = (3 + 20) / (23 + 2) = 0.92. (Mean over the evidence's sources: (0.92 - 0.0353) / 2 > 0.)
    const neg = tagSeries("ac-c-neg", 12, { main: "insect", pattern: "sour_savoury", carrier: "plain", sources: { coconut: 0.45 } });
    const cit = tagSeries("ac-c-cit", 20, { main: "vegetable", pattern: "sour_savoury", carrier: "plain", sources: { citrusy: 0.6 } });
    const cat = catalogOf([...COCO_CITRUS, ...neg, ...cit]);
    const q = replay(
      base(),
      [...COCO_CITRUS.map((d) => ans(d, "crave")), ...neg.map((d) => ans(d, "wouldnt_order")), ...cit.map((d) => ans(d, "crave"))],
      cat,
    );
    const c = slotStats(q, cat);
    near(c.aroma.coconut ?? 0, -0.6 / 17, "C[aroma, coconut]");
    near(c.aroma.citrusy ?? 0, 0.92, "C[aroma, citrusy]");
    expect(names(q, cat)).not.toContain("Coconut");
  });
});

describe("hiding an aroma tag applies when the dishes carry two aromas (AC-12-20; #245 note on #268)", () => {
  const cat0 = catalogOf(COCO_CITRUS);
  const q = replay(base(), COCO_CITRUS.map((d) => ans(d, "crave")), cat0);
  /** Not answered: {coconut, herbal}; shares carrier, texture and format with the evidence, not pattern or main. */
  const Y = tagDish("ac-h-y", { main: "egg", pattern: "clean_savoury", carrier: "plain", sources: { coconut: 0.7, herbal: 0.4 } });
  /** Not answered: {citrusy}; same other slots as Y. */
  const Z = tagDish("ac-h-z", { main: "egg", pattern: "clean_savoury", carrier: "plain", sources: { citrusy: 0.7 } });
  const cat = catalogOf([...COCO_CITRUS, Y, Z]);

  it("precondition: Coconut and Citrusy both show; C[aroma, coconut] = C[aroma, citrusy] = 3 / 5 = 0.6", () => {
    expect([...names(q, cat)].sort()).toEqual(["Citrusy", "Coconut"]);
    const c = slotStats(q, cat);
    near(c.aroma.coconut ?? 0, 0.6, "coconut");
    near(c.aroma.citrusy ?? 0, 0.6, "citrusy");
  });

  it("hiding Coconut: C[aroma, coconut] 0.6 -> 0.3; C[aroma, citrusy] stays 0.6; no other aroma cell", () => {
    const c = slotStats(hideTag(q, COCONUT, cat), cat);
    near(c.aroma.coconut ?? 0, 0.6 + K.V_NO, "coconut");
    near(c.aroma.citrusy ?? 0, 0.6, "citrusy");
    expect(Object.keys(c.aroma).sort()).toEqual(["citrusy", "coconut"]);
  });

  it("Coconut no longer shows; Citrusy still does", () => {
    expect(names(hideTag(q, COCONUT, cat), cat)).toEqual(["Citrusy"]);
  });

  it("scoreDish of {coconut, herbal}: combination 0.9 / 5 = 0.18 -> 0.81 / 5 = 0.162; score down 0.2 x 0.018 = 0.0036", () => {
    const before = scoreDish(Y, q, cat);
    const after = scoreDish(Y, hideTag(q, COCONUT, cat), cat);
    near(before.combination, 0.18, "combination before");
    near(after.combination, 0.162, "combination after");
    near(after.nearest_loved, before.nearest_loved, "nearest_loved");
    near(after.penalty, before.penalty, "penalty");
    near(after.score - before.score, -0.0036, "score change");
  });

  it("a dish with citrusy only is untouched by hiding Coconut", () => {
    near(scoreDish(Z, hideTag(q, COCONUT, cat), cat).score, scoreDish(Z, q, cat).score, "score");
  });
});

describe("the engine version changes with the rule (AC-12-13; constants header: bump on any rule change)", () => {
  it("TASTE_ENGINE_VERSION is no longer the #242 / #245 value", () => {
    expect(TASTE_ENGINE_VERSION).not.toBe("taste-2026-12-24.2");
    expect(TASTE_ENGINE_VERSION.trim().length).toBeGreaterThan(0);
  });
});
