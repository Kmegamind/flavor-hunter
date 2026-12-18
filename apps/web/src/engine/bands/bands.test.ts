// Comfort bands (#47): display bands for My Taste (AC-05-05, AC-05-06) and band changes for Picks Refreshed
// (AC-03-18, AC-05-07). Spec: docs/features/05-my-taste.md "Band derivation".
import { describe, expect, it } from "vitest";

import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { buildProfile } from "../profile/profile";
import { baseInput, priorRows } from "../profile/test-fixtures";
import { BAND_CHANGE_THRESHOLD, SHOWN_BAND_DIMENSIONS, compareBands, deriveBands } from "./bands";
import { snapshot } from "./test-fixtures";

describe("deriveBands", () => {
  it("shows the six My Taste rows in order: Heat, Sour, Sweet, Umami, Richness, Funk (AC-05-05)", () => {
    expect(SHOWN_BAND_DIMENSIONS).toEqual(["chili_heat", "sour_citrus", "sweet", "umami", "richness", "funky_ferment"]);
    expect(deriveBands(snapshot()).map((b) => b.dimension)).toEqual(SHOWN_BAND_DIMENSIONS);
  });

  it("exposes only low, high, sweet spot and uncertain on the 0–1 scale, no model parameters", () => {
    const [heat] = deriveBands(snapshot({ chili_heat: { low: 0.1, high: 0.4, sweetSpot: 0.2, confidence: 0.9 } }));
    expect(heat).toEqual({ dimension: "chili_heat", low: 0.1, high: 0.4, sweetSpot: 0.2, uncertain: false });
  });

  it("marks a band uncertain when the profile says confidence is below the threshold (AC-05-06)", () => {
    const bands = deriveBands(snapshot({ umami: { confidence: 0.1, uncertain: true } }));
    expect(bands.find((b) => b.dimension === "umami")?.uncertain).toBe(true);
    expect(bands.find((b) => b.dimension === "sweet")?.uncertain).toBe(false);
  });

  it("shows every band as still learning right after onboarding (AC-05-12)", () => {
    const profile = buildProfile(baseInput({ regionPriors: priorRows("East Asia") }), DEFAULT_ENGINE_CONFIG);
    expect(deriveBands(profile).every((b) => b.uncertain)).toBe(true);
  });

  it("clamps to 0–1, keeps low ≤ sweet spot ≤ high, and rounds away float noise", () => {
    const [heat] = deriveBands(snapshot({ chili_heat: { low: -0.2, high: 1.3, sweetSpot: 0.123456789 } }));
    expect(heat).toMatchObject({ low: 0, high: 1, sweetSpot: 0.1235 });
    const [odd] = deriveBands(snapshot({ chili_heat: { low: 0.6, high: 0.5, sweetSpot: 0.8 } }));
    expect(odd.low).toBeLessThanOrEqual(odd.sweetSpot);
    expect(odd.sweetSpot).toBeLessThanOrEqual(odd.high);
  });

  it("can derive any other dimension on request", () => {
    expect(deriveBands(snapshot(), ["herbaceous_green"]).map((b) => b.dimension)).toEqual(["herbaceous_green"]);
  });
});

describe("compareBands", () => {
  it("reports nothing when no band moved more than the threshold", () => {
    const before = snapshot();
    const after = snapshot({ sour_citrus: { sweetSpot: 0.5 + BAND_CHANGE_THRESHOLD * 0.9 } });
    expect(compareBands(before, after)).toEqual([]);
  });

  it("reports a band whose sweet spot rose past the threshold as up", () => {
    const after = snapshot({ sour_citrus: { sweetSpot: 0.6, high: 0.8 } });
    expect(compareBands(snapshot(), after)).toEqual([
      { dimension: "sour_citrus", direction: "up", magnitude: 0.1 },
    ]);
  });

  it("reports a band that moved down as down", () => {
    const after = snapshot({ chili_heat: { low: 0.1, sweetSpot: 0.35, high: 0.6 } });
    expect(compareBands(snapshot(), after)[0]).toMatchObject({ dimension: "chili_heat", direction: "down" });
  });

  it("reports a band that only narrowed or widened around the same centre", () => {
    const narrower = snapshot({ umami: { low: 0.35, high: 0.65 } });
    const wider = snapshot({ umami: { low: 0.1, high: 0.9 } });
    expect(compareBands(snapshot(), narrower)[0]).toMatchObject({ dimension: "umami", direction: "narrower" });
    expect(compareBands(snapshot(), wider)[0]).toMatchObject({ dimension: "umami", direction: "wider" });
  });

  it("orders changes by size, largest first, ties in row order", () => {
    const after = snapshot({
      sweet: { sweetSpot: 0.6 },
      richness: { sweetSpot: 0.7 },
      chili_heat: { sweetSpot: 0.6 },
    });
    expect(compareBands(snapshot(), after).map((c) => c.dimension)).toEqual(["richness", "chili_heat", "sweet"]);
  });

  it("ignores a confidence change that does not move the band", () => {
    const after = snapshot({ funky_ferment: { confidence: 0.95, uncertain: false } });
    expect(compareBands(snapshot({ funky_ferment: { confidence: 0.1, uncertain: true } }), after)).toEqual([]);
  });
});
