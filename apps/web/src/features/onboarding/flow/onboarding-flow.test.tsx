// @vitest-environment jsdom
/**
 * Issue #54: the onboarding shell (DESIGN 6.2): step n of 5 with a progress bar (AC-01-01), Back keeps the answers
 * (AC-01-02), each Continue saves that step on the server (AC-01-03), a failed save keeps the answers (AC-01-22).
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ANSWERS, type FavouriteAnswer } from "./answers";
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
    finish: vi.fn(async () => ({ ok: true as const, reveal: { displayName: "Mei", tags: ["Bright & sour", "Deep umami"] } })),
    cards: vi.fn(async (favourites: readonly FavouriteAnswer[]) =>
      favourites.map((favourite, i) => ({
        favourite,
        name: `Dish ${i + 1}`,
        variantLabel: null,
        place: i === 0 ? { iso2: "XT", displayName: "Testland", flag: null } : null,
        tileHue: 0,
        words: [],
      })),
    ),
    complete: vi.fn(async () => ({ ok: true })),
    onFinished: vi.fn(),
    ...overrides,
  };
}

const progress = () => screen.getByRole("progressbar");
const continueButton = () => screen.getByRole("button", { name: "Continue" });
const skipButton = () => screen.getByRole("button", { name: "Skip for now" });
const SKIP_NOTE = "No home set, so we won't promise a taste of home. You can add one in My Taste.";

describe("OnboardingFlow", () => {
  it("shows step 1 of 5 with a progress bar, a title and no Back (AC-01-01, revised 2026-12-23)", () => {
    render(<OnboardingFlow initialStep={1} initialAnswers={DEFAULT_ANSWERS} actions={actions()} />);
    expect(progress().getAttribute("aria-label")).toBe("Step 1 of 5");
    // AC-01-01 (revised 2026-12-23), DESIGN 6.2: five steps; steps 1-4 fill 20/40/60/80 %, step 5 is the card stack.
    expect(progress().getAttribute("aria-valuenow")).toBe("20");
    expect(screen.getByRole("heading", { level: 1, name: "Where's home?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("the progress fill uses the label colour on the fill track, never Ube (DESIGN 5.12; #231)", () => {
    render(<OnboardingFlow initialStep={2} initialAnswers={DEFAULT_ANSWERS} actions={actions()} />);
    const track = progress();
    expect(track.className.split(/\s+/)).toContain("bg-fill");
    const fill = track.firstElementChild as HTMLElement;
    const classes = fill.className.split(/\s+/);
    expect(classes).toContain("bg-label");
    expect(classes).not.toContain("bg-tint");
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
    expect(progress().getAttribute("aria-label")).toBe("Step 3 of 5");
    expect(progress().getAttribute("aria-valuenow")).toBe("60"); // AC-01-01
    expect(screen.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeTruthy();
  });

  it("Continue saves only that step's answers, then shows the next step", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={1} initialAnswers={{ ...DEFAULT_ANSWERS, homes: ["TW"] }} actions={a} />);
    fireEvent.change(screen.getByRole("textbox", { name: "First name (optional)" }), { target: { value: "Mei" } });
    await act(async () => fireEvent.click(continueButton()));
    expect(a.save).toHaveBeenCalledWith({ step: 1, displayName: "Mei", homes: ["TW"] }, expect.any(Number));
    expect(progress().getAttribute("aria-label")).toBe("Step 2 of 5");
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
    expect(progress().getAttribute("aria-label")).toBe("Step 2 of 5");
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
    expect(progress().getAttribute("aria-label")).toBe("Step 1 of 5");
    expect((screen.getByRole("textbox", { name: "First name (optional)" }) as HTMLInputElement).value).toBe("Mei");
    expect(a.back).toHaveBeenCalledWith(2);
  });

  it("a failed save keeps the user on the step with the answers and says so (AC-01-22)", async () => {
    const a = actions({ save: vi.fn(async () => ({ ok: false as const, errorCode: "save_failed" as const })) });
    render(<OnboardingFlow initialStep={1} initialAnswers={DEFAULT_ANSWERS} actions={a} />);
    fireEvent.change(screen.getByRole("textbox", { name: "First name (optional)" }), { target: { value: "Mei" } });
    await act(async () => fireEvent.click(skipButton()));
    expect(screen.getByRole("alert").textContent).toBe("We couldn't save your answers. Try again.");
    expect(progress().getAttribute("aria-label")).toBe("Step 1 of 5");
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

  const THREE: FavouriteAnswer[] = [{ dishId: "D1" }, { dishId: "D2" }, { dishId: "D3" }];
  const atStep4 = { ...DEFAULT_ANSWERS, displayName: "Mei", favourites: THREE };
  const buildButton = () => screen.getByRole("button", { name: "Build my taste" });

  it("Build my taste saves step 4, builds the profile and shows the reveal (AC-01-20, AC-01-21)", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await act(async () => fireEvent.click(buildButton()));
    expect(a.save).toHaveBeenCalledWith({ step: 4, heat: "medium", numbing: "a_little" }, expect.any(Number));
    expect(a.finish).toHaveBeenCalled();
    expect(a.cards).toHaveBeenCalledWith(THREE);

    // The reveal: the title "Your starting dishes" (AC-01-21, the same with or without a name), the identity tags,
    // the three favourites and "Show my picks"; no Back, no
    // progress bar (pushed with no back, DESIGN 6.2).
    expect(screen.getByRole("heading", { level: 1, name: "Your starting dishes" })).toBeTruthy();
    const tags = screen.getByRole("list", { name: "Your taste" });
    expect(Array.from(tags.querySelectorAll("li")).map((li) => li.textContent)).toEqual(["Bright & sour", "Deep umami"]);
    const favourites = screen.getByRole("list", { name: "Your favorites" });
    expect(favourites.querySelectorAll("li")).toHaveLength(3);
    expect(favourites.textContent).toContain("Dish 1");
    expect(favourites.textContent).toContain("Testland");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(a.onFinished).not.toHaveBeenCalled();
    expect(a.complete).not.toHaveBeenCalled();
  });

  it("a flow without a reveal (the rating study) goes straight on after Build my taste (AC-11-30)", async () => {
    const a = actions({ finish: vi.fn(async () => ({ ok: true as const })), cards: undefined, complete: undefined });
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await act(async () => fireEvent.click(buildButton()));
    expect(a.finish).toHaveBeenCalled();
    expect(a.onFinished).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("list", { name: "Your taste" })).toBeNull();
  });

  it("the reveal title is the same without a name: no name and no \"you're a\" line (AC-01-08, AC-01-21)", async () => {
    const a = actions({ finish: vi.fn(async () => ({ ok: true as const, reveal: { displayName: null, tags: ["Open to anything"] } })) });
    render(<OnboardingFlow initialStep={4} initialAnswers={{ ...atStep4, displayName: "" }} actions={a} />);
    await act(async () => fireEvent.click(buildButton()));
    expect(screen.getByRole("heading", { level: 1, name: "Your starting dishes" })).toBeTruthy();
    expect(screen.queryByText(/you're a/i)).toBeNull();
  });

  it("while building, the button is busy and reads Building your taste… (no overlay, option A)", async () => {
    let release: (v: { ok: true; reveal: { displayName: null; tags: string[] } }) => void = () => {};
    const a = actions({ finish: vi.fn(() => new Promise<{ ok: true; reveal: { displayName: null; tags: string[] } }>((r) => (release = r))) });
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await act(async () => fireEvent.click(buildButton()));
    const busy = screen.getByRole("button", { name: "Building your taste…" });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    await act(async () => release({ ok: true, reveal: { displayName: null, tags: [] } }));
    expect(screen.getByRole("heading", { level: 1, name: "Your starting dishes" })).toBeTruthy();
  });

  it("Show my picks finishes onboarding, then goes to Today (AC-01-23)", async () => {
    const a = actions();
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await act(async () => fireEvent.click(buildButton()));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show my picks" })));
    expect(a.complete).toHaveBeenCalledTimes(1);
    expect(a.onFinished).toHaveBeenCalledTimes(1);
  });

  it("a failed Show my picks stays on the reveal and says so", async () => {
    const a = actions({ complete: vi.fn(async () => ({ ok: false })) });
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await act(async () => fireEvent.click(buildButton()));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show my picks" })));
    expect(screen.getByRole("alert").textContent).toBe("We couldn't save your answers. Try again.");
    expect(screen.getByRole("heading", { level: 1, name: "Your starting dishes" })).toBeTruthy();
    expect(a.onFinished).not.toHaveBeenCalled();
  });

  it.each([
    ["the profile build fails", { finish: vi.fn(async () => ({ ok: false as const })) }],
    ["the build throws (network)", { finish: vi.fn(async () => Promise.reject(new Error("offline"))) }],
    ["the favourite rows fail", { cards: vi.fn(async () => Promise.reject(new Error("503"))) }],
  ])("when %s: no reveal, the error with Try again, answers kept; Try again retries (AC-01-22)", async (_, broken) => {
    const a = actions(broken as Partial<OnboardingFlowActions>);
    render(<OnboardingFlow initialStep={4} initialAnswers={{ ...atStep4, heat: "hot" }} actions={a} />);
    await act(async () => fireEvent.click(buildButton()));
    expect(screen.getByRole("alert").textContent).toBe("We couldn't save your answers. Try again.");
    expect(screen.queryByRole("heading", { level: 1, name: "Your starting dishes" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Hot" }).getAttribute("aria-checked")).toBe("true");
    expect(a.onFinished).not.toHaveBeenCalled();

    // Try again (the primary button) saves step 4 again with the same answers and builds again.
    const fixed = actions();
    Object.assign(a, { finish: fixed.finish, cards: fixed.cards });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(a.save).toHaveBeenLastCalledWith({ step: 4, heat: "hot", numbing: "a_little" }, expect.any(Number));
    expect(screen.getByRole("heading", { level: 1, name: "Your starting dishes" })).toBeTruthy();
  });
});
