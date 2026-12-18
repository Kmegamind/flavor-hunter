// Taste profile (#40): initial profile from region prior(s) + heat seed + favourites, and signal replay.
// Spec: AC-01-21, AC-04-12, AC-04-15, docs/features/05-my-taste.md (band derivation).
import { describe, expect, it } from "vitest";

import { FLAVOUR_DIMENSIONS } from "../types";
import { DEFAULT_ENGINE_CONFIG, DEFAULT_PROFILE_CONSTANTS, parseEngineConfig } from "./config";
import { buildProfile, reasonChipSignals } from "./profile";
import { baseInput, flavour, priorRows, signal, syntheticUser } from "./test-fixtures";
import type { ProfileSnapshot } from "./types";

const cfg = DEFAULT_ENGINE_CONFIG;

function expectInvariants(snapshot: ProfileSnapshot) {
  for (const dim of FLAVOUR_DIMENSIONS) {
    const d = snapshot.dimensions[dim];
    expect(d.low).toBeGreaterThanOrEqual(0);
    expect(d.high).toBeLessThanOrEqual(1);
    expect(d.low).toBeLessThanOrEqual(d.sweetSpot);
    expect(d.sweetSpot).toBeLessThanOrEqual(d.high);
    expect(d.confidence).toBeGreaterThanOrEqual(0);
    expect(d.confidence).toBeLessThan(1);
  }
}

describe("initial profile (AC-01-21)", () => {
  it("starts each dimension at the home region prior: sweet spot = mean, band = mean ± k·SD", () => {
    const p = buildProfile(baseInput({ regionPriors: priorRows("East Asia", 0.4, 0.1) }), cfg);
    const k = DEFAULT_PROFILE_CONSTANTS.bandSd;
    expect(p.dimensions.umami.sweetSpot).toBeCloseTo(0.4, 4);
    expect(p.dimensions.umami.low).toBeCloseTo(0.4 - k * 0.1, 4);
    expect(p.dimensions.umami.high).toBeCloseTo(0.4 + k * 0.1, 4);
  });

  it("uses main-dish priors only and ignores other regions", () => {
    const rows = [
      ...priorRows("East Asia", 0.3, 0.1),
      ...priorRows("Europe", 0.9, 0.1),
      ...priorRows("East Asia", 0.9, 0.1).map((r) => ({ ...r, mealGroup: "snack_small_plate" as const })),
    ];
    const p = buildProfile(baseInput({ regionPriors: rows }), cfg);
    expect(p.dimensions.sweet.sweetSpot).toBeCloseTo(0.3, 4);
  });

  it("averages the priors of several homes and widens the band by their disagreement", () => {
    const rows = [...priorRows("A", 0.2, 0.1), ...priorRows("B", 0.6, 0.1)];
    const two = buildProfile(baseInput({ homeRegions: ["A", "B"], regionPriors: rows }), cfg);
    const one = buildProfile(baseInput({ homeRegions: ["A"], regionPriors: rows }), cfg);
    expect(two.dimensions.sweet.sweetSpot).toBeCloseTo(0.4, 4);
    expect(two.dimensions.sweet.high - two.dimensions.sweet.low).toBeGreaterThan(
      one.dimensions.sweet.high - one.dimensions.sweet.low,
    );
  });

  it("falls back to a neutral prior for dimensions with no row and reports them", () => {
    const rows = priorRows("East Asia").filter((r) => r.dimension !== "umami");
    const p = buildProfile(baseInput({ regionPriors: rows }), cfg);
    expect(p.priorFallbackDimensions).toEqual(["umami"]);
    expect(p.dimensions.umami.sweetSpot).toBeCloseTo(DEFAULT_PROFILE_CONSTANTS.fallbackPriorMean, 4);
  });

  it("falls back everywhere when the user has no home with a prior", () => {
    const p = buildProfile(baseInput({ homeRegions: [] }), cfg);
    expect(p.priorFallbackDimensions).toEqual([...FLAVOUR_DIMENSIONS]);
    expectInvariants(p);
  });

  it("seeds the heat band from the heat answer, ignoring the region prior for chili heat", () => {
    const rows = priorRows("East Asia", 0.4, 0.1, { chili_heat: { mean: 0.9, sd: 0.05 } });
    const mild = buildProfile(baseInput({ regionPriors: rows, heat: "mild" }), cfg);
    const hot = buildProfile(baseInput({ regionPriors: rows, heat: "hot" }), cfg);
    const seed = DEFAULT_PROFILE_CONSTANTS.heatSeeds;
    expect(mild.dimensions.chili_heat).toMatchObject(seed.mild);
    expect(hot.dimensions.chili_heat).toMatchObject(seed.hot);
    expect(hot.dimensions.chili_heat.sweetSpot).toBeGreaterThan(mild.dimensions.chili_heat.sweetSpot);
  });

  it("pulls the sweet spot towards the favourites and stretches the band to include them", () => {
    const flavours = new Map([["F1", flavour({ sour_citrus: 0.95 }, 0.4)]]);
    const without = buildProfile(baseInput({ regionPriors: priorRows("East Asia", 0.4, 0.1) }), cfg);
    const withFav = buildProfile(
      baseInput({ regionPriors: priorRows("East Asia", 0.4, 0.1), favourites: ["F1"], flavours }),
      cfg,
    );
    expect(withFav.dimensions.sour_citrus.sweetSpot).toBeGreaterThan(without.dimensions.sour_citrus.sweetSpot + 0.2);
    expect(withFav.dimensions.sour_citrus.high).toBeGreaterThan(without.dimensions.sour_citrus.high);
  });

  it("shows every band as still learning right after onboarding (AC-05-12)", () => {
    const flavours = new Map([
      ["F1", flavour({}, 0.7)],
      ["F2", flavour({}, 0.6)],
      ["F3", flavour({}, 0.2)],
    ]);
    const p = buildProfile(baseInput({ favourites: ["F1", "F2", "F3"], flavours }), cfg);
    for (const dim of FLAVOUR_DIMENSIONS) {
      expect(p.dimensions[dim].uncertain).toBe(true);
      expect(p.dimensions[dim].confidence).toBe(0);
    }
  });

  it("skips a favourite with no flavour vector instead of throwing", () => {
    const p = buildProfile(baseInput({ favourites: ["missing"] }), cfg);
    expect(p.skipped).toEqual([{ id: "missing", reason: "unknown_dish" }]);
  });
});

describe("update rules (04-feedback.md, Engine)", () => {
  const flavours = new Map([
    ["sour", flavour({ sour_citrus: 0.9 }, 0.4)],
    ["mid", flavour({}, 0.4)],
    ["spicy", flavour({ chili_heat: 0.5 }, 0.4)],
  ]);
  const start = () => baseInput({ regionPriors: priorRows("East Asia", 0.4, 0.1), flavours, heat: "medium" });

  it("positive moves the sweet spot towards the dish and adds confidence", () => {
    const before = buildProfile(start(), cfg);
    const after = buildProfile({ ...start(), signals: [signal("positive", "sour")] }, cfg);
    expect(after.dimensions.sour_citrus.sweetSpot).toBeGreaterThan(before.dimensions.sour_citrus.sweetSpot);
    expect(after.dimensions.sour_citrus.confidence).toBeGreaterThan(0);
  });

  it("neutral 'Fine' changes confidence, not direction", () => {
    const before = buildProfile(start(), cfg);
    const after = buildProfile({ ...start(), signals: [signal("neutral", "sour")] }, cfg);
    for (const dim of FLAVOUR_DIMENSIONS) {
      const b = before.dimensions[dim];
      const a = after.dimensions[dim];
      expect([a.low, a.sweetSpot, a.high]).toEqual([b.low, b.sweetSpot, b.high]);
      expect(a.confidence).toBeGreaterThan(b.confidence);
    }
  });

  it("negative pushes the sweet spot away from the dish", () => {
    const rows = priorRows("East Asia", 0.4, 0.1);
    const near = new Map([["d", flavour({ umami: 0.45 }, 0.4)]]);
    const input = baseInput({ regionPriors: rows, flavours: near });
    const before = buildProfile(input, cfg);
    const after = buildProfile({ ...input, signals: [signal("negative", "d")] }, cfg);
    expect(after.dimensions.umami.sweetSpot).toBeLessThan(before.dimensions.umami.sweetSpot);
  });

  it("too_much(dim) puts the upper edge below that dish's level, on that dimension only", () => {
    const after = buildProfile(
      { ...start(), signals: [signal("too_much", "spicy", { dimension: "chili_heat" })] },
      cfg,
    );
    const before = buildProfile(start(), cfg);
    expect(after.dimensions.chili_heat.high).toBeLessThan(0.5);
    expect(after.dimensions.chili_heat.sweetSpot).toBeLessThanOrEqual(after.dimensions.chili_heat.high);
    expect(after.dimensions.umami).toEqual(before.dimensions.umami);
    expectInvariants(after);
  });

  it("too_little(dim) puts the lower edge above that dish's level", () => {
    const after = buildProfile(
      { ...start(), signals: [signal("too_little", "spicy", { dimension: "chili_heat" })] },
      cfg,
    );
    expect(after.dimensions.chili_heat.low).toBeGreaterThan(0.5);
    expectInvariants(after);
  });

  it("keeps low ≤ sweet spot ≤ high when too_much falls below the current lower edge", () => {
    const low = new Map([["d", flavour({ umami: 0.05 }, 0.4)]]);
    const p = buildProfile(
      { ...baseInput({ regionPriors: priorRows("East Asia", 0.6, 0.1), flavours: low }), signals: [signal("too_much", "d", { dimension: "umami" })] },
      cfg,
    );
    expectInvariants(p);
  });

  it("skips scoped signals with no dimension and signals for unknown dishes", () => {
    const bad = [signal("too_much", "spicy", { id: "no-dim" }), signal("positive", "nope", { id: "unknown" })];
    const p = buildProfile({ ...start(), signals: bad }, cfg);
    expect(p.skipped).toEqual([
      { id: "no-dim", reason: "missing_dimension" },
      { id: "unknown", reason: "unknown_dish" },
    ]);
    expect(p.appliedSignalIds).toEqual([]);
  });

  it("weights swipe signals less than feedback signals", () => {
    const fb = buildProfile({ ...start(), signals: [signal("positive", "sour", { source: "feedback" })] }, cfg);
    const sw = buildProfile({ ...start(), signals: [signal("positive", "sour", { source: "swipe" })] }, cfg);
    expect(sw.dimensions.sour_citrus.sweetSpot).toBeLessThan(fb.dimensions.sour_citrus.sweetSpot);
  });
});

describe("replay and undo (AC-04-15)", () => {
  it("replay with a signal undone equals replay without it", () => {
    const user = syntheticUser(7);
    const target = user.signals[5]!;
    const undone = user.signals.map((s) => (s.id === target.id ? { ...s, undoneAt: "2026-12-10T00:00:00.000Z" } : s));
    const withUndo = buildProfile({ ...user, signals: undone }, cfg);
    const without = buildProfile({ ...user, signals: user.signals.filter((s) => s.id !== target.id) }, cfg);
    expect(withUndo.dimensions).toEqual(without.dimensions);
    expect(withUndo.appliedSignalIds).toEqual(without.appliedSignalIds);
  });

  it("does not depend on the order signals are passed in", () => {
    const user = syntheticUser(11);
    const shuffled = [...user.signals].reverse();
    expect(buildProfile({ ...user, signals: shuffled }, cfg)).toEqual(buildProfile(user, cfg));
  });

  it("breaks timestamp ties by signal id", () => {
    const flavours = new Map([["a", flavour({ umami: 0.9 })], ["b", flavour({ umami: 0.1 })]]);
    const t = "2026-12-05T10:00:00.000Z";
    const s1 = signal("positive", "a", { id: "x1", createdAt: t });
    const s2 = signal("positive", "b", { id: "x2", createdAt: t });
    const p = buildProfile(baseInput({ flavours, signals: [s2, s1] }), cfg);
    expect(p.appliedSignalIds).toEqual(["x1", "x2"]);
  });

  it("skips signals with an unreadable timestamp", () => {
    const flavours = new Map([["a", flavour()]]);
    const p = buildProfile(baseInput({ flavours, signals: [signal("positive", "a", { id: "bad", createdAt: "yesterday" })] }), cfg);
    expect(p.skipped).toEqual([{ id: "bad", reason: "invalid_timestamp" }]);
  });
});

describe("asOf: the profile used for shown picks stays put (AC-04-12)", () => {
  const flavours = new Map([["a", flavour({ umami: 0.95 })]]);
  const early = signal("positive", "a", { id: "early", createdAt: "2026-12-01T10:00:00.000Z" });
  const late = signal("positive", "a", { id: "late", createdAt: "2026-12-02T10:00:00.000Z" });

  it("leaves out signals created after asOf", () => {
    const p = buildProfile(baseInput({ flavours, signals: [early, late], asOf: "2026-12-01T12:00:00.000Z" }), cfg);
    expect(p.appliedSignalIds).toEqual(["early"]);
    expect(p.asOf).toBe("2026-12-01T12:00:00.000Z");
  });

  it("changes at the next refresh: a later asOf includes the new signal", () => {
    const frozen = buildProfile(baseInput({ flavours, signals: [early, late], asOf: "2026-12-01T12:00:00.000Z" }), cfg);
    const refreshed = buildProfile(baseInput({ flavours, signals: [early, late], asOf: "2026-12-03T00:00:00.000Z" }), cfg);
    expect(refreshed.dimensions.umami.sweetSpot).toBeGreaterThan(frozen.dimensions.umami.sweetSpot);
  });

  it("applies an undo only from the moment it happened", () => {
    const undoneLater = { ...early, undoneAt: "2026-12-02T00:00:00.000Z" };
    const before = buildProfile(baseInput({ flavours, signals: [undoneLater], asOf: "2026-12-01T12:00:00.000Z" }), cfg);
    const after = buildProfile(baseInput({ flavours, signals: [undoneLater], asOf: "2026-12-03T00:00:00.000Z" }), cfg);
    expect(before.appliedSignalIds).toEqual(["early"]);
    expect(after.appliedSignalIds).toEqual([]);
  });
});

describe("heat change in My rules resets chili-heat chips (issue 148, 05-my-taste Q25)", () => {
  const flavours = new Map([
    ["spicy", flavour({ chili_heat: 0.5, umami: 0.8 }, 0.4)],
    ["mild", flavour({ chili_heat: 0.2 }, 0.4)],
  ]);
  const changedAt = "2026-12-05T00:00:00.000Z";
  const tooSpicy = signal("too_much", "spicy", { id: "h1", dimension: "chili_heat", createdAt: "2026-12-04T00:00:00.000Z" });
  const tooMild = signal("too_little", "mild", { id: "h2", dimension: "chili_heat", createdAt: "2026-12-04T01:00:00.000Z" });
  const tooHeavy = signal("too_much", "spicy", { id: "h3", dimension: "richness", createdAt: "2026-12-04T02:00:00.000Z" });
  const loved = signal("positive", "spicy", { id: "h4", createdAt: "2026-12-04T03:00:00.000Z" });
  const tooSpicyAfter = signal("too_much", "spicy", { id: "h5", dimension: "chili_heat", createdAt: "2026-12-06T00:00:00.000Z" });
  const input = (over: Partial<Parameters<typeof baseInput>[0]> = {}) =>
    baseInput({ flavours, heat: "hot", heatChangedAt: changedAt, ...over });

  it("ignores chili-heat too_much / too_little from before the change: same as never recording them", () => {
    const withOld = buildProfile(input({ signals: [tooSpicy, tooMild, tooHeavy, loved] }), cfg);
    const without = buildProfile(input({ signals: [tooHeavy, loved] }), cfg);
    expect(withOld.dimensions).toEqual(without.dimensions);
    expect(withOld.skipped).toEqual([
      { id: "h1", reason: "superseded_by_heat_change" },
      { id: "h2", reason: "superseded_by_heat_change" },
    ]);
    expect(withOld.appliedSignalIds).toEqual(["h3", "h4"]);
  });

  it("restarts chili heat from the new heat seed when only chips came before", () => {
    const p = buildProfile(input({ signals: [tooSpicy, tooMild] }), cfg);
    expect(p.dimensions.chili_heat).toMatchObject(DEFAULT_PROFILE_CONSTANTS.heatSeeds.hot);
    expect(p.dimensions.chili_heat.uncertain).toBe(true);
  });

  it("still counts chili-heat chips made after the change", () => {
    const p = buildProfile(input({ signals: [tooSpicy, tooSpicyAfter] }), cfg);
    expect(p.appliedSignalIds).toEqual(["h5"]);
    expect(p.dimensions.chili_heat.high).toBeLessThan(0.5);
  });

  it("leaves other dimensions and other signal kinds untouched", () => {
    const changed = buildProfile(input({ signals: [tooSpicy, tooHeavy, loved] }), cfg);
    const unchanged = buildProfile(input({ signals: [tooSpicy, tooHeavy, loved], heatChangedAt: null }), cfg);
    for (const dim of FLAVOUR_DIMENSIONS) {
      if (dim !== "chili_heat") expect(changed.dimensions[dim]).toEqual(unchanged.dimensions[dim]);
    }
    expect(changed.appliedSignalIds).toContain("h3");
    expect(changed.appliedSignalIds).toContain("h4");
  });

  it("changes nothing when there was no heat change", () => {
    const signals = [tooSpicy, tooMild, tooHeavy];
    expect(buildProfile(input({ signals, heatChangedAt: null }), cfg)).toEqual(
      buildProfile(input({ signals, heatChangedAt: undefined }), cfg),
    );
    expect(buildProfile(input({ signals, heatChangedAt: null }), cfg).appliedSignalIds).toEqual(["h1", "h2", "h3"]);
  });

  it("keeps a chip made at the very instant of the change (only earlier ones are dropped)", () => {
    const same = signal("too_much", "spicy", { id: "h6", dimension: "chili_heat", createdAt: changedAt });
    expect(buildProfile(input({ signals: [same] }), cfg).appliedSignalIds).toEqual(["h6"]);
  });

  it("keeps undo exact after a heat change", () => {
    const undone = { ...tooSpicyAfter, undoneAt: "2026-12-06T01:00:00.000Z" };
    const withUndo = buildProfile(input({ signals: [tooSpicy, tooHeavy, undone] }), cfg);
    const without = buildProfile(input({ signals: [tooSpicy, tooHeavy] }), cfg);
    expect(withUndo.dimensions).toEqual(without.dimensions);
  });

  it("is deterministic and independent of signal order", () => {
    const signals = [tooSpicy, tooMild, tooHeavy, loved, tooSpicyAfter];
    const a = buildProfile(input({ signals }), cfg);
    expect(buildProfile(input({ signals: [...signals].reverse() }), cfg)).toEqual(a);
  });

  it("does not apply a change that is later than asOf (shown picks stay put)", () => {
    const p = buildProfile(input({ signals: [tooSpicy], asOf: "2026-12-04T12:00:00.000Z" }), cfg);
    expect(p.appliedSignalIds).toEqual(["h1"]);
  });

  it("applies the change once asOf has passed it", () => {
    const p = buildProfile(input({ signals: [tooSpicy], asOf: "2026-12-05T12:00:00.000Z" }), cfg);
    expect(p.appliedSignalIds).toEqual([]);
  });

  it("throws on an unreadable heatChangedAt", () => {
    expect(() => buildProfile(input({ heatChangedAt: "last week" }), cfg)).toThrow(/heatChangedAt/);
  });
});

describe("weights come from configuration (AC-11-23)", () => {
  it("carries the default config's 15 weighted dimensions, and weight 0 elsewhere (issues 148, 152)", () => {
    const p = buildProfile(baseInput(), cfg);
    expect(p.weightedDimensions).toHaveLength(15);
    for (const dim of FLAVOUR_DIMENSIONS) expect(p.dimensions[dim].weight).toBe(cfg.dimensionWeights[dim] ?? 0);
    for (const dim of ["serving_temp", "bitter"] as const) expect(p.dimensions[dim].weight).toBe(0);
    for (const dim of ["hardness", "elasticity"] as const) expect(p.dimensions[dim].weight).toBe(1);
    expect(p.engineVersion).toBe(cfg.version);
  });

  it("gives every dimension weight 0 under an empty weight list", () => {
    const p = buildProfile(baseInput(), parseEngineConfig({ version: "none", dimensionWeights: {} }));
    expect(p.weightedDimensions).toEqual([]);
    for (const dim of FLAVOUR_DIMENSIONS) expect(p.dimensions[dim].weight).toBe(0);
  });

  it("exposes the configured weights and list without changing the bands", () => {
    const weighted = parseEngineConfig({ version: "w1", dimensionWeights: { umami: 1, chili_heat: 0.5 } });
    const a = buildProfile(syntheticUser(3), weighted);
    const b = buildProfile(syntheticUser(3), cfg);
    expect(a.weightedDimensions).toEqual(["umami", "chili_heat"]);
    expect(a.dimensions.umami.weight).toBe(1);
    expect(a.dimensions.sweet.weight).toBe(0);
    expect(a.engineVersion).toBe("w1");
    expect(a.dimensions.umami.sweetSpot).toBe(b.dimensions.umami.sweetSpot);
  });
});

describe("snapshot", () => {
  it("is deterministic for a seed", () => {
    const p = buildProfile(syntheticUser(42), cfg);
    expect(buildProfile(syntheticUser(42), cfg)).toEqual(p);
    expectInvariants(p);
    expect(p).toMatchSnapshot();
  });

  it("keeps every band valid for many random users", () => {
    for (let seed = 1; seed <= 200; seed += 1) expectInvariants(buildProfile(syntheticUser(seed), cfg));
  });

  it("gains confidence as signals accumulate and marks well-evidenced bands as settled", () => {
    const flavours = new Map([["a", flavour()]]);
    const many = Array.from({ length: 12 }, () => signal("positive", "a"));
    const p = buildProfile(baseInput({ flavours, signals: many }), cfg);
    expect(p.dimensions.umami.uncertain).toBe(false);
  });
});

describe("reasonChipSignals (04-feedback.md chip mapping)", () => {
  it.each([
    ["too_spicy", [{ kind: "too_much", dimension: "chili_heat" }]],
    ["too_mild", [{ kind: "too_little", dimension: "chili_heat" }]],
    ["too_heavy", [{ kind: "too_much", dimension: "richness" }]],
    [
      "too_sour",
      [
        { kind: "too_much", dimension: "sour_citrus" },
        { kind: "too_much", dimension: "sour_ferment" },
      ],
    ],
    ["not_my_thing", []],
  ] as const)("maps %s", (chip, expected) => {
    expect(reasonChipSignals(chip)).toEqual(expected);
  });
});
