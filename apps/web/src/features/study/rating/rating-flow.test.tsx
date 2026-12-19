// @vitest-environment jsdom
/**
 * Issue #78 (AC-11-32): one dish at a time; "Loved it / It was fine / Not for me", or "Haven't had it" then
 * "Would you try it? Yes / Maybe / No"; every tap saves; progress "{n} of {total}"; a failed save keeps the dish.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RatingFlow, type RatingFlowState, type SaveRating } from "./rating-flow";

afterEach(cleanup);

const dish = (n: number) => ({
  dishId: `D-${n}`,
  name: `Dish ${n}`,
  variantLabel: n === 1 ? "street style" : null,
  place: n === 1 ? { iso2: "XT", displayName: "Testland, North", flag: null } : null,
});
const at = (n: number, haveNotHad = false): RatingFlowState => ({
  status: "rating",
  position: n,
  total: 30,
  dish: dish(n),
  haveNotHad,
});

const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));

describe("RatingFlow (AC-11-32)", () => {
  it("shows the dish with its variant and place, and progress n of 30", () => {
    render(<RatingFlow initial={at(1)} save={vi.fn()} />);
    expect(screen.getByText("1 of 30")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(String((1 / 30) * 100));
    expect(screen.getByRole("heading", { level: 1, name: "Dish 1" })).toBeTruthy();
    expect(screen.getByText("street style")).toBeTruthy();
    expect(screen.getByText("Testland, North")).toBeTruthy();
    for (const name of ["Loved it", "It was fine", "Not for me", "Haven't had it"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  it.each([
    ["Loved it", "loved"],
    ["It was fine", "fine"],
    ["Not for me", "not_for_me"],
  ] as const)("%s saves on tap and shows the next dish", async (label, rating) => {
    const save: SaveRating = vi.fn(async () => ({ ok: true as const, state: at(2) }));
    render(<RatingFlow initial={at(1)} save={save} />);
    await click(label);
    expect(save).toHaveBeenCalledWith({ dishId: "D-1", eaten: true, rating });
    expect(screen.getByText("2 of 30")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Dish 2" })).toBeTruthy();
  });

  it("Haven't had it saves, then asks Would you try it?, whose answer saves too", async () => {
    const save = vi
      .fn<SaveRating>()
      .mockResolvedValueOnce({ ok: true, state: at(1, true) })
      .mockResolvedValueOnce({ ok: true, state: at(2) });
    render(<RatingFlow initial={at(1)} save={save} />);

    await click("Haven't had it");
    expect(save).toHaveBeenLastCalledWith({ dishId: "D-1", eaten: false, wouldTry: null });
    expect(screen.getByText("Would you try it?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Loved it" })).toBeNull();

    await click("Maybe");
    expect(save).toHaveBeenLastCalledWith({ dishId: "D-1", eaten: false, wouldTry: "maybe" });
    expect(screen.getByText("2 of 30")).toBeTruthy();
  });

  it("resumes on the Would you try it? question", () => {
    render(<RatingFlow initial={at(4, true)} save={vi.fn()} />);
    for (const name of ["Yes", "Maybe", "No"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  });

  it("a failed save keeps the dish and says so", async () => {
    const save: SaveRating = vi.fn(async () => ({ ok: false as const }));
    render(<RatingFlow initial={at(1)} save={save} />);
    await click("Loved it");
    expect(screen.getByRole("alert").textContent).toBe("We couldn't save your answer. Try again.");
    expect(screen.getByRole("heading", { level: 1, name: "Dish 1" })).toBeTruthy();
  });

  it("thanks the rater after the last dish", async () => {
    const save: SaveRating = vi.fn(async () => ({ ok: true as const, state: { status: "done" as const, total: 30 } }));
    render(<RatingFlow initial={at(30)} save={save} />);
    await click("It was fine");
    expect(screen.getByRole("heading", { name: "Thank you!" })).toBeTruthy();
  });
});
