// @vitest-environment jsdom
/**
 * Swipe progress and Undo (issue #74; docs/features/03-swipe.md AC-03-12, AC-03-13; DESIGN 5.8, 6.5).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TASTE_CONSTANTS as K } from "../../../engine/config/taste-constants";
import { SwipeProgress, UndoButton } from "./progress";

afterEach(cleanup);

// #266 round 8, owner decision 2026-12-25: AC-03-12 (revised 2026-12-23) wins. One segment per card, no caption or
// sentence under the bar; the accessible value reads "{n} of {N}" with N the batch's own size: SWIPE_BATCH_SIZE for a
// later batch, ONBOARDING_CARDS for the starter stack (AC-12-11), fewer when a new rule removed cards (AC-03-24).
const N = K.SWIPE_BATCH_SIZE;
const STARTER = K.ONBOARDING_CARDS;

/** No visible text in the progress block at all (the old caption "{n} of 10 · Your picks refresh at 10" is gone). */
function expectNoCaption(container: HTMLElement) {
  expect(container.textContent?.trim()).toBe("");
  expect(screen.queryByText(/Your picks refresh/)).toBeNull();
  expect(screen.queryByText(/\d+ of \d+/)).toBeNull();
}

describe("SwipeProgress (AC-03-12)", () => {
  it("a later batch: one segment per card, the swiped ones filled, value \"{n} of SWIPE_BATCH_SIZE\", no caption", () => {
    const { container } = render(<SwipeProgress swiped={3} total={N} />);
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("3");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe(String(N));
    expect(bar.getAttribute("aria-valuetext")).toBe(`3 of ${N}`);
    const segments = bar.querySelectorAll("[data-segment]");
    expect(segments).toHaveLength(N);
    expect([...segments].map((s) => s.getAttribute("data-segment"))).toEqual(
      Array.from({ length: N }, (_, i) => (i < 3 ? "done" : "todo")),
    );
    expectNoCaption(container);
  });

  it("the starter stack: value \"{n} of ONBOARDING_CARDS\", no caption (AC-12-11)", () => {
    const { container } = render(<SwipeProgress swiped={0} total={STARTER} />);
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuetext")).toBe(`0 of ${STARTER}`);
    expect(bar.querySelectorAll("[data-segment]")).toHaveLength(STARTER);
    expectNoCaption(container);
  });

  it("done segments use the label colour and to-do segments the fill, never Ube (DESIGN 5.8, 4.2.1 rule 3; #231)", () => {
    render(<SwipeProgress swiped={3} total={N} />);
    const segments = [...screen.getByRole("progressbar").querySelectorAll("[data-segment]")];
    for (const s of segments) {
      const classes = s.className.split(/\s+/);
      expect(classes).not.toContain("bg-tint");
      if (s.getAttribute("data-segment") === "done") {
        expect(classes).toContain("bg-label");
        expect(classes).not.toContain("bg-fill");
      } else {
        expect(classes).toContain("bg-fill");
        expect(classes).not.toContain("bg-label");
      }
    }
    expect(segments.filter((s) => s.getAttribute("data-segment") === "done")).toHaveLength(3);
  });

  it("counts a shorter batch (cards a new rule removed) by its own size", () => {
    const { container } = render(<SwipeProgress swiped={0} total={N - 1} />);
    const bar = screen.getByRole("progressbar");
    expect(bar.querySelectorAll("[data-segment]")).toHaveLength(N - 1);
    expect(bar.getAttribute("aria-valuetext")).toBe(`0 of ${N - 1}`);
    expectNoCaption(container);
  });
});

describe("UndoButton (AC-03-13)", () => {
  it("is disabled before the first swipe and does nothing when tapped", () => {
    const onUndo = vi.fn();
    render(<UndoButton canUndo={false} onUndo={onUndo} />);
    const button = screen.getByRole("button", { name: "Undo" });
    expect(button.getAttribute("aria-disabled") === "true" || button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("undoes once there is a swipe", () => {
    const onUndo = vi.fn();
    render(<UndoButton canUndo onUndo={onUndo} />);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledOnce();
  });
});
