// "Why this" template reasons (#83): docs/features/02-today.md AC-02-18, AC-02-19; 08-ai.md AC-08-13.
import { describe, expect, it } from "vitest";

import { snapshot } from "../bands/test-fixtures";
import { makeDish } from "../eligibility/test-fixtures";
import { flavour } from "../profile/test-fixtures";
import type { TasteHistory } from "../today/tags";
import { FLAVOR_WORDS, TEXTURE_WORDS, reasonFacts, reasonLink, templateReason, type ReasonInput } from "./why-this";
import { BANNED_TERMS } from "./wording";

const EMPTY_HISTORY: TasteHistory = { homes: [], eaten: [], loved: [], liked: [] };

function input(overrides: Partial<ReasonInput> = {}): ReasonInput {
  return { profile: null, history: EMPTY_HISTORY, favourites: [], afterFirstBatch: false, ...overrides };
}

const crispPork = makeDish({
  dishId: "T-1/ref",
  conceptId: "T-1",
  canonicalName: "Crisp pork",
  countryCode: "XT",
  region: "Test Region",
  flavour: flavour({ fracturability: 0.9, umami: 0.8, chili_heat: 0.1 }, 0.3),
  flavourGrammar: {
    base: [{ ingredient: "Soy sauce", prominence: 0.4, drives: ["umami"] }],
    body: [
      { ingredient: "Rice", prominence: 0.3, drives: [] },
      { ingredient: "Pork belly", prominence: 0.9, drives: ["richness"] },
    ],
    accent: [],
  },
});

const seasoned = { history: { ...EMPTY_HISTORY, eaten: [makeDish({ dishId: "OTHER/ref" })] }, afterFirstBatch: true };

describe("reasonFacts", () => {
  it("names the dish's strongest texture and its most prominent main ingredient", () => {
    const facts = reasonFacts(crispPork, input());
    expect(facts.texture).toBe("crisp");
    expect(facts.ingredient).toBe("pork belly");
  });

  it("leaves the texture out when no texture is clearly strong", () => {
    const plain = makeDish({ flavour: flavour({}, 0.5) });
    expect(reasonFacts(plain, input()).texture).toBeNull();
  });

  it("names a flavor the user leans toward and the dish carries, for a user with signals beyond onboarding", () => {
    const profile = snapshot({ umami: { sweetSpot: 0.85 } });
    const facts = reasonFacts(crispPork, input({ profile, ...seasoned }));
    expect(facts.stillLearning).toBe(false);
    expect(facts.flavor).toBe(FLAVOR_WORDS.umami);
  });

  it("claims no flavor the dish does not carry", () => {
    const profile = snapshot({ chili_heat: { sweetSpot: 0.9 } });
    expect(reasonFacts(crispPork, input({ profile, ...seasoned })).flavor).toBeNull();
  });

  it("uses only validated (weighted) dimensions for the lean", () => {
    const profile = snapshot({ umami: { sweetSpot: 0.85 } }, ["sweet"]);
    expect(reasonFacts(crispPork, input({ profile, ...seasoned })).flavor).toBeNull();
  });

  it("marks a user with nothing beyond onboarding as still learning (AC-08-13)", () => {
    const fav = makeDish({ dishId: "FAV/ref" });
    const profile = snapshot({ umami: { sweetSpot: 0.85 } });
    const facts = reasonFacts(crispPork, input({ profile, favourites: ["FAV/ref"], history: { ...EMPTY_HISTORY, loved: [fav] } }));
    expect(facts.stillLearning).toBe(true);
    expect(facts.flavor).toBeNull();
  });

  it("a user who ate something, liked something, loved a non-favourite or applied a Swipe batch is past onboarding", () => {
    const d = makeDish({ dishId: "X/ref" });
    expect(reasonFacts(crispPork, input({ history: { ...EMPTY_HISTORY, eaten: [d] } })).stillLearning).toBe(false);
    expect(reasonFacts(crispPork, input({ history: { ...EMPTY_HISTORY, liked: [d] } })).stillLearning).toBe(false);
    expect(reasonFacts(crispPork, input({ history: { ...EMPTY_HISTORY, loved: [d] } })).stillLearning).toBe(false);
    expect(reasonFacts(crispPork, input({ afterFirstBatch: true })).stillLearning).toBe(false);
  });
});

describe("templateReason (AC-02-18)", () => {
  it("follows '{texture/technique} from {place}. Picked because you like {flavor}.'", () => {
    const text = templateReason({ texture: "crisp", ingredient: "pork belly", flavor: "deep savory flavors", stillLearning: false }, "Testland");
    expect(text).toBe("Crisp pork belly from Testland. Picked because you like deep savory flavors.");
  });

  it("says 'We're still learning your taste' when there is no supported lean (AC-02-19, AC-08-13)", () => {
    expect(templateReason({ texture: null, ingredient: "rice", flavor: null, stillLearning: false }, "Testland")).toBe(
      "Rice from Testland. We're still learning your taste.",
    );
    expect(templateReason({ texture: "springy", ingredient: null, flavor: "chili heat", stillLearning: true }, "Testland")).toBe(
      "Something springy from Testland. We're still learning your taste.",
    );
    expect(templateReason({ texture: null, ingredient: null, flavor: null, stillLearning: true }, "Testland")).toBe(
      "A dish from Testland. We're still learning your taste.",
    );
  });

  it("never uses a banned term in any word list or combination (AC-02-19, rule 7)", () => {
    const flavors = [null, ...Object.values(FLAVOR_WORDS)];
    const textures = [null, ...Object.values(TEXTURE_WORDS)];
    for (const flavor of flavors) {
      for (const texture of textures) {
        for (const stillLearning of [true, false]) {
          const text = templateReason({ texture, ingredient: "rice", flavor, stillLearning }, "Testland");
          for (const term of BANNED_TERMS) expect(text.toLowerCase(), `${text} has ${term}`).not.toMatch(term);
        }
      }
    }
  });

  it("uses US spelling (owner, 2026-12-19)", () => {
    for (const w of Object.values(FLAVOR_WORDS)) expect(w).not.toMatch(/flavour|savour/i);
  });
});

describe("reasonLink (AC-08-11, AC-08-13)", () => {
  it("prefers the dish itself when the user loved it", () => {
    const history = { ...EMPTY_HISTORY, loved: [crispPork] };
    expect(reasonLink(crispPork, input({ history }))).toEqual({ kind: "loved", dishName: "Crisp pork" });
  });

  it("then home, when the dish comes from one of the user's homes", () => {
    const history = { ...EMPTY_HISTORY, homes: [{ countryCode: "XT", cuisineRegion: null }] };
    expect(reasonLink(crispPork, input({ history }))).toEqual({ kind: "home", countryCode: "XT" });
  });

  it("then a favourite or loved dish from the same cuisine region", () => {
    const fav = makeDish({ dishId: "FAV/ref", canonicalName: "Fav dish", region: "Test Region" });
    const history = { ...EMPTY_HISTORY, loved: [fav] };
    expect(reasonLink(crispPork, input({ history, favourites: ["FAV/ref"] }))).toEqual({ kind: "favourite", dishName: "Fav dish" });
    expect(reasonLink(crispPork, input({ history }))).toEqual({ kind: "loved", dishName: "Fav dish" });
  });

  it("then a flavor lean, but never for a user still learning", () => {
    const profile = snapshot({ umami: { sweetSpot: 0.85 } });
    expect(reasonLink(crispPork, input({ profile, ...seasoned }))).toEqual({ kind: "flavor", flavor: FLAVOR_WORDS.umami });
    expect(reasonLink(crispPork, input({ profile }))).toBeNull();
  });
});
