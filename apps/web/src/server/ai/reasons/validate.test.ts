// Generated reason checks (#83): docs/features/08-ai.md AC-08-11, AC-08-12, AC-08-13; 02-today.md AC-02-19.
// Each check has a test that fails when the check is removed.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { BANNED_REASON_TERMS, MAX_REASON_WORDS, validateReason } from "./validate";

const GOOD = "Crisp pork belly with a glossy soy glaze. It sits close to the Fav dish you picked as a favourite.";
const LINK = "Fav dish";

describe("validateReason", () => {
  it("accepts 2-3 sentences that lead with the food and name the link", () => {
    expect(validateReason(GOOD, { link: LINK })).toBe("ok");
    expect(validateReason(`${GOOD} Eat it hot.`, { link: LINK })).toBe("ok");
  });

  it.each([
    "score",
    "percent",
    "percentage",
    "%",
    "algorithm",
    "AI",
    "model",
    "vector",
    "match rate",
    "exotic",
    "strange",
    "weird",
    "bizarre",
    "surprisingly",
    "acquired taste",
  ])("discards a reason containing the banned term %j (AC-08-12, AC-02-19)", (term) => {
    const text = `Crisp pork belly with a ${term} twist. It sits close to the Fav dish you picked.`;
    expect(validateReason(text, { link: LINK })).toBe("banned_term");
  });

  it("lists exactly the AC-08-12 terms", () => {
    expect(BANNED_REASON_TERMS.length).toBe(14);
  });

  it("matches banned terms in any case, but not inside other words", () => {
    expect(validateReason("Crisp pork belly, WEIRDLY good. It sits close to the Fav dish.", { link: LINK })).toBe("banned_term");
    expect(validateReason("Crisp pork belly with braised greens. It sits close to the Fav dish you pair with plain rice.", { link: LINK })).toBe("ok");
  });

  it("discards one sentence and more than three (AC-08-11)", () => {
    expect(validateReason("Crisp pork belly close to the Fav dish.", { link: LINK })).toBe("invalid");
    expect(validateReason(`${GOOD} Eat it hot. Add rice.`, { link: LINK })).toBe("invalid");
  });

  it(`discards more than ${MAX_REASON_WORDS} words (AC-08-11, AC-08-12)`, () => {
    const long = `Crisp pork belly ${"and more pork ".repeat(14)}. It sits close to the Fav dish.`;
    expect(long.split(/\s+/).filter(Boolean).length).toBeGreaterThan(MAX_REASON_WORDS);
    expect(validateReason(long, { link: LINK })).toBe("invalid");
    const fits = `Crisp pork belly ${"and pork ".repeat(10)}. It sits close to the Fav dish.`;
    expect(fits.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(MAX_REASON_WORDS);
    expect(validateReason(fits, { link: LINK })).toBe("ok");
  });

  it("discards a reason that leads with the user or the picking instead of the food (AC-08-11)", () => {
    for (const lead of ["You will love this.", "We picked this for you.", "Picked because it fits.", "Because you like pork."]) {
      expect(validateReason(`${lead} It sits close to the Fav dish.`, { link: LINK }), lead).toBe("invalid");
    }
  });

  it("discards a reason that does not mention the supplied link (AC-08-11)", () => {
    expect(validateReason("Crisp pork belly with soy. It is a weeknight classic.", { link: LINK })).toBe("invalid");
  });

  it("with no supported link, requires the still-learning line and refuses claimed links (AC-08-13)", () => {
    expect(validateReason("Crisp pork belly with soy. We're still learning your taste.", { link: null })).toBe("ok");
    expect(validateReason("Crisp pork belly with soy. It is a weeknight classic.", { link: null })).toBe("invalid");
    expect(
      validateReason("Crisp pork belly, like the food you love. We're still learning your taste.", { link: null }),
    ).toBe("invalid");
    expect(
      validateReason("Crisp pork belly, close to your favorite. We're still learning your taste.", { link: null }),
    ).toBe("invalid");
  });

  it("discards empty text", () => {
    expect(validateReason("   ", { link: null })).toBe("invalid");
  });
});
