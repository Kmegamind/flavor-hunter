// AC-11-24 (#99): three rankers with identical eligibility score every held-out rated dish for every rater.
import { describe, expect, it } from "vitest";

import { buildProfile } from "../profile/profile";
import { tasteFit } from "../profile/fit";
import { TODAY_CONSTANTS } from "../today/rank-today";
import { byId, evalData, evalDish, rated, rater, vec } from "./test-fixtures";
import { EvalInputError, popularShare, scoreStudy } from "./score";
import type { EvalData, ScoreRow } from "./types";

const scoreOf = (rows: readonly ScoreRow[], studyId: string, dishId: string, ranker: ScoreRow["ranker"]) =>
  rows.find((r) => r.studyId === studyId && r.dishId === dishId && r.ranker === ranker)?.score;

/** Four raters, three dishes, every dish eaten by everyone unless stated. */
function smallStudy(overrides: Partial<EvalData> = {}): EvalData {
  const dishes = byId([
    evalDish("A/ref", { flavour: vec({ umami: 0.9 }) }),
    evalDish("B/ref", { flavour: vec({ umami: 0.1 }) }),
    evalDish("C/ref", { flavour: vec({ umami: 0.5 }) }),
  ]);
  return evalData({
    dishes,
    raters: ["u1", "u2", "u3", "u4"].map((id, i) => rater(id, { consentOrder: i + 1 })),
    ratings: [
      rated("u1", "A/ref", "loved"),
      rated("u1", "B/ref", "fine"),
      rated("u1", "C/ref", null),
      rated("u2", "A/ref", "loved"),
      rated("u2", "B/ref", "not_for_me"),
      rated("u2", "C/ref", "loved"),
      rated("u3", "A/ref", "fine"),
      rated("u3", "B/ref", "loved"),
      rated("u3", "C/ref", "fine"),
      rated("u4", "A/ref", "loved"),
      rated("u4", "B/ref", "not_for_me"),
      rated("u4", "C/ref", null),
    ],
    ...overrides,
  });
}

describe("popular ranker: leave-one-user-out Loved share (plan §2)", () => {
  it("is (loved + m p) / (eaten + m) over other raters, with p the other raters' global Loved share", () => {
    const data = smallStudy();
    // For u1, others are u2, u3, u4. Their eaten answers: u2 3, u3 3, u4 2 = 8; Loved: u2 2, u3 1, u4 1 = 4.
    const p = 4 / 8;
    // Dish A among others: eaten 3 (u2, u3, u4), loved 2 (u2, u4).
    expect(popularShare(data, "u1", "A/ref", 3)).toBeCloseTo((2 + 3 * p) / (3 + 3), 12);
    // Dish C among others: eaten 2 (u2, u3), loved 1.
    expect(popularShare(data, "u1", "C/ref", 1)).toBeCloseTo((1 + 1 * p) / (2 + 1), 12);
  });

  it("excludes the user's own ratings: changing them never changes the user's own popular scores", () => {
    const base = smallStudy();
    const flipped = smallStudy({
      ratings: base.ratings.map((r) => (r.studyId === "u1" ? { ...r, eaten: true, rating: "not_for_me" as const } : r)),
    });
    for (const dish of ["A/ref", "B/ref", "C/ref"]) {
      for (const m of [1, 3, 10] as const) {
        expect(popularShare(flipped, "u1", dish, m)).toBe(popularShare(base, "u1", dish, m));
      }
    }
    // ...while another rater's popular score does see u1's answers.
    expect(popularShare(flipped, "u2", "A/ref", 3)).not.toBe(popularShare(base, "u2", "A/ref", 3));
  });

  it("uses no other rater at all for a lone rater (owner pilot): every dish ties", () => {
    const data = smallStudy({ raters: [rater("u1")], ratings: smallStudy().ratings.filter((r) => r.studyId === "u1") });
    const shares = ["A/ref", "B/ref"].map((d) => popularShare(data, "u1", d, 3));
    expect(shares[0]).toBe(shares[1]);
    expect(Number.isFinite(shares[0])).toBe(true);
  });

  it("breaks ties by Wikidata language-edition count, higher first; equal counts stay tied", () => {
    const dishes = byId([evalDish("A/ref"), evalDish("B/ref"), evalDish("C/ref")]);
    const data = evalData({
      dishes,
      sitelinks: new Map([
        ["A/ref", 5],
        ["B/ref", 40],
      ]),
      raters: [rater("u1"), rater("u2", { consentOrder: 2 })],
      ratings: [
        rated("u1", "A/ref", "loved"),
        rated("u1", "B/ref", "loved"),
        rated("u1", "C/ref", "loved"),
        // u2 rated nothing in common, so u1's three dishes tie on the share.
      ],
    });
    const rows = scoreStudy(data).scores;
    const a = scoreOf(rows, "u1", "A/ref", "popular")!;
    const b = scoreOf(rows, "u1", "B/ref", "popular")!;
    const c = scoreOf(rows, "u1", "C/ref", "popular")!;
    expect(b).toBeGreaterThan(a);
    expect(a).toBeGreaterThan(c); // C has no Wikidata count: 0
  });

  it("keeps the share order first: a higher share beats a higher language-edition count", () => {
    const data = smallStudy({ sitelinks: new Map([["B/ref", 1000]]) });
    const rows = scoreStudy(data).scores;
    // For u1, A has share (2 + 3*0.5)/6 and B has (1 + 3*0.5)/6.
    expect(scoreOf(rows, "u1", "A/ref", "popular")!).toBeGreaterThan(scoreOf(rows, "u1", "B/ref", "popular")!);
  });

  it("leaves test sessions out of the counts and out of the scores", () => {
    const base = smallStudy();
    const withTest = smallStudy({
      raters: [...base.raters, rater("t1", { consentOrder: 5, status: "test" })],
      ratings: [...base.ratings, rated("t1", "B/ref", "loved"), rated("t1", "A/ref", "not_for_me")],
    });
    expect(popularShare(withTest, "u1", "B/ref", 3)).toBe(popularShare(base, "u1", "B/ref", 3));
    expect(scoreStudy(withTest).scores.some((r) => r.studyId === "t1")).toBe(false);
  });
});

describe("full and region-only rankers (plan §2)", () => {
  const favourite = evalDish("F/ref", { flavour: vec({ umami: 1, salty: 1 }) });
  const sameConcept = evalDish("F/var", { conceptId: "F", flavour: vec({ umami: 0.8, salty: 0.8 }) });
  const other = evalDish("G/ref", { flavour: vec({ umami: 0.1, salty: 0.1 }) });
  const data = evalData({
    dishes: byId([favourite, sameConcept, other]),
    raters: [rater("u1", { favourites: ["F/ref"], heat: "medium" })],
    ratings: [rated("u1", "F/var", "loved"), rated("u1", "G/ref", "fine")],
  });

  it("full is the rankToday taste score: tasteFit on the onboarding profile, minus the favourite-concept penalty", () => {
    const profile = buildProfile(
      {
        homeRegions: ["Testland Region"],
        regionPriors: data.regionPriors,
        heat: "medium",
        favourites: ["F/ref"],
        signals: [],
        flavours: new Map([["F/ref", favourite.flavour]]),
      },
      data.engineConfig,
    );
    const rows = scoreStudy(data).scores;
    expect(scoreOf(rows, "u1", "G/ref", "full")).toBeCloseTo(tasteFit(profile, other.flavour, data.engineConfig)!, 12);
    expect(scoreOf(rows, "u1", "F/var", "full")).toBeCloseTo(
      tasteFit(profile, sameConcept.flavour, data.engineConfig)! - TODAY_CONSTANTS.favouritePenalty,
      12,
    );
  });

  it("region-only ignores favourites: the same scores with or without them", () => {
    const without = evalData({ ...data, raters: [rater("u1", { favourites: [], heat: "medium" })] });
    const a = scoreStudy(data).scores.filter((r) => r.ranker === "region_only");
    const b = scoreStudy(without).scores.filter((r) => r.ranker === "region_only");
    expect(a).toEqual(b);
    // ...and full does change with them.
    const fa = scoreStudy(data).scores.filter((r) => r.ranker === "full");
    const fb = scoreStudy(without).scores.filter((r) => r.ranker === "full");
    expect(fa).not.toEqual(fb);
  });

  it("region-only follows the home region's prior: another home gives other scores", () => {
    const priors = [
      ...data.regionPriors,
      ...data.regionPriors.map((r) => ({ ...r, region: "Other Region", priorMean: 0.9 })),
    ];
    const jp = scoreStudy(evalData({ ...data, regionPriors: priors })).scores;
    const nl = scoreStudy(evalData({ ...data, regionPriors: priors, raters: [rater("u1", { homes: ["NL"], heat: "medium" })] })).scores;
    expect(scoreOf(jp, "u1", "G/ref", "region_only")).not.toBe(scoreOf(nl, "u1", "G/ref", "region_only"));
  });
});

describe("identical eligibility across rankers (AC-11-24, feature 07)", () => {
  it("scores every rated dish of every rater exactly once per ranker, eaten or not", () => {
    const data = smallStudy();
    const { scores } = scoreStudy(data);
    const rankers = ["full", "region_only", "popular", "popular_m1", "popular_m10"] as const;
    for (const r of data.raters) {
      const expected = data.ratings.filter((x) => x.studyId === r.studyId).map((x) => x.dishId).sort();
      for (const ranker of rankers) {
        const got = scores.filter((s) => s.studyId === r.studyId && s.ranker === ranker).map((s) => s.dishId).sort();
        expect(got).toEqual(expected);
      }
    }
    expect(scores.every((s) => Number.isFinite(s.score))).toBe(true);
  });

  it("stops when a rated dish breaks the rater's dietary rules, instead of scoring it with any ranker", () => {
    const data = smallStudy();
    const pork = evalDish("P/ref", { dietary: { pork_free: "not_compatible" } });
    const bad = evalData({
      ...data,
      dishes: byId([...data.dishes.values(), pork]),
      raters: data.raters.map((r) => (r.studyId === "u2" ? { ...r, rules: ["pork_free"] as const } : r)),
      ratings: [...data.ratings, rated("u2", "P/ref", "loved")],
    });
    expect(() => scoreStudy(bad)).toThrow(EvalInputError);
    expect(() => scoreStudy(bad)).toThrow(/u2.*P\/ref/);
  });

  it("stops on unknown composition for a rule (hidden, never compatible)", () => {
    const data = smallStudy();
    const unknown = evalDish("U/ref", { dietary: { peanut_free: "unknown" } });
    const bad = evalData({
      ...data,
      dishes: byId([...data.dishes.values(), unknown]),
      raters: data.raters.map((r) => (r.studyId === "u1" ? { ...r, rules: ["peanut_free"] as const } : r)),
      ratings: [...data.ratings, rated("u1", "U/ref", "fine")],
    });
    expect(() => scoreStudy(bad)).toThrow(EvalInputError);
  });

  it("reads an unanswered heat step as the strictest setting (fails closed)", () => {
    const data = smallStudy();
    const hot = evalDish("H/ref", { flavour: vec({ chili_heat: 0.9 }) });
    const bad = evalData({
      ...data,
      dishes: byId([...data.dishes.values(), hot]),
      raters: data.raters.map((r) => (r.studyId === "u1" ? { ...r, heat: null } : r)),
      ratings: [...data.ratings, rated("u1", "H/ref", "loved")],
    });
    expect(() => scoreStudy(bad)).toThrow(/u1.*H\/ref/);
  });

  it("stops when a rated dish is not in the catalog", () => {
    const data = smallStudy();
    expect(() => scoreStudy({ ...data, ratings: [...data.ratings, rated("u1", "GONE/ref", "loved")] })).toThrow(
      /GONE\/ref/,
    );
  });

  it("stops on a rating from a rater who is not in the export", () => {
    const data = smallStudy();
    expect(() => scoreStudy({ ...data, ratings: [...data.ratings, rated("ghost", "A/ref", "loved")] })).toThrow(
      EvalInputError,
    );
  });
});

describe("harness tables", () => {
  it("writes participants and ratings in the harness's vocabulary", () => {
    const data = smallStudy({
      raters: [rater("u1", { group: "dev" }), rater("u2", { consentOrder: 2, status: "test" })],
      ratings: [
        rated("u1", "A/ref", "loved", "home"),
        { ...rated("u1", "B/ref", null, "known"), wouldTry: "maybe" },
        rated("u2", "C/ref", "fine"),
      ],
    });
    const out = scoreStudy(data);
    expect(out.participants).toEqual([
      { study_id: "u1", consent_order: 1, status: "completed", group: "dev" },
      { study_id: "u2", consent_order: 2, status: "test", group: "" },
    ]);
    expect(out.ratings).toEqual([
      { study_id: "u1", dish_id: "A/ref", answer: "loved", would_try: "", stratum: "home", eligible: true },
      { study_id: "u1", dish_id: "B/ref", answer: "not_eaten", would_try: "maybe", stratum: "widely_known", eligible: true },
    ]);
  });
});
