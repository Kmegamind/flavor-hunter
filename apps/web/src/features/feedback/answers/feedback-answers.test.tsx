// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../../ui";
import type { FeedbackApi } from "../api";
import { FeedbackAnswers } from "./feedback-answers";

afterEach(cleanup);

const MEAL = "00000000-0000-4000-b000-000000000001";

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

describe("FeedbackAnswers", () => {
  it("shows the subtitle and the three answers, with no Not for me question yet (AC-04-01)", () => {
    setup();
    expect(screen.getByText("It helps us pick better next time.")).toBeTruthy();
    for (const name of ["Loved it", "It was fine", "Not for me"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(screen.queryByText("What didn't work?")).toBeNull();
  });

  it("Loved it stores the answer, closes the sheet and says Added to Loved. with Undo (AC-04-05, AC-04-09)", async () => {
    const { api, onAnswered, onUndone } = setup();
    await click("Loved it");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "loved", []);
    expect(onAnswered).toHaveBeenCalledWith({ rating: "loved", feedbackId: "fb-1" });
    expect(toast().textContent).toContain("Added to Loved.");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("It was fine stores a neutral answer, closes the sheet and says Noted. with Undo (AC-04-06)", async () => {
    const { api, onAnswered, onUndone } = setup();
    await click("It was fine");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "fine", []);
    expect(onAnswered).toHaveBeenCalledWith({ rating: "fine", feedbackId: "fb-1" });
    expect(toast().textContent).toContain("Noted.");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("Not for me asks What didn't work? with five toggle chips and an enabled Done (AC-04-07)", async () => {
    const { api } = setup();
    await click("Not for me");
    expect(api.answer).not.toHaveBeenCalled();
    expect(screen.getByText("What didn't work?")).toBeTruthy();
    for (const name of ["Too spicy", "Too mild", "Too heavy", "Too sour", "Not my thing"]) {
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("false");
    }
    expect(screen.getByRole("button", { name: "Done" }).getAttribute("aria-disabled")).toBeNull();
    await click("Too spicy");
    expect(screen.getByRole("button", { name: "Too spicy" }).getAttribute("aria-pressed")).toBe("true");
    await click("Too spicy");
    expect(screen.getByRole("button", { name: "Too spicy" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("Done stores Not for me with the chosen reasons and offers Undo (AC-04-08, AC-04-09)", async () => {
    const { api, onAnswered } = setup();
    await click("Not for me");
    await click("Too sour");
    await click("Too spicy");
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "not_for_me", ["too_spicy", "too_sour"]);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(toast().textContent).toContain("Got it. We'll show fewer dishes like this.");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(api.undo).toHaveBeenCalledWith("fb-1");
  });

  it("Done with no chip stores Not for me with no reasons", async () => {
    const { api } = setup();
    await click("Not for me");
    await click("Done");
    expect(api.answer).toHaveBeenCalledWith(MEAL, "not_for_me", []);
  });

  it("a failed save keeps the sheet open and says so", async () => {
    const { onAnswered } = setup({ fail: true });
    await click("Loved it");
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.getByText("Couldn't save. Try again.")).toBeTruthy();
  });

  it("never shows a score, rating number or percentage (AC-04-14)", async () => {
    const { view } = setup();
    expect(view.container.textContent).not.toMatch(/\d|%/);
    await click("Not for me");
    expect(view.container.textContent).not.toMatch(/\d|%/);
  });
});
