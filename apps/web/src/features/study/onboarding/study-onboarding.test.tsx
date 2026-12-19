// @vitest-environment jsdom
/**
 * Issue #78 (AC-11-30): the rating study asks the onboarding questions with the same components as 01: same steps
 * and titles, no first name, searches through the study's routes, and the last step opens the rating step.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ANSWERS } from "../../onboarding/flow/answers";
import { OnboardingFlow, type OnboardingFlowActions } from "../../onboarding/flow/onboarding-flow";
import { STEPS } from "../../onboarding/flow/steps";
import { STUDY_STEPS } from "./study-onboarding";

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => Response.json({ query: "", results: [{ iso2: "JP", displayName: "Japan", flag: null }] }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function actions(): OnboardingFlowActions {
  return {
    save: vi.fn(async (input) => ({ ok: true as const, step: Math.min(input.step + 1, 4) as 2 | 3 | 4 })),
    back: vi.fn(async () => {}),
    finish: vi.fn(async () => ({ ok: true as const })),
    onFinished: vi.fn(),
  };
}

describe("study onboarding steps (AC-11-30)", () => {
  it("asks the same four questions as onboarding", () => {
    for (const step of [1, 2, 3, 4] as const) expect(STUDY_STEPS[step].title).toBe(STEPS[step].title);
    expect(STUDY_STEPS[3].Body).toBe(STEPS[3].Body);
    expect(STUDY_STEPS[4].Body).toBe(STEPS[4].Body);
  });

  it("step 1 asks no name and searches places through the study's route", async () => {
    render(<OnboardingFlow initialStep={1} initialAnswers={DEFAULT_ANSWERS} actions={actions()} steps={STUDY_STEPS} />);
    expect(await screen.findByRole("checkbox", { name: "Japan" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "First name (optional)" })).toBeNull();
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^\/study\/api\/search\/places\?q=/);
  });

  it("the last step's button starts the rating and finishes the questions", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={4} initialAnswers={DEFAULT_ANSWERS} actions={a} steps={STUDY_STEPS} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start rating" })));
    expect(a.save).toHaveBeenCalledWith({ step: 4, heat: "medium", numbing: "a_little" }, expect.any(Number));
    expect(a.finish).toHaveBeenCalled();
    expect(a.onFinished).toHaveBeenCalled();
  });
});
