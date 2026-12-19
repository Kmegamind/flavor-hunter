// Picks Refreshed change lines (#47): fixed templates keyed by dimension and direction (AC-03-18, AC-08-24).
import { describe, expect, it } from "vitest";

import { SHOWN_BAND_DIMENSIONS } from "../bands/bands";
import { snapshot } from "../bands/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { FLAVOUR_DIMENSIONS } from "../types";
import { CHANGE_LINE_TEMPLATES, MAX_CHANGE_LINES, STEADY_LINE, changeLines } from "./change-lines";
import { BANNED_TERMS } from "./wording";

describe("change line templates", () => {
  it("cover every weighted dimension in both directions", () => {
    const weighted = FLAVOUR_DIMENSIONS.filter((d) => (DEFAULT_ENGINE_CONFIG.dimensionWeights[d] ?? 0) > 0);
    for (const d of weighted) {
      expect(CHANGE_LINE_TEMPLATES[d], d).toBeDefined();
      expect(CHANGE_LINE_TEMPLATES[d]!.up).toMatch(/\.$/);
      expect(CHANGE_LINE_TEMPLATES[d]!.down).toMatch(/\.$/);
      expect(CHANGE_LINE_TEMPLATES[d]!.name).not.toBe("");
    }
  });

  it("keep the two lines the PRD quotes word for word", () => {
    expect(CHANGE_LINE_TEMPLATES.sour_citrus!.up).toBe("You're warming up to sour.");
    expect(CHANGE_LINE_TEMPLATES.chili_heat!.up).toBe("Heat: you're fine with more heat than we thought.");
    expect(STEADY_LINE).toBe("Your taste is steady. Your picks are still a good fit.");
  });

  it("call chili heat \"Heat\", as My Taste and My rules do, and use US spelling (owner, 2026-12-19)", () => {
    expect(CHANGE_LINE_TEMPLATES.chili_heat!.name).toBe("Heat");
    const heat = CHANGE_LINE_TEMPLATES.chili_heat!;
    for (const line of [heat.up, heat.down]) expect(line).not.toMatch(/spice/i);
    const lines = Object.values(CHANGE_LINE_TEMPLATES).flatMap((t) => [t!.name, t!.up, t!.down]);
    for (const line of lines) expect(line).not.toMatch(/flavour/i);
  });

  it("use food-writer words, never model words (rule 7)", () => {
    const lines = Object.values(CHANGE_LINE_TEMPLATES).flatMap((t) => [t!.up, t!.down]);
    const probe = changeLines(snapshot(), snapshot({ umami: { low: 0.4, high: 0.6 } })).lines;
    for (const line of [...lines, ...probe, STEADY_LINE]) {
      for (const term of BANNED_TERMS) expect(line.toLowerCase(), `${line} contains "${term}"`).not.toMatch(term);
    }
  });
});

describe("changeLines", () => {
  it("shows the steady line when no band moved more than the threshold (AC-03-18)", () => {
    const result = changeLines(snapshot(), snapshot({ sweet: { sweetSpot: 0.52 } }));
    expect(result).toEqual({ lines: [STEADY_LINE], steady: true, changedDimensions: [] });
  });

  it("writes the direction's line for a band that moved", () => {
    const result = changeLines(snapshot(), snapshot({ sour_citrus: { sweetSpot: 0.65, high: 0.85 } }));
    expect(result).toEqual({ lines: ["You're warming up to sour."], steady: false, changedDimensions: ["sour_citrus"] });
    const gentler = changeLines(snapshot(), snapshot({ chili_heat: { sweetSpot: 0.3, low: 0.1 } }));
    expect(gentler.lines).toEqual([CHANGE_LINE_TEMPLATES.chili_heat!.down]);
  });

  it("writes a plain line for a band that only narrowed or widened", () => {
    const narrower = changeLines(snapshot(), snapshot({ umami: { low: 0.4, high: 0.6 } }));
    expect(narrower.lines).toEqual(["Umami: we're getting surer about what you like."]);
    const wider = changeLines(snapshot(), snapshot({ richness: { low: 0.1, high: 0.9 } }));
    expect(wider.lines).toEqual(["Richness: you're open to a wider range than we thought."]);
  });

  it("shows at most two lines, the biggest changes first, and lists every changed band", () => {
    const after = snapshot({
      sweet: { sweetSpot: 0.6 },
      richness: { sweetSpot: 0.8 },
      chili_heat: { sweetSpot: 0.7 },
    });
    const result = changeLines(snapshot(), after);
    expect(MAX_CHANGE_LINES).toBe(2);
    expect(result.lines).toEqual([CHANGE_LINE_TEMPLATES.richness!.up, CHANGE_LINE_TEMPLATES.chili_heat!.up]);
    expect(result.changedDimensions).toEqual(["richness", "chili_heat", "sweet"]);
  });

  it("looks only at the six shown bands by default, so every line has a band to show as Changed", () => {
    const herbsOnly = snapshot({ herbaceous_green: { sweetSpot: 0.9 } });
    expect(changeLines(snapshot(), herbsOnly).steady).toBe(true);
    expect(changeLines(snapshot(), herbsOnly, { dimensions: ["herbaceous_green"] }).lines).toEqual([
      CHANGE_LINE_TEMPLATES.herbaceous_green!.up,
    ]);
    expect([...SHOWN_BAND_DIMENSIONS].every((d) => CHANGE_LINE_TEMPLATES[d] !== undefined)).toBe(true);
  });

  it("is deterministic for the same pair of snapshots", () => {
    const before = snapshot();
    const after = snapshot({ sweet: { sweetSpot: 0.7 }, umami: { sweetSpot: 0.3 } });
    expect(changeLines(structuredClone(before), structuredClone(after))).toEqual(changeLines(before, after));
  });
});
