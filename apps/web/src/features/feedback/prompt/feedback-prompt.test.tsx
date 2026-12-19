// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FeedbackApi, FeedbackPrompt as Prompt } from "../api";
import { FeedbackPrompt } from "./feedback-prompt";

afterEach(cleanup);

const MEAL = "00000000-0000-4000-b000-000000000001";
const PROMPT: Prompt = { mealLogId: MEAL, dishId: "D1", dishName: "Test noodles" };

function apiWith(prompt: Prompt | null, options: { dueFails?: boolean } = {}) {
  return {
    due: vi.fn(async () => {
      if (options.dueFails) throw new Error("offline");
      return prompt;
    }),
    dismiss: vi.fn(async () => {}),
    answer: vi.fn(async () => ({ feedbackId: "fb-1" })),
    undo: vi.fn(async () => {}),
  } satisfies FeedbackApi;
}

async function mount(api: FeedbackApi) {
  await act(async () => {
    render(<FeedbackPrompt api={api} />);
  });
}

describe("FeedbackPrompt", () => {
  it("asks once on app open and shows the medium sheet for the due meal (AC-04-01)", async () => {
    const api = apiWith(PROMPT);
    await mount(api);
    expect(api.due).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole("dialog", { name: "How was the Test noodles?" });
    expect(dialog.getAttribute("data-detent")).toBe("medium");
    expect(screen.getByText("It helps us pick better next time.")).toBeTruthy();
  });

  it("shows nothing when no prompt is due, or when the check fails", async () => {
    await mount(apiWith(null));
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    await mount(apiWith(PROMPT, { dueFails: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dismissing records it once and closes the sheet (AC-04-03)", async () => {
    const api = apiWith(PROMPT);
    await mount(api);
    await act(async () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }));
    expect(api.dismiss).toHaveBeenCalledWith(MEAL);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("an answer closes the sheet without counting as a dismissal", async () => {
    const api = apiWith(PROMPT);
    await mount(api);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Loved it" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Added to Loved.");
  });
});
