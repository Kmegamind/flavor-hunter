// @vitest-environment jsdom
/**
 * Issue #54: the onboarding shell (DESIGN 6.2): step n of 4 with a progress bar (AC-01-01), Back keeps the answers
 * (AC-01-02), each Continue saves that step on the server (AC-01-03), a failed save keeps the answers (AC-01-22).
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ANSWERS } from "./answers";
import { OnboardingFlow, type OnboardingFlowActions } from "./onboarding-flow";
import { STEPS } from "./steps";

// Step 1's place list asks GET /api/search/places (issue #55); here every request answers with no places.
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ query: "", results: [] })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function actions(overrides: Partial<OnboardingFlowActions> = {}): OnboardingFlowActions {
  return {
    save: vi.fn(async (input) => ({ ok: true as const, step: Math.min(input.step + 1, 4) as 2 | 3 | 4 })),
    back: vi.fn(async () => {}),
    finish: vi.fn(async () => ({ ok: true as const })),
    onFinished: vi.fn(),
    ...overrides,
  };
}

const progress = () => screen.getByRole("progressbar");
const continueButton = () => screen.getByRole("button", { name: "Continue" });
const skipButton = () => screen.getByRole("button", { name: "Skip for now" });
const SKIP_NOTE = "No home set, so we won't promise a taste of home. You can add one in My Taste.";

describe("OnboardingFlow", () => {
  it("shows step 1 of 4 with a progress bar, a title and no Back (AC-01-01)", () => {
    render(<OnboardingFlow initialStep={1} initialAnswers={DEFAULT_ANSWERS} actions={actions()} />);
    expect(progress().getAttribute("aria-label")).toBe("Step 1 of 4");
    expect(progress().getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByRole("heading", { level: 1, name: "Where's home?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("takes another set of step definitions (the rating study reuses the steps, AC-11-30)", () => {
    const steps = { ...STEPS, 3: { ...STEPS[3], title: "Study rules", primaryLabel: "Next" } };
    render(<OnboardingFlow initialStep={3} initialAnswers={DEFAULT_ANSWERS} actions={actions()} steps={steps} />);
    expect(screen.getByRole("heading", { level: 1, name: "Study rules" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
  });

  it("resumes at the step it is given, with its answers (AC-01-03)", () => {
    render(
      <OnboardingFlow initialStep={3} initialAnswers={{ ...DEFAULT_ANSWERS, displayName: "Mei" }} actions={actions()} />,
    );
    expect(progress().getAttribute("aria-label")).toBe("Step 3 of 4");
    expect(screen.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeTruthy();
  });

  it("Continue saves only that step's answers, then shows the next step", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={1} initialAnswers={{ ...DEFAULT_ANSWERS, homes: ["TW"] }} actions={a} />);
    fireEvent.change(screen.getByRole("textbox", { name: "First name (optional)" }), { target: { value: "Mei" } });
    await act(async () => fireEvent.click(continueButton()));
    expect(a.save).toHaveBeenCalledWith({ step: 1, displayName: "Mei", homes: ["TW"] }, expect.any(Number));
    expect(progress().getAttribute("aria-label")).toBe("Step 2 of 4");
    expect(screen.getByRole("heading", { level: 1, name: "Your top 3 dishes" })).toBeTruthy();
    expect(screen.queryByText(SKIP_NOTE)).toBeNull();
  });

  it("step 1 without a place: Continue is disabled; Skip for now saves the name and shows the note on step 2 (AC-01-09)", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={1} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    expect(continueButton().getAttribute("aria-disabled")).toBe("true");
    await act(async () => fireEvent.click(continueButton()));
    expect(a.save).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "First name (optional)" }), { target: { value: "Mei" } });
    await act(async () => fireEvent.click(skipButton()));
    expect(a.save).toHaveBeenCalledWith({ step: 1, displayName: "Mei", homes: [] }, expect.any(Number));
    expect(progress().getAttribute("aria-label")).toBe("Step 2 of 4");
    expect(screen.getByRole("status").textContent).toBe(SKIP_NOTE);

    // The note belongs to that arrival only; Back clears it.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back" })));
    expect(screen.queryByText(SKIP_NOTE)).toBeNull();
  });

  it("Skip for now is not offered once a place is chosen, nor on later steps", () => {
    render(<OnboardingFlow initialStep={1} initialAnswers={{ ...DEFAULT_ANSWERS, homes: ["TW"] }} actions={actions()} />);
    expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();
    expect(continueButton().getAttribute("aria-disabled")).toBeNull();
    cleanup();
    render(<OnboardingFlow initialStep={2} initialAnswers={DEFAULT_ANSWERS} actions={actions()} />);
    expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();
  });

  it("Back shows the previous step with the earlier answers kept and tells the server (AC-01-02)", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={1} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    fireEvent.change(screen.getByRole("textbox", { name: "First name (optional)" }), { target: { value: "Mei" } });
    await act(async () => fireEvent.click(skipButton()));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back" })));
    expect(progress().getAttribute("aria-label")).toBe("Step 1 of 4");
    expect((screen.getByRole("textbox", { name: "First name (optional)" }) as HTMLInputElement).value).toBe("Mei");
    expect(a.back).toHaveBeenCalledWith(2);
  });

  it("a failed save keeps the user on the step with the answers and says so (AC-01-22)", async () => {
    const a = actions({ save: vi.fn(async () => ({ ok: false as const, errorCode: "save_failed" as const })) });
    render(<OnboardingFlow initialStep={1} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    fireEvent.change(screen.getByRole("textbox", { name: "First name (optional)" }), { target: { value: "Mei" } });
    await act(async () => fireEvent.click(skipButton()));
    expect(screen.getByRole("alert").textContent).toBe("We couldn't save your answers. Try again.");
    expect(progress().getAttribute("aria-label")).toBe("Step 1 of 4");
    expect((screen.getByRole("textbox", { name: "First name (optional)" }) as HTMLInputElement).value).toBe("Mei");
  });

  it("a network error counts as a failed save", async () => {
    const a = actions({
      save: vi.fn(async () => {
        throw new Error("offline");
      }),
    });
    render(<OnboardingFlow initialStep={3} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    await act(async () => fireEvent.click(continueButton()));
    expect(screen.getByRole("alert").textContent).toBe("We couldn't save your answers. Try again.");
  });

  it("step 2's Continue stays disabled until three favourites are chosen (AC-01-15, issue #56)", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={2} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    expect(continueButton().getAttribute("aria-disabled")).toBe("true");
    await act(async () => fireEvent.click(continueButton()));
    expect(a.save).not.toHaveBeenCalled();
    cleanup();
    const three = [{ dishId: "D1" }, { dishId: "D2" }, { customDishId: "6f1c2a52-8a7b-4c35-9d0e-6d8a3a1b2c3d" }];
    render(<OnboardingFlow initialStep={2} initialAnswers={{ ...DEFAULT_ANSWERS, favourites: three }} actions={a} />);
    expect(continueButton().getAttribute("aria-disabled")).toBeNull();
  });

  it("step 4's button reads Build my taste; it saves step 4, finishes and leaves (AC-01-20)", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={4} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Build my taste" })));
    expect(a.save).toHaveBeenCalledWith({ step: 4, heat: "medium", numbing: "a_little" }, expect.any(Number));
    await waitFor(() => expect(a.finish).toHaveBeenCalled());
    expect(a.onFinished).toHaveBeenCalled();
  });

  it("a failed finish keeps step 4 and shows the error (AC-01-22)", async () => {
    const a = actions({ finish: vi.fn(async () => ({ ok: false as const })) });
    render(<OnboardingFlow initialStep={4} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Build my taste" })));
    expect(screen.getByRole("alert").textContent).toBe("We couldn't save your answers. Try again.");
    expect(a.onFinished).not.toHaveBeenCalled();
  });
});
