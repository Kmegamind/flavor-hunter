// @vitest-environment jsdom
/**
 * Swipe progress and Undo (issue #74; docs/features/03-swipe.md AC-03-12, AC-03-13; DESIGN 5.8, 6.5).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SwipeProgress, UndoButton } from "./progress";

afterEach(cleanup);

describe("SwipeProgress (AC-03-12)", () => {
  it("shows one segment per card, the swiped ones filled, and the caption under them", () => {
    render(<SwipeProgress swiped={3} total={10} />);
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("3");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("10");
    expect(bar.getAttribute("aria-valuetext")).toBe("3 of 10 · Your picks refresh at 10");
    const segments = bar.querySelectorAll("[data-segment]");
    expect(segments).toHaveLength(10);
    expect([...segments].map((s) => s.getAttribute("data-segment"))).toEqual([
      "done",
      "done",
      "done",
      "todo",
      "todo",
      "todo",
      "todo",
      "todo",
      "todo",
      "todo",
    ]);
    expect(screen.getByText("3 of 10 · Your picks refresh at 10")).toBeTruthy();
  });

  it("counts a shorter batch (cards a new rule removed) by its own size", () => {
    render(<SwipeProgress swiped={0} total={8} />);
    expect(screen.getByRole("progressbar").querySelectorAll("[data-segment]")).toHaveLength(8);
    expect(screen.getByText("0 of 8 · Your picks refresh at 8")).toBeTruthy();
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
