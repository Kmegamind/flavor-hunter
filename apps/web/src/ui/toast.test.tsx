// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TOAST_DURATION_MS, ToastProvider, useToast, type ToastOptions } from "./toast";

/** A button per toast so a test can queue several; the trigger stays on screen while toasts come and go. */
function Trigger({ toasts }: { toasts: ToastOptions[] }) {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toasts.forEach((t) => toast.show(t))}>
      Queue
    </button>
  );
}

function setup(toasts: ToastOptions[]) {
  render(
    <ToastProvider>
      <Trigger toasts={toasts} />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
}

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("toast (DESIGN 5.11)", () => {
  it("lasts --duration-toast (the token in docs/design/token-map.json)", () => {
    const map = JSON.parse(
      readFileSync(path.resolve(__dirname, "../../../../docs/design/token-map.json"), "utf8"),
    ) as { tokens: Record<string, { value: string }> };
    expect(`${TOAST_DURATION_MS}ms`).toBe(map.tokens["--duration-toast"].value);
  });

  it("lives in a polite status region", () => {
    setup([{ message: "Saved" }]);
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toContain("Saved");
  });

  it("shows one toast at a time, in the order they were queued", () => {
    setup([{ message: "First" }, { message: "Second" }, { message: "Third" }]);
    expect(screen.queryByText("First")).not.toBeNull();
    expect(screen.queryByText("Second")).toBeNull();

    advance(TOAST_DURATION_MS - 1);
    expect(screen.queryByText("First")).not.toBeNull();
    advance(1);
    expect(screen.queryByText("First")).toBeNull();
    expect(screen.queryByText("Second")).not.toBeNull();
    expect(screen.queryByText("Third")).toBeNull();

    advance(TOAST_DURATION_MS);
    expect(screen.queryByText("Third")).not.toBeNull();
    advance(TOAST_DURATION_MS);
    expect(screen.queryByText("Third")).toBeNull();
  });

  it("Undo within 5 s calls the callback once, closes the toast and shows the next", () => {
    const onUndo = vi.fn();
    setup([{ message: "Removed", onUndo }, { message: "Next" }]);
    advance(TOAST_DURATION_MS - 100);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Removed")).toBeNull();
    expect(screen.queryByText("Next")).not.toBeNull();
  });

  it("after 5 s the Undo is gone and its callback is never called", () => {
    const onUndo = vi.fn();
    setup([{ message: "Removed", onUndo }]);
    advance(TOAST_DURATION_MS);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("shows no Undo button when there is nothing to undo", () => {
    setup([{ message: "Copied" }]);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("pauses the timer while hovered, and resumes with the time that was left", () => {
    setup([{ message: "Removed", onUndo: () => {} }]);
    const toast = screen.getByText("Removed").closest("[data-toast]")!;
    advance(1000);
    fireEvent.mouseEnter(toast);
    advance(TOAST_DURATION_MS * 3);
    expect(screen.queryByText("Removed")).not.toBeNull();
    fireEvent.mouseLeave(toast);
    advance(TOAST_DURATION_MS - 1001);
    expect(screen.queryByText("Removed")).not.toBeNull();
    advance(1);
    expect(screen.queryByText("Removed")).toBeNull();
  });

  it("pauses while the Undo button has keyboard focus", () => {
    setup([{ message: "Again", onUndo: () => {} }]);
    const undo = screen.getByRole("button", { name: "Undo" });
    fireEvent.focus(undo);
    advance(TOAST_DURATION_MS * 2);
    expect(screen.queryByText("Again")).not.toBeNull();
    fireEvent.blur(undo);
    advance(TOAST_DURATION_MS);
    expect(screen.queryByText("Again")).toBeNull();
  });

  it("useToast outside a ToastProvider throws a clear error", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Trigger toasts={[]} />)).toThrow(/ToastProvider/);
  });
});
