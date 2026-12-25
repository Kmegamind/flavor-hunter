// Issue #242: the score (AC-12-13), salty kept out of every score term (AC-12-14) and the layer-1 roles (AC-11-23).
// Spec: docs/features/12-taste-model.md. Synthetic fixture only (tests/taste/fixtures.ts).
//
// Every expected value below was worked out by hand, step by step, in .agent-handoff/242/tests.md (closeness,
// overlap, sim, nearest_loved, C with SHRINK_K, combination, penalty, score), not by running code. Values are
// written as exact fractions where the arithmetic gives one. Tolerance: 1e-9.
//
// Issue #268 (AC-12-13, aroma = a set of aroma families, read from flavour_sources): this fixture's flavour sources
// (soy, allium, numbing, chili, citrus, herb, ferment, fruit) are none of the 11 aroma families, so every dish has an
// empty aroma, which matches nothing. Every pair that matched on the old joined aroma string (x1-A1, x2-A2, x3-A3,
// x4-N1) loses 0.6 / 5 of overlap (504 / 8400 of sim) and every aroma cell of C is gone (0.6 x C[aroma] / 5 off
// combination). Recomputed by hand in .agent-handoff/268/tests.md; the old values are in the comments.
//
// Profile: A2 onboarding favourite (Crave), A1 Crave, A3 Would order, N1 Wouldn't order.
// Closeness runs over the 14 dims whose AC-11-23 role allows it (not salty, bitter or serving_temp; AC-12-13 as
// rewritten 2026-12-24), hardness and elasticity binned by DIM_BIN_EDGES (0.35, 0.65; an edge value goes to the bin
// above) and compared by bin centre (0.175 / 0.5 / 0.825), so closeness = 1 - S / (14 x 0.30) = 1 - S / 4.2, where S is the sum of absolute differences.
// SLOT_WEIGHTS sum to 5.0, so overlap = matched weight / 5.
import { describe, expect, it } from "vitest";

import {
  A1,
  A2,
  A3,
  BASE_DIMS,
  N1,
  X1,
  X2,
  X3,
  X4,
  X5,
  catalogOf,
  variant,
  type SyntheticDish,
} from "../../../tests/taste/fixtures";
import { FLAVOUR_DIMENSIONS } from "../types";
import {
  closeness,
  createProfile,
  overlap,
  replay,
  scoreDish,
  similarity,
  slotStats,
  type TasteEvent,
  type TasteProfile,
} from "./index";

const TOL = 1e-9;
function near(actual: number, expected: number, label = "") {
  expect(Math.abs(actual - expected), `${label}: got ${actual}, expected ${expected}`).toBeLessThan(TOL);
}

const catalog = catalogOf();
const EVENTS: TasteEvent[] = [
  { kind: "favourite", version_id: A2.version_id },
  { kind: "answer", version_id: A1.version_id, answer: "crave" },
  { kind: "answer", version_id: A3.version_id, answer: "would_order" },
  { kind: "answer", version_id: N1.version_id, answer: "wouldnt_order" },
];
const profileOn = (cat = catalog, base: TasteProfile = createProfile({ home_countries: ["CN"] })) =>
  replay(base, EVENTS, cat);
const PROFILE = profileOn();

type Four = [number, number, number, number]; // vs A1, A2, A3, N1
const OTHERS = [A1, A2, A3, N1] as const;

// Step 1: closeness = 1 - S / 4.2
const CLOSENESS: Record<string, Four> = {
  x1: [41 / 42, 37 / 42, 35 / 42, 33 / 42], // S = 0.10, 0.50, 0.70, 0.90
  x2: [36 / 42, 40 / 42, 30 / 42, 30 / 42], // S = 0.60, 0.20, 1.20, 1.20
  x3: [137 / 168, 113 / 168, 149 / 168, 105 / 168], // S = 0.775, 1.375, 0.475, 1.575
  x4: [33 / 42, 27 / 42, 27 / 42, 41 / 42], // S = 0.90, 1.50, 1.50, 0.10
  x5: [29 / 84, 29 / 84, 29 / 84, 13 / 84], // S = 2.75, 2.75, 2.75, 3.55
};
// Step 2: overlap = matched SLOT_WEIGHTS / 5.0
const OVERLAP: Record<string, Four> = {
  x1: [3.8 / 5, 0, 0, 0.3 / 5], // #242: 4.4 / 5 (aroma matched A1)
  x2: [0.3 / 5, 2.5 / 5, 0.3 / 5, 1.2 / 5], // #242: 3.1 / 5 vs A2
  x3: [0.3 / 5, 0.9 / 5, 2.8 / 5, 0.3 / 5], // #242: 3.4 / 5 vs A3
  x4: [0.6 / 5, 0.3 / 5, 0.3 / 5, 4.1 / 5], // #242: 4.7 / 5 vs N1
  x5: [0, 0, 0, 0.3 / 5],
};
// Step 3: sim = 0.5 x closeness + 0.5 x overlap = (25 n + 84 m) / 8400 (n / 168 closeness, m / 50 overlap)
const SIM: Record<string, Four> = {
  x1: [7292 / 8400, 3700 / 8400, 3500 / 8400, 3552 / 8400], // #242: 7796
  x2: [3852 / 8400, 6100 / 8400, 3252 / 8400, 4008 / 8400], // #242: 6604
  x3: [3677 / 8400, 3581 / 8400, 6077 / 8400, 2877 / 8400], // #242: 6581
  x4: [3804 / 8400, 2952 / 8400, 2952 / 8400, 7544 / 8400], // #242: 8048
  x5: [1450 / 8400, 1450 / 8400, 1450 / 8400, 902 / 8400],
};
// Steps 4 to 8
const EXPECTED: Record<string, { nearest_loved: number; combination: number; penalty: number; score: number }> = {
  x1: { nearest_loved: 7292 / 8400, combination: 371 / 1500, penalty: 0, score: 39057 / 52500 }, // 0.7439428571
  x2: { nearest_loved: 6100 / 8400, combination: 223 / 1500, penalty: 0, score: 32061 / 52500 }, // 0.6106857143
  x3: { nearest_loved: 5165.45 / 8400, combination: 0.097, penalty: 0, score: 107383 / 210000 }, // 0.5113476190
  x4: { nearest_loved: 3804 / 8400, combination: -0.036, penalty: 2263.2 / 8400, score: 1499 / 17500 }, // 0.0856571429
  x5: { nearest_loved: 1450 / 8400, combination: -0.006, penalty: 0, score: 7187 / 52500 }, // 0.1368952381
};
const CANDIDATES: Record<string, SyntheticDish> = { x1: X1, x2: X2, x3: X3, x4: X4, x5: X5 };

describe("closeness, overlap and sim (AC-12-13, hand-computed)", () => {
  for (const [key, x] of Object.entries(CANDIDATES)) {
    OTHERS.forEach((a, i) => {
      it(`closeness(${key}, ${a.version_id})`, () => near(closeness(x, a), CLOSENESS[key][i], "closeness"));
      it(`overlap(${key}, ${a.version_id})`, () => near(overlap(x, a), OVERLAP[key][i], "overlap"));
      it(`sim(${key}, ${a.version_id})`, () => near(similarity(x, a), SIM[key][i], "sim"));
    });
  }

  it("is symmetric", () => {
    near(similarity(A2, X2), similarity(X2, A2), "sim");
    near(closeness(X5, N1), closeness(N1, X5), "closeness");
  });

  it("compares hardness by bin: 0.20 and 0.30 are the same bin, 0.40 is the next one", () => {
    near(closeness(variant(X1, "x1/hard020", { hardness: 0.2 }), A1), 41 / 42, "same bin");
    // S = 0.10 + |0.5 - 0.175| = 0.425, closeness = 1 - 0.425 / 4.2 = 151 / 168
    near(closeness(variant(X1, "x1/hard040", { hardness: 0.4 }), A1), 151 / 168, "next bin");
  });

  it("a value on a DIM_BIN_EDGES edge belongs to the bin above: hardness 0.35 is the middle bin (centre 0.5)", () => {
    // S = 0.10 + |0.5 - 0.175| = 0.425, closeness = 151 / 168 (same as 0.40); 0.34 stays in bin 1: 41 / 42
    near(closeness(variant(X1, "x1/hard035", { hardness: 0.35 }), A1), 151 / 168, "edge 0.35 -> middle bin");
    near(closeness(variant(X1, "x1/hard034", { hardness: 0.34 }), A1), 41 / 42, "0.34 -> bottom bin");
  });

  it("elasticity uses the same edges: 0.65 is the top bin (centre 0.825), 0.64 the middle bin", () => {
    // X1 and A1 have elasticity 0.40 (middle bin, centre 0.5). 0.65 -> +0.325: S = 0.425; 0.64 -> same bin: S = 0.10
    near(closeness(variant(X1, "x1/elas065", { elasticity: 0.65 }), A1), 151 / 168, "edge 0.65 -> top bin");
    near(closeness(variant(X1, "x1/elas064", { elasticity: 0.64 }), A1), 41 / 42, "0.64 -> middle bin");
  });

  it("never goes below 0 (max(0, ...))", () => {
    const low = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0]));
    const high = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 1]));
    // S = 12 x 1 + 2 x 0.65 = 13.3 > 4.2
    expect(closeness(variant(X5, "far/low", low), variant(X5, "far/high", high))).toBe(0);
  });
});

describe("slot statistics C with SHRINK_K (AC-12-13)", () => {
  const C = slotStats(PROFILE, catalog) as Record<string, Record<string, number | undefined>>;
  const c = (slot: string, value: string) => C[slot]?.[value] ?? 0;

  it("averages answer values per slot value with SHRINK_K = 2 extra count", () => {
    near(c("pattern_carrier", "sweet_savoury|braise_sauce"), 1 / 3, "A1 alone: 1 / (1 + 2)");
    near(c("pattern_carrier", "sour_herbal|broth"), 0.1, "A3 alone: 0.3 / 3");
    near(c("main_plain", "tofu|carried"), -0.1, "N1 alone: -0.3 / 3");
    near(c("carrier", "broth"), 0.325, "A2 + A3: 1.3 / 4");
    near(c("texture", "none"), 1 / 3, "all four: 2.0 / 6");
    near(c("format", "plate_shared"), -0.1, "N1 alone");
  });

  it("has no aroma cell: no answered dish has an aroma family at or above AROMA_SOURCE_MIN (#268)", () => {
    expect(C.aroma ?? {}).toEqual({});
    near(c("aroma", "soy+allium"), 0, "old joined value of A1");
  });

  it("is 0 for a slot value no answered dish has", () => {
    near(c("texture", "fried_coating"), 0, "unseen");
    near(c("pattern_carrier", "mala|dry_stirfry"), 0, "unseen pair");
  });
});

describe("scoreDish: the 3-anchor, 5-candidate fixture (AC-12-13, hand-computed)", () => {
  for (const [key, x] of Object.entries(CANDIDATES)) {
    it(`${key}: nearest_loved, combination, penalty and score match the hand arithmetic`, () => {
      const r = scoreDish(x, PROFILE, catalog);
      near(r.nearest_loved, EXPECTED[key].nearest_loved, "nearest_loved");
      near(r.combination, EXPECTED[key].combination, "combination");
      near(r.penalty, EXPECTED[key].penalty, "penalty");
      near(r.score, EXPECTED[key].score, "score");
    });
  }

  it("ranks X1 > X2 > X3 > X5 > X4: the twin penalty drops X4 below the far dish", () => {
    const ranked = Object.entries(CANDIDATES)
      .map(([k, x]) => [k, scoreDish(x, PROFILE, catalog).score] as const)
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);
    expect(ranked).toEqual(["x1", "x2", "x3", "x5", "x4"]);
  });

  it("No impression teaches nothing: every score stays the same (AC-12-06)", () => {
    const after = replay(PROFILE, [{ kind: "answer", version_id: X5.version_id, answer: "no_impression" }], catalog);
    for (const x of [X1, X2, X3, X4]) near(scoreDish(x, after, catalog).score, scoreDish(x, PROFILE, catalog).score, x.version_id);
  });

  it("region_baseline is a reference only: it never moves a score (AC-12-01)", () => {
    const offsets = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.4]));
    const withBaseline = profileOn(catalog, createProfile({ home_countries: ["CN"], region_baseline: { CN: offsets } }));
    for (const x of Object.values(CANDIDATES)) {
      near(scoreDish(x, withBaseline, catalog).score, scoreDish(x, PROFILE, catalog).score, x.version_id);
    }
  });
});

describe("salty never moves a score (AC-12-14); bitter and serving_temp neither (AC-11-23)", () => {
  it.each(["salty", "bitter", "serving_temp"] as const)("changing %s on a candidate leaves its score unchanged", (dim) => {
    for (const x of Object.values(CANDIDATES)) {
      const low = variant(x, `${x.concept_id}/${dim}-low`, { [dim]: 0 });
      const high = variant(x, `${x.concept_id}/${dim}-high`, { [dim]: 1 });
      const cat = catalogOf([...catalog.values(), low, high]);
      const p = profileOn(cat);
      near(scoreDish(low, p, cat).score, scoreDish(high, p, cat).score, `${x.version_id} ${dim}`);
    }
  });

  it.each(["salty", "bitter", "serving_temp"] as const)("changing %s on every anchor leaves every score unchanged", (dim) => {
    const shifted = [A1, A2, A3, N1].map((a) => ({ ...a, dims: { ...a.dims, [dim]: BASE_DIMS[dim] === 1 ? 0 : 1 } }));
    const cat = catalogOf([...catalog.values(), ...shifted]); // same ids: replaces the anchors
    const p = profileOn(cat);
    for (const x of Object.values(CANDIDATES)) {
      near(scoreDish(x, p, cat).score, EXPECTED[x.concept_id].score, `${x.version_id} ${dim}`);
    }
  });

  it("X1's salty 0.90 (far above every anchor's 0.50) is already in the fixture and changes nothing", () => {
    expect(X1.dims.salty).toBe(0.9);
    near(closeness(X1, A1), 41 / 42, "closeness ignores salty");
  });
});
