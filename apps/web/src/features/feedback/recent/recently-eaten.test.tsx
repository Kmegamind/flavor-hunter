// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../../ui";
import type { FeedbackApi, RecentMealView } from "../api";
import { dayLabel, RecentlyEaten } from "./recently-eaten";

afterEach(cleanup);

const NOW = new Date(2026, 11, 19, 18, 0); // local time, Saturday
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour, 0).toISOString();
const id = (n: number) => `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;

const MEALS: RecentMealView[] = [
  { mealLogId: id(1), dishId: "D1", dishName: "Test noodles", eatenAt: at(19), answer: null },
  { mealLogId: id(2), dishId: "D2", dishName: "Test stew", eatenAt: at(18), answer: { rating: "loved", feedbackId: "fb-2" } },
];

function setup(meals = MEALS) {
  const api = {
    opened: vi.fn(async () => {}),
    answer: vi.fn(async () => ({ feedbackId: "fb-1" })),
    undo: vi.fn(async () => {}),
  } satisfies FeedbackApi;
  render(
    <ToastProvider>
      <RecentlyEaten meals={meals} api={api} now={() => NOW} />
    </ToastProvider>,
  );
  return { api };
}

const row = (name: string) => screen.getAllByRole("listitem").find((li) => li.textContent?.includes(name))!;

describe("dayLabel", () => {
  it("says Today, Yesterday, the weekday, or the date a week back", () => {
    expect(dayLabel(at(19, 8), NOW)).toBe("Today");
    expect(dayLabel(at(18, 23), NOW)).toBe("Yesterday");
    expect(dayLabel(at(15), NOW)).toBe("Tuesday");
    expect(dayLabel(at(12, 20), NOW)).toBe("Dec 12");
  });
});

describe("RecentlyEaten", () => {
  it("lists each meal with its day and a How was it? button, or the answer given (AC-04-01, AC-04-03)", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Recently eaten" })).toBeTruthy();
    expect(within(row("Test noodles")).getByText("Today")).toBeTruthy();
    expect(within(row("Test noodles")).getByRole("button", { name: "How was it?" })).toBeTruthy();
    expect(within(row("Test stew")).getByText("Yesterday")).toBeTruthy();
    expect(within(row("Test stew")).getByText("Loved it")).toBeTruthy();
    expect(within(row("Test stew")).queryByRole("button", { name: "How was it?" })).toBeNull();
  });

  it("shows nothing when nothing was eaten this week", () => {
    setup([]);
    expect(screen.queryByRole("heading", { name: "Recently eaten" })).toBeNull();
  });

  it("opens the sheet from a row and logs feedback_opened; no sheet before a tap (AC-04-01, AC-04-02)", async () => {
    const { api } = setup();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => fireEvent.click(within(row("Test noodles")).getByRole("button", { name: "How was it?" })));
    expect(screen.getByRole("dialog", { name: "How was the Test noodles?" })).toBeTruthy();
    expect(api.opened).toHaveBeenCalledWith(id(1));
  });

  it("closing without an answer stores nothing and keeps the button (AC-04-03)", async () => {
    const { api } = setup();
    await act(async () => fireEvent.click(within(row("Test noodles")).getByRole("button", { name: "How was it?" })));
    await act(async () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.answer).not.toHaveBeenCalled();
    expect(within(row("Test noodles")).getByRole("button", { name: "How was it?" })).toBeTruthy();
  });

  it("an answer closes the sheet and shows on the row; Undo brings the button back (AC-04-09)", async () => {
    const { api } = setup();
    await act(async () => fireEvent.click(within(row("Test noodles")).getByRole("button", { name: "How was it?" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "It was fine" })));
    expect(api.answer).toHaveBeenCalledWith(id(1), "fine", []);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(row("Test noodles")).getByText("It was fine")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(within(row("Test noodles")).getByRole("button", { name: "How was it?" })).toBeTruthy();
  });
});
