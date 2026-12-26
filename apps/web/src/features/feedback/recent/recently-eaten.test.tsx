// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../../ui";
import type { PickerApi } from "../../picker/api";
import type { FeedbackApi, RecentMealView } from "../api";
import { dayLabel, RecentlyEaten } from "./recently-eaten";

afterEach(cleanup);

const NOW = new Date(2026, 11, 19, 18, 0); // local time, Saturday
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour, 0).toISOString();
const id = (n: number) => `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;

const MEALS: RecentMealView[] = [
  { mealLogId: id(1), dishId: "D1", dishName: "Test noodles", eatenAt: at(19), answer: null },
  { mealLogId: id(2), dishId: "D2", dishName: "Test stew", eatenAt: at(18), answer: { answer: "crave", feedbackId: "fb-2" } },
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
    expect(within(row("Test stew")).getByText("Crave")).toBeTruthy();
    expect(within(row("Test stew")).queryByRole("button", { name: "How was it?" })).toBeNull();
  });

  it("a row shows Crave, Would order or Wouldn't order for the answer given; never a retired label (AC-04-03, #252)", () => {
    setup([
      { mealLogId: id(3), dishId: "D3", dishName: "Dish C", eatenAt: at(19), answer: { answer: "crave", feedbackId: "fb-3" } },
      { mealLogId: id(4), dishId: "D4", dishName: "Dish W", eatenAt: at(18), answer: { answer: "would_order", feedbackId: "fb-4" } },
      { mealLogId: id(5), dishId: "D5", dishName: "Dish N", eatenAt: at(17), answer: { answer: "wouldnt_order", feedbackId: "fb-5" } },
    ]);
    expect(within(row("Dish C")).getByText("Crave")).toBeTruthy();
    expect(within(row("Dish W")).getByText("Would order")).toBeTruthy();
    expect(within(row("Dish N")).getByText("Wouldn't order")).toBeTruthy();
    const text = screen.getByRole("list").textContent ?? "";
    expect(text).not.toMatch(/Loved it|It was fine|Not for me/);
    expect(screen.queryByRole("button", { name: "How was it?" })).toBeNull();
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

  it("the sheet offers Crave, Would order and Wouldn't order (AC-04-01, #252)", async () => {
    setup();
    await act(async () => fireEvent.click(within(row("Test noodles")).getByRole("button", { name: "How was it?" })));
    const sheet = screen.getByRole("dialog", { name: "How was the Test noodles?" });
    for (const name of ["Crave", "Would order", "Wouldn't order"]) {
      expect(within(sheet).getByRole("button", { name })).toBeTruthy();
    }
    expect(within(sheet).queryByRole("button", { name: "Loved it" })).toBeNull();
  });

  it("an answer closes the sheet and shows on the row; Undo brings the button back (AC-04-03, AC-04-09)", async () => {
    const { api } = setup();
    await act(async () => fireEvent.click(within(row("Test noodles")).getByRole("button", { name: "How was it?" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Would order" })));
    expect(api.answer).toHaveBeenCalledWith(id(1), "would_order", []);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(row("Test noodles")).getByText("Would order")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(api.undo).toHaveBeenCalledWith("fb-1");
    expect(within(row("Test noodles")).getByRole("button", { name: "How was it?" })).toBeTruthy();
  });

  it("Wouldn't order, Done with zero chips: the row shows Wouldn't order (AC-04-03, AC-04-07)", async () => {
    const { api } = setup();
    await act(async () => fireEvent.click(within(row("Test noodles")).getByRole("button", { name: "How was it?" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Wouldn't order" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
    expect(api.answer).toHaveBeenCalledWith(id(1), "wouldnt_order", []);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(row("Test noodles")).getByText("Wouldn't order")).toBeTruthy();
  });

  it("two answers on the same dish, two quick Undos: the second Undo reaches the server only after the first is done; both rows end unanswered (#252 R2-1, AC-04-09)", async () => {
    const two: RecentMealView[] = [
      { mealLogId: id(1), dishId: "D1", dishName: "Test noodles", eatenAt: at(19), answer: null },
      { mealLogId: id(2), dishId: "D1", dishName: "Test noodles again", eatenAt: at(18), answer: null },
    ];
    const log: string[] = [];
    const pending: (() => void)[] = [];
    let n = 0;
    const api = {
      opened: vi.fn(async () => {}),
      answer: vi.fn(async () => ({ feedbackId: `fb-${++n}` })),
      undo: vi.fn(
        (feedbackId: string) =>
          new Promise<void>((resolve) => {
            log.push(`start ${feedbackId}`);
            pending.push(() => {
              log.push(`end ${feedbackId}`);
              resolve();
            });
          }),
      ),
    } satisfies FeedbackApi;
    render(
      <ToastProvider>
        <RecentlyEaten meals={two} api={api} now={() => NOW} />
      </ToastProvider>,
    );
    const answer = async (name: string, choice: string) => {
      await act(async () => fireEvent.click(within(row(name)).getByRole("button", { name: "How was it?" })));
      await act(async () => fireEvent.click(screen.getByRole("button", { name: choice })));
    };
    // "Test noodles" also matches "Test noodles again": answer the longer name first.
    await answer("Test noodles again", "Would order");
    await answer("Test noodles", "Crave");
    expect(api.answer).toHaveBeenCalledTimes(2);

    // Undo the first toast, then tap Undo again at once if the screen offers one.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    const again = screen.queryByRole("button", { name: "Undo" });
    if (again) await act(async () => fireEvent.click(again));
    expect(log).toEqual(["start fb-1"]);

    // The first Undo finishes; only then may the second start.
    await act(async () => pending[0]());
    const next = screen.queryByRole("button", { name: "Undo" });
    if (next) await act(async () => fireEvent.click(next));
    expect(log.slice(0, 3)).toEqual(["start fb-1", "end fb-1", "start fb-2"]);
    await act(async () => pending[1]());

    expect(log).toEqual(["start fb-1", "end fb-1", "start fb-2", "end fb-2"]);
    expect(within(row("Test noodles again")).getByRole("button", { name: "How was it?" })).toBeTruthy();
    const firstRow = screen
      .getAllByRole("listitem")
      .find((li) => li.textContent?.includes("Test noodles") && !li.textContent.includes("again"))!;
    expect(within(firstRow).getByRole("button", { name: "How was it?" })).toBeTruthy();
  });
});

/**
 * #282 Q1 (coordinator default 2026-12-26; AC-12-05 "re-asks with that version", AC-04-08). The sheet passes the
 * eaten dish id as the version to the shared picker. Interface expected (test writer's proposal): `RecentlyEaten`
 * takes an optional `pickerApi` (src/features/picker/api.ts), defaulting to the real one, and
 * `FeedbackApi.answer(mealLogId, answer, reasons, versionId?)`.
 */
describe("RecentlyEaten: Not the version I know re-asks in the same sheet (#282 Q1)", () => {
  function setupWithPicker() {
    const api = {
      opened: vi.fn(async () => {}),
      answer: vi.fn(async () => ({ feedbackId: "fb-1" })),
      undo: vi.fn(async () => {}),
    } satisfies FeedbackApi;
    const pickerApi = {
      ingredients: vi.fn(async () => []),
      versions: vi.fn(async () => [{ versionId: "D1/chicken", name: "Test noodles", variantLabel: "Chicken" }]),
      pickIngredient: vi.fn(async (_v: string, term: string) => ({ term })),
      pickVersion: vi.fn(async () => ({ choiceId: "choice-1" })),
      undoVersion: vi.fn(async () => {}),
    } satisfies PickerApi;
    render(
      <ToastProvider>
        <RecentlyEaten meals={MEALS} api={api} pickerApi={pickerApi} now={() => NOW} />
      </ToastProvider>,
    );
    return { api, pickerApi };
  }
  const SHEET = "How was the Test noodles?";
  /**
   * Correctness review finding 5 (TCR approved by the coordinator, round 5; AC-04-17, DESIGN 6.7): during the re-ask the
   * dialog's accessible name names the chosen version, the same text as the visible title "How was the {name} ({variant})?".
   */
  const REASK_SHEET = "How was the Test noodles (Chicken)?";

  async function pickChicken() {
    const ctx = setupWithPicker();
    await act(async () => fireEvent.click(within(row("Test noodles")).getByRole("button", { name: "How was it?" })));
    expect(screen.getByRole("dialog", { name: SHEET }), "before the re-ask the sheet is named by the eaten dish").toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Wouldn't order" })));
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("group", { name: "What didn't work?" })).getByRole("button", { name: "Not the version I know" }),
      ),
    );
    expect(ctx.pickerApi.versions).toHaveBeenCalledWith("D1");
    const options = await screen.findAllByRole("button", { name: /Chicken/ });
    await act(async () => fireEvent.click(options[0]!));
    expect(ctx.pickerApi.pickVersion).toHaveBeenCalledWith("D1", "D1/chicken");
    return ctx;
  }

  it("after the version is confirmed the How was it? sheet stays open and shows the chosen version", async () => {
    const { api } = await pickChicken();
    const sheet = screen.getByRole("dialog", { name: REASK_SHEET });
    expect(within(sheet).getByRole("heading", { name: REASK_SHEET }), "the visible re-ask title").toBeTruthy();
    expect(sheet.textContent ?? "").toMatch(/Chicken/);
    expect(api.answer).not.toHaveBeenCalled();
  });

  it("closing the sheet without answering records no answer, keeps the version choice and keeps How was it? on the row", async () => {
    const { api, pickerApi } = await pickChicken();
    await act(async () => fireEvent.keyDown(screen.getByRole("dialog", { name: REASK_SHEET }), { key: "Escape" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.answer).not.toHaveBeenCalled();
    expect(pickerApi.undoVersion).not.toHaveBeenCalled();
    expect(within(row("Test noodles")).getByRole("button", { name: "How was it?" })).toBeTruthy();
  });
});
