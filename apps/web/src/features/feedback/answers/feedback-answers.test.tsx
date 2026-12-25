// @vitest-environment jsdom
/**
 * The "How was it?" answers on the shared scale (issue #252; docs/features/04-feedback.md AC-04-01, AC-04-07,
 * AC-04-08, AC-04-09, AC-04-14, AC-04-16; DESIGN 6.7). Loved it / It was fine / Not for me is retired (2026-12-23).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../../ui";
import type { FeedbackApi } from "../api";
import { FeedbackAnswers } from "./feedback-answers";

afterEach(cleanup);

const MEAL = "00000000-0000-4000-b000-000000000001";

/**
 * The shared reason chips this sheet shows, in screen order (AC-04-07). Owner decision 2026-12-25 (TCR-1): "Has
 * something I don't eat" and "Not the version I know" need the pickers of AC-12-05 (issue #282) and stay off the sheet
 * until then; the server still accepts all five.
 */
const CHIPS: readonly [label: string, value: string][] = [
  ["Too spicy", "too_spicy"],
  ["Too sweet", "too_sweet"],
  ["Don't show again", "dont_show"],
];
const PICKER_CHIPS = ["Has something I don't eat", "Not the version I know"];

function setup(options: { fail?: boolean } = {}) {
  const api = {
    opened: vi.fn(async () => {}),
    answer: vi.fn(async () => {
      if (options.fail) throw new Error("offline");
      return { feedbackId: "fb-1" };
    }),
    undo: vi.fn(async () => {}),
  } satisfies FeedbackApi;
  const onAnswered = vi.fn();
  const onUndone = vi.fn();
  const view = render(
    <ToastProvider>
      <FeedbackAnswers mealLogId={MEAL} api={api} onAnswered={onAnswered} onUndone={onUndone} />
    </ToastProvider>,
  );
  return { api, onAnswered, onUndone, view };
}

const click = async (name: string) => {
  await act(async () => fireEvent.click(screen.getByRole("button", { name })));
};
const toast = () => screen.getByRole("status");
const undo = async () => {
  await act(async () => fireEvent.click(within(toast()).getByRole("button", { name: "Undo" })));
};

describe("FeedbackAnswers on the shared scale (#252)", () => {
  it("shows the subtitle and exactly Crave, Would order and Wouldn't order; no retired answer (AC-04-01)", () => {
    setup();
    expect(screen.getByText("It helps us pick better next time.")).toBeTruthy();
    const names = screen.getAllByRole("button").map((b) => b.textContent?.trim());
    expect(names).toEqual(["Crave", "Would order", "Wouldn't order"]);
    for (const retired of ["Loved it", "It was fine", "Not for me"]) {
      expect(screen.queryByRole("button", { name: retired })).toBeNull();
    }
    expect(screen.queryByText("What didn't work?")).toBeNull();
  });

  it("Crave stores crave, closes the sheet and says Added to Liked. with Undo (AC-04-16, AC-04-09)", async () => {
    const { api, onAnswered, onUndone } = setup();
    await click("Crave");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "crave", []);
    expect(onAnswered).toHaveBeenCalledWith(expect.objectContaining({ answer: "crave", feedbackId: "fb-1" }));
    expect(toast().textContent).toContain("Added to Liked.");
    await undo();
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("Would order stores would_order, closes the sheet and says Added to Liked. with Undo (AC-04-16, AC-04-09)", async () => {
    const { api, onAnswered, onUndone } = setup();
    await click("Would order");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "would_order", []);
    expect(onAnswered).toHaveBeenCalledWith(expect.objectContaining({ answer: "would_order", feedbackId: "fb-1" }));
    expect(toast().textContent).toContain("Added to Liked.");
    await undo();
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("Wouldn't order asks What didn't work? with Too spicy, Too sweet and Don't show again, all off, and an enabled Done (AC-04-07, TCR-1)", async () => {
    const { api, onAnswered } = setup();
    await click("Wouldn't order");
    expect(api.answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.getByText("What didn't work?")).toBeTruthy();
    const group = screen.getByRole("group", { name: "What didn't work?" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(CHIPS.map(([l]) => l));
    for (const [label] of CHIPS) {
      expect(within(group).getByRole("button", { name: label }).getAttribute("aria-pressed")).toBe("false");
    }
    for (const absent of [...PICKER_CHIPS, "Too mild", "Too heavy", "Too sour", "Not my thing"]) {
      expect(screen.queryByRole("button", { name: absent }), absent).toBeNull();
    }
    const done = screen.getByRole("button", { name: "Done" });
    expect(done.getAttribute("aria-disabled")).toBeNull();
    expect((done as HTMLButtonElement).disabled).toBe(false);
  });

  it("chips toggle on and off with aria-pressed (AC-04-07)", async () => {
    setup();
    await click("Wouldn't order");
    await click("Too sweet");
    expect(screen.getByRole("button", { name: "Too sweet" }).getAttribute("aria-pressed")).toBe("true");
    await click("Too sweet");
    expect(screen.getByRole("button", { name: "Too sweet" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("a pressed chip shows a hidden checkmark before its label; an unselected chip shows none (DESIGN 5.6, a11y)", async () => {
    setup();
    await click("Wouldn't order");
    await click("Too spicy");
    const group = screen.getByRole("group", { name: "What didn't work?" });
    const pressed = group.querySelectorAll('button[aria-pressed="true"]');
    expect(pressed).toHaveLength(1);
    const chip = pressed[0] as HTMLButtonElement;
    const mark = chip.querySelector('svg[aria-hidden="true"]');
    expect(mark, "checkmark on the pressed chip").not.toBeNull();
    // The checkmark comes before the label text.
    const label = [...chip.childNodes].find((n) => n.textContent?.includes("Too spicy"));
    expect(label).toBeTruthy();
    expect(mark!.compareDocumentPosition(label!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The accessible name stays the label alone.
    expect(screen.getByRole("button", { name: "Too spicy" })).toBe(chip);

    for (const off of group.querySelectorAll('button[aria-pressed="false"]')) {
      expect(off.querySelector("svg"), off.textContent ?? "").toBeNull();
    }
    // Unpressing removes the checkmark.
    await click("Too spicy");
    expect(screen.getByRole("button", { name: "Too spicy" }).querySelector("svg")).toBeNull();
  });

  it("Done with zero chips stores wouldnt_order with no reasons (AC-04-07, AC-04-08)", async () => {
    const { api, onAnswered } = setup();
    await click("Wouldn't order");
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", []);
    expect(onAnswered).toHaveBeenCalledWith(expect.objectContaining({ answer: "wouldnt_order", feedbackId: "fb-1" }));
  });

  it("Done stores the chosen chips in screen order, says Got it. ... with Undo (AC-04-08, AC-04-09)", async () => {
    const { api, onUndone } = setup();
    await click("Wouldn't order");
    await click("Don't show again");
    await click("Too spicy");
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "wouldnt_order", ["too_spicy", "dont_show"]);
    expect(toast().textContent).toContain("Got it. We'll show fewer dishes like this.");
    await undo();
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("each chip on the sheet sends its shared value (AC-04-07, TCR-1)", async () => {
    const { api } = setup();
    await click("Wouldn't order");
    for (const [label] of CHIPS) await click(label);
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(
      MEAL,
      "wouldnt_order",
      CHIPS.map(([, value]) => value),
    );
  });

  it("a failed save keeps the sheet open and says so", async () => {
    const { onAnswered } = setup({ fail: true });
    await click("Crave");
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.getByText("Couldn't save. Try again.")).toBeTruthy();
  });

  it("never shows a score, rating number or percentage, before or after an answer (AC-04-14)", async () => {
    const { view } = setup();
    expect(view.container.textContent).not.toMatch(/\d|%/);
    await click("Wouldn't order");
    expect(view.container.textContent).not.toMatch(/\d|%/);
    for (const [label] of CHIPS) await click(label);
    await click("Done");
    expect(toast().textContent).not.toMatch(/\d|%/);
  });
});
