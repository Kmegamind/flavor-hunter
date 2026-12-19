/**
 * Issue #78 (AC-11-30): the rater's onboarding answers, saved one step at a time with the onboarding flow's own
 * input checks, resumed at the same step, and turned into the rules the eligibility entry point applies.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { DEFAULT_ANSWERS } from "../../features/onboarding/flow/answers";
import {
  backStudyStep,
  finishStudyOnboarding,
  loadStudyOnboarding,
  saveStudyStep,
  studyRules,
  type StudyProfile,
  type StudyProfileStore,
} from "./profile";

const STUDY = "6f1c2a4e-8b3d-4c5e-9a7f-0123456789ab";

function memoryProfiles(initial: Partial<StudyProfile> | null = null) {
  let row: StudyProfile | null = initial ? { ...emptyProfile(), ...initial } : null;
  const store: StudyProfileStore = {
    async read(studyId) {
      return studyId === STUDY ? row : null;
    },
    async save(studyId, patch) {
      if (studyId !== STUDY) throw new Error("wrong study id");
      row = { ...(row ?? emptyProfile()), ...patch };
    },
    async markCompleted() {
      if (!row || row.completedAt) return false;
      row = { ...row, completedAt: "2026-12-19T10:00:00.000Z" };
      return true;
    },
  };
  return { store, get: () => row };
}

function emptyProfile(): StudyProfile {
  return {
    consentAt: "2026-12-19T09:50:00.000Z",
    onboardingStep: 1,
    homes: [],
    favourites: [],
    rules: [],
    skipTerms: [],
    heat: null,
    numbing: null,
    onboardingDoneAt: null,
    sample: null,
    sampleSeed: null,
    completedAt: null,
  };
}

describe("loadStudyOnboarding (AC-11-30)", () => {
  it("starts a new rater at step 1 with the onboarding defaults", async () => {
    const { store } = memoryProfiles();
    expect(await loadStudyOnboarding(store, STUDY)).toEqual({ done: false, step: 1, answers: DEFAULT_ANSWERS });
  });

  it("resumes at the saved step with the saved answers", async () => {
    const { store } = memoryProfiles({ onboardingStep: 3, homes: ["JP"], favourites: ["A", "B", "C"], rules: ["vegan"] });
    const state = await loadStudyOnboarding(store, STUDY);
    expect(state.step).toBe(3);
    expect(state.answers).toMatchObject({
      homes: ["JP"],
      favourites: [{ dishId: "A" }, { dishId: "B" }, { dishId: "C" }],
      rules: ["vegan"],
      displayName: "",
    });
  });

  it("is done once the heat step was saved and onboarding finished", async () => {
    const { store } = memoryProfiles({ onboardingStep: 4, heat: "mild", numbing: "no_numbing", onboardingDoneAt: "x" });
    expect((await loadStudyOnboarding(store, STUDY)).done).toBe(true);
  });
});

describe("saveStudyStep (AC-11-30)", () => {
  it("saves each step's answers and moves the resume point on", async () => {
    const { store, get } = memoryProfiles();
    expect(await saveStudyStep(store, STUDY, { step: 1, displayName: null, homes: ["JP", "NL"] })).toEqual({
      ok: true,
      step: 2,
    });
    expect(await saveStudyStep(store, STUDY, { step: 2, favourites: [{ dishId: "A" }, { dishId: "B" }, { dishId: "C" }] }))
      .toEqual({ ok: true, step: 3 });
    expect(await saveStudyStep(store, STUDY, { step: 3, rules: ["vegan"], skipTerms: ["  Cilantro "] })).toEqual({
      ok: true,
      step: 4,
    });
    expect(await saveStudyStep(store, STUDY, { step: 4, heat: "hot", numbing: "a_little" })).toEqual({ ok: true, step: 4 });
    expect(get()).toMatchObject({
      homes: ["JP", "NL"],
      favourites: ["A", "B", "C"],
      rules: ["vegan"],
      skipTerms: ["cilantro"],
      heat: "hot",
      numbing: "a_little",
      onboardingStep: 4,
    });
  });

  it("never stores a name: the study collects no name (consent screen)", async () => {
    const { store, get } = memoryProfiles();
    await saveStudyStep(store, STUDY, { step: 1, displayName: "Ana", homes: [] });
    expect(JSON.stringify(get())).not.toContain("Ana");
  });

  it.each([
    ["not an object", 7],
    ["an unknown rule", { step: 3, rules: ["no_onions"], skipTerms: [] }],
    ["four favourites", { step: 2, favourites: [{ dishId: "A" }, { dishId: "B" }, { dishId: "C" }, { dishId: "D" }] }],
    ["a custom dish (raters have no account to keep one)", { step: 2, favourites: [{ customDishId: STUDY }] }],
    ["a bad place code", { step: 1, displayName: null, homes: ["japan"] }],
    ["a bad skip term", { step: 3, rules: [], skipTerms: ["<script>"] }],
  ])("refuses %s and saves nothing", async (_what, input) => {
    const { store, get } = memoryProfiles();
    expect(await saveStudyStep(store, STUDY, input)).toEqual({ ok: false, errorCode: "invalid_input" });
    expect(get()).toBeNull();
  });

  it("refuses changes once onboarding is finished", async () => {
    const { store } = memoryProfiles({ onboardingDoneAt: "x", heat: "mild", numbing: "no_numbing" });
    expect(await saveStudyStep(store, STUDY, { step: 3, rules: [], skipTerms: [] })).toEqual({
      ok: false,
      errorCode: "already_completed",
    });
  });
});

describe("backStudyStep and finishStudyOnboarding", () => {
  it("Back moves the resume point one step back", async () => {
    const { store, get } = memoryProfiles({ onboardingStep: 3 });
    await backStudyStep(store, STUDY, 3);
    expect(get()?.onboardingStep).toBe(2);
  });

  it("finishing needs the heat step saved", async () => {
    const { store, get } = memoryProfiles({ onboardingStep: 4 });
    expect(await finishStudyOnboarding(store, STUDY)).toBe(false);
    await saveStudyStep(store, STUDY, { step: 4, heat: "mild", numbing: "no_numbing" });
    expect(await finishStudyOnboarding(store, STUDY)).toBe(true);
    expect(get()?.onboardingDoneAt).not.toBeNull();
  });
});

describe("studyRules", () => {
  it("passes the rater's rules, skip terms and heat to the eligibility check", () => {
    const profile = { ...emptyProfile(), rules: ["vegan" as const], skipTerms: ["cilantro"], heat: "mild" as const, numbing: "a_little" as const };
    expect(studyRules(profile)).toEqual({
      dietary: ["vegan"],
      heat: "mild",
      numbing: "a_little",
      skipTerms: ["cilantro"],
      notForMe: [],
    });
  });

  it("reads no heat answer as the strictest heat (fails closed)", () => {
    expect(studyRules(emptyProfile())).toMatchObject({ heat: "not_spicy", numbing: "no_numbing" });
  });
});
