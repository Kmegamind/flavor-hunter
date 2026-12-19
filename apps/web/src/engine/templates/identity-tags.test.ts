// Identity tags (#47): fixed, owner-reviewed phrases chosen from the profile (AC-05-02, AC-08-24).
import { describe, expect, it } from "vitest";

import { snapshot } from "../bands/test-fixtures";
import { COARSE_ONLY_DIMENSIONS, EXCLUDED_FROM_WEIGHTS } from "../profile/config";
import { FLAVOUR_DIMENSIONS } from "../types";
import {
  IDENTITY_TAG_PHRASES,
  MAX_IDENTITY_TAGS,
  OPEN_TO_ANYTHING,
  TAG_DIMENSIONS,
  identityTags,
} from "./identity-tags";
import { BANNED_TERMS } from "./wording";

describe("identity tag phrase list", () => {
  it("has one phrase per dimension and direction for every fine, weighted dimension", () => {
    const expected = FLAVOUR_DIMENSIONS.filter(
      (d) => !EXCLUDED_FROM_WEIGHTS.includes(d) && !COARSE_ONLY_DIMENSIONS.includes(d),
    );
    expect([...TAG_DIMENSIONS]).toEqual(expected);
    expect(Object.keys(IDENTITY_TAG_PHRASES).sort()).toEqual([...expected].sort());
    for (const d of TAG_DIMENSIONS) {
      expect(IDENTITY_TAG_PHRASES[d].high.trim()).not.toBe("");
      expect(IDENTITY_TAG_PHRASES[d].low.trim()).not.toBe("");
    }
  });

  it("says \"Sweet tooth\" for a sweet lean and uses US spelling (owner, 2026-12-19)", () => {
    expect(IDENTITY_TAG_PHRASES.sweet!.high).toBe("Sweet tooth");
    expect(IDENTITY_TAG_PHRASES.funky_ferment!.low).toBe("Clean flavors");
    for (const p of Object.values(IDENTITY_TAG_PHRASES)) expect(`${p!.high} ${p!.low}`).not.toMatch(/flavour/i);
  });

  it("never repeats a phrase", () => {
    const all = [...Object.values(IDENTITY_TAG_PHRASES).flatMap((p) => [p.high, p.low]), OPEN_TO_ANYTHING];
    expect(new Set(all.map((t) => t.toLowerCase())).size).toBe(all.length);
  });

  it("uses food-writer words, never model words (rule 7, AC-08-12 banned terms)", () => {
    const all = [...Object.values(IDENTITY_TAG_PHRASES).flatMap((p) => [p.high, p.low]), OPEN_TO_ANYTHING];
    for (const tag of all) {
      for (const term of BANNED_TERMS) {
        expect(tag.toLowerCase(), `${tag} contains "${term}"`).not.toMatch(term);
      }
      expect(tag.length).toBeLessThanOrEqual(24);
    }
  });
});

describe("identityTags", () => {
  it('returns "Open to anything" alone when no dimension stands out (AC-05-02)', () => {
    expect(identityTags(snapshot())).toEqual([OPEN_TO_ANYTHING]);
  });

  it("picks the phrase for the direction a dimension stands out in", () => {
    expect(identityTags(snapshot({ sour_citrus: { sweetSpot: 0.9 } }))).toEqual(["Bright & sour"]);
    expect(identityTags(snapshot({ chili_heat: { sweetSpot: 0.05 } }))).toEqual([IDENTITY_TAG_PHRASES.chili_heat.low]);
  });

  it("returns at most three tags, the most distinctive first", () => {
    const tags = identityTags(
      snapshot({
        sour_citrus: { sweetSpot: 0.85 },
        warm_earthy_spice: { sweetSpot: 0.99 },
        umami: { sweetSpot: 0.9 },
        chili_heat: { sweetSpot: 0.8 },
      }),
    );
    expect(tags).toHaveLength(MAX_IDENTITY_TAGS);
    expect(tags).toEqual(["Warm-spice devotee", IDENTITY_TAG_PHRASES.umami.high, "Bright & sour"]);
  });

  it("measures standing out against a reference (e.g. catalog averages) when given", () => {
    const profile = snapshot({ chili_heat: { sweetSpot: 0.45 } });
    expect(identityTags(profile)).toEqual([OPEN_TO_ANYTHING]);
    expect(identityTags(profile, { reference: { chili_heat: { mean: 0.15, sd: 0.15 } } })).toEqual([
      IDENTITY_TAG_PHRASES.chili_heat.high,
    ]);
  });

  it("never tags from an unweighted or coarse-only dimension", () => {
    const tags = identityTags(
      snapshot({ bitter: { sweetSpot: 1 }, serving_temp: { sweetSpot: 1 }, hardness: { sweetSpot: 1 }, elasticity: { sweetSpot: 0 } }),
    );
    expect(tags).toEqual([OPEN_TO_ANYTHING]);
    const unvalidated = snapshot({ sour_citrus: { sweetSpot: 0.95 } }, []);
    expect(identityTags(unvalidated)).toEqual([OPEN_TO_ANYTHING]);
  });

  it("is stable: the same snapshot always gives the same tags (AC-05-03)", () => {
    const profile = snapshot({ sour_citrus: { sweetSpot: 0.9 }, umami: { sweetSpot: 0.9 }, sweet: { sweetSpot: 0.1 } });
    const first = identityTags(profile);
    for (let i = 0; i < 20; i += 1) expect(identityTags(structuredClone(profile))).toEqual(first);
    // Equal scores tie-break in dimension order, never by chance.
    expect(first).toEqual([IDENTITY_TAG_PHRASES.sweet.low, "Bright & sour", IDENTITY_TAG_PHRASES.umami.high]);
  });
});
