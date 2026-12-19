// @vitest-environment jsdom
/**
 * Swipe states (issue #74; docs/features/03-swipe.md AC-03-20, AC-03-21; docs/features/07-dietary-safety.md AC-07-16).
 */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SwipeOutOfCards, SwipeRulesEmpty, SwipeTip } from "./swipe-states";
import { TIP_SEEN_KEY, useSwipeTip } from "./tip";

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

describe("SwipeOutOfCards (AC-03-20)", () => {
  it("says there is nothing left today and goes back to Today", () => {
    const onBack = vi.fn();
    render(<SwipeOutOfCards onBack={onBack} />);
    expect(screen.getByText("You've seen everything for now.")).toBeTruthy();
    expect(screen.getByText("New dishes arrive tomorrow.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe("SwipeRulesEmpty (AC-07-16)", () => {
  it("says nothing fits the rules and offers Review my rules", () => {
    const onReview = vi.fn();
    render(<SwipeRulesEmpty onReview={onReview} />);
    expect(screen.getByRole("heading", { name: "Nothing fits all your rules right now" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review my rules" }));
    expect(onReview).toHaveBeenCalledOnce();
  });
});

describe("SwipeTip (AC-03-21)", () => {
  it("shows the three directions with their labels and a Got it button", () => {
    const onDismiss = vi.fn();
    render(<SwipeTip onDismiss={onDismiss} />);
    const tip = screen.getByRole("note", { name: "How to swipe" });
    expect(tip.textContent).toContain("Nope");
    expect(tip.textContent).toContain("Curious");
    expect(tip.textContent).toContain("Want to try");
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe("useSwipeTip (AC-03-21)", () => {
  it("shows on a first visit until dismissed, and never again after (remembered on this device)", () => {
    const first = renderHook(() => useSwipeTip(true));
    expect(first.result.current.show).toBe(true);
    act(() => first.result.current.dismiss());
    expect(first.result.current.show).toBe(false);
    expect(window.localStorage.getItem(TIP_SEEN_KEY)).toBe("1");
    first.unmount();

    const later = renderHook(() => useSwipeTip(true));
    expect(later.result.current.show).toBe(false);
  });

  it("never shows when the server says this is not the first visit", () => {
    const { result } = renderHook(() => useSwipeTip(false));
    expect(result.current.show).toBe(false);
  });
});
