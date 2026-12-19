// @vitest-environment jsdom
/**
 * Issue #57: onboarding steps 3 and 4 in the flow shell. Step 3 saves exactly the selected rules and skip tokens
 * (AC-01-17, AC-01-18 [safety]); selecting none is valid. Step 4 saves heat and numbing, Medium and A little by
 * default, behind "Build my taste" (AC-01-20).
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ANSWERS } from "../flow/answers";
import { OnboardingFlow, type OnboardingFlowActions } from "../flow/onboarding-flow";

afterEach(cleanup);

function actions(): OnboardingFlowActions {
  return {
    save: vi.fn(async (input) => ({ ok: true as const, step: Math.min(input.step + 1, 4) as 2 | 3 | 4 })),
    back: vi.fn(async () => {}),
    finish: vi.fn(async () => ({ ok: true as const, reveal: { displayName: null, tags: [] } })),
    cards: vi.fn(async () => []),
    complete: vi.fn(async () => ({ ok: true })),
    onFinished: vi.fn(),
  };
}

const rule = (name: string) => screen.getByRole("checkbox", { name: new RegExp(`^${name}`) });

describe("onboarding step 3: Anything you can't eat?", () => {
  it("with nothing selected, Continue is enabled and saves no rules and no skips", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={3} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    expect(screen.getByText("Choosing none is fine.")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await act(async () => fireEvent.click(button));
    expect(a.save).toHaveBeenCalledWith({ step: 3, rules: [], skipTerms: [] }, expect.any(Number));
  });

  it("saves exactly the selected rules (Vegan alone stays Vegan) and the skip tokens", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={3} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    fireEvent.click(rule("Vegan"));
    fireEvent.click(rule("Sesame"));
    fireEvent.click(rule("Halal"));
    fireEvent.click(rule("Halal"));
    const skip = screen.getByRole("textbox", { name: "Skip ingredients" });
    fireEvent.change(skip, { target: { value: "Cilantro" } });
    fireEvent.keyDown(skip, { key: "Enter" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(a.save).toHaveBeenCalledWith(
      { step: 3, rules: ["vegan", "sesame_free"], skipTerms: ["cilantro"] },
      expect.any(Number),
    );
  });

  it("shows the saved rules and skips again on resume", () => {
    render(
      <OnboardingFlow
        initialStep={3}
        initialAnswers={{ ...DEFAULT_ANSWERS, rules: ["pork_free"], skipTerms: ["olives"] }}
        actions={actions()}
      />,
    );
    expect(rule("No pork").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Remove olives" })).toBeTruthy();
  });
});

describe("onboarding step 4: How do you handle heat?", () => {
  it("preselects Medium and A little and saves them with Build my taste (AC-01-20)", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={4} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    expect(screen.getByRole("radio", { name: "Medium" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "A little" }).getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Build my taste" })));
    expect(a.save).toHaveBeenCalledWith({ step: 4, heat: "medium", numbing: "a_little" }, expect.any(Number));
  });

  it("saves the user's own choice", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={4} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    fireEvent.click(screen.getByRole("radio", { name: "Not spicy" }));
    fireEvent.click(screen.getByRole("radio", { name: "No numbing" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Build my taste" })));
    expect(a.save).toHaveBeenCalledWith({ step: 4, heat: "not_spicy", numbing: "no_numbing" }, expect.any(Number));
  });
});
