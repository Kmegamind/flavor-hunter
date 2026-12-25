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

/**
 * Issue #252 round 3 (review R2-1): two Undos of answers on the same dish must not run at once. Choice made here: when
 * an Undo callback returns a promise, the next queued toast is NOT SHOWN until that promise settles (resolves or
 * rejects), so its Undo cannot be tapped before the first Undo is done. A callback that returns nothing keeps the old
 * behaviour (the next toast shows at once; see "Undo within 5 s ..." above).
 */
describe("toast: an async Undo holds the queue until it settles (#252 R2-1)", () => {
  function deferred() {
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  const flush = () => act(async () => {});

  it("the next toast, and so its Undo, waits until the first Undo's promise resolves", async () => {
    const first = deferred();
    const firstUndo = vi.fn(() => first.promise);
    const secondUndo = vi.fn();
    setup([
      { message: "Added to Liked.", onUndo: firstUndo },
      { message: "Second answer", onUndo: secondUndo },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(firstUndo).toHaveBeenCalledTimes(1);
    await flush();

    // Still pending: the second toast is not on screen and there is no Undo to tap.
    expect(screen.queryByText("Second answer")).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    // Even after its own 5 s would have run out, it has not been shown or dropped.
    advance(TOAST_DURATION_MS + 100);
    expect(screen.queryByText("Second answer")).toBeNull();
    expect(secondUndo).not.toHaveBeenCalled();

    first.resolve();
    await flush();
    expect(screen.queryByText("Second answer")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(secondUndo).toHaveBeenCalledTimes(1);
  });

  it("a rejected Undo also releases the queue", async () => {
    const first = deferred();
    setup([
      { message: "Added to Liked.", onUndo: () => first.promise },
      { message: "Second answer", onUndo: vi.fn() },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await flush();
    expect(screen.queryByText("Second answer")).toBeNull();
    first.reject(new Error("offline"));
    await flush();
    expect(screen.queryByText("Second answer")).not.toBeNull();
  });
});
