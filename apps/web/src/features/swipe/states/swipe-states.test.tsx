// @vitest-environment jsdom
/**
 * Swipe states (issue #74; docs/features/03-swipe.md AC-03-20; docs/features/07-dietary-safety.md AC-07-16).
 * Issue #248: the one-time tip (AC-03-21) is retired 2026-12-23 (the first-batch edge labels that replaced it, AC-03-35,
 * are retired too since polish A2); its tests are replaced by a check that the tip is gone.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as states from "./swipe-states";
import { SwipeOutOfCards, SwipeRulesEmpty } from "./swipe-states";

afterEach(cleanup);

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

describe("the one-time tip is retired (AC-03-21 retired, AC-03-35; issue #248)", () => {
  it("the Swipe states no longer export a tip component", () => {
    expect(Object.keys(states)).not.toContain("SwipeTip");
  });
});
