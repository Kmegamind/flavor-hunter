/**
 * Issue #54: what each onboarding step sends to the server (AC-01-03: answers are saved per step).
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_ANSWERS, STEP_COUNT, clampStep, stepInput, wasSkipped, type OnboardingAnswers } from "./answers";

const answers: OnboardingAnswers = {
  ...DEFAULT_ANSWERS,
  displayName: "  Mei ",
  homes: ["TW", "JP"],
  favourites: [{ dishId: "EA-JP-044/ref" }],
  rules: ["peanut_free"],
  skipTerms: ["cilantro"],
  heat: "hot",
  numbing: "no_numbing",
};

describe("defaults (AC-01-20)", () => {
  it("starts with no answers, heat Medium and numbing A little", () => {
    expect(DEFAULT_ANSWERS).toEqual({
      displayName: "",
      homes: [],
      favourites: [],
      rules: [],
      skipTerms: [],
      heat: "medium",
      numbing: "a_little",
    });
    expect(STEP_COUNT).toBe(4);
  });
});

describe("stepInput", () => {
  it("sends only the answers of that step", () => {
    expect(stepInput(1, answers)).toEqual({ step: 1, displayName: "Mei", homes: ["TW", "JP"] });
    expect(stepInput(2, answers)).toEqual({ step: 2, favourites: [{ dishId: "EA-JP-044/ref" }] });
    expect(stepInput(3, answers)).toEqual({ step: 3, rules: ["peanut_free"], skipTerms: ["cilantro"] });
    expect(stepInput(4, answers)).toEqual({ step: 4, heat: "hot", numbing: "no_numbing" });
  });

  it("sends an empty first name as no name (AC-01-08)", () => {
    expect(stepInput(1, { ...answers, displayName: "   " })).toEqual({ step: 1, displayName: null, homes: ["TW", "JP"] });
  });
});

describe("wasSkipped", () => {
  it("is true only for step 1 without a home (Skip for now, AC-01-09)", () => {
    expect(wasSkipped({ step: 1, displayName: null, homes: [] })).toBe(true);
    expect(wasSkipped({ step: 1, displayName: null, homes: ["TW"] })).toBe(false);
    expect(wasSkipped({ step: 3, rules: [], skipTerms: [] })).toBe(false);
  });
});

describe("clampStep", () => {
  it("keeps a stored step inside 1-4", () => {
    expect(clampStep(1)).toBe(1);
    expect(clampStep(3)).toBe(3);
    expect(clampStep(9)).toBe(4);
    expect(clampStep(0)).toBe(1);
    expect(clampStep(Number.NaN)).toBe(1);
  });
});
