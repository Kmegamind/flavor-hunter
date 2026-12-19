// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SwapResult } from "../../server/swaps/swaps";
import type { TodayPickView } from "../../server/today/picks";
import { ToastProvider } from "../../ui";
import type { TodayBoard } from "../card-menu/today-card-menu";

import { SwapUnavailableError, type SwapApi } from "./api";
import { isSwappedPick, TodaySwaps, type SwappedPick } from "./today-swaps";

afterEach(cleanup);

const view = (slot: number, dishId: string, name: string, over: Partial<TodayPickView> = {}): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId,
    name,
    variantLabel: null,
    countryCode: "JP",
    region: "East Asia",
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    hiddenIngredientRisks: null,
  },
  ...over,
});

const ORIGINAL = view(2, "ORIG/ref", "Test noodles", {
  swaps: [
    { kind: "spicier", label: "Spicier" },
    { kind: "lighter", label: "Lighter" },
  ],
});
const HOT = view(2, "HOT/ref", "Hot noodles");

function setup(pick: TodayPickView = ORIGINAL, over: Partial<SwapApi> = {}, answer: Partial<SwapResult> = {}) {
  const api: SwapApi = {
    apply: vi.fn(async (body) => ({ swapId: "sw-1", kind: body.kind, pick: HOT, toast: null, ...answer })),
    revert: vi.fn(async () => ({ pick: view(2, "ORIG/ref", "Test noodles") })),
    ...over,
  };
  const board: TodayBoard = { sessionId: "s-1", replace: vi.fn() };
  render(
    <ToastProvider>
      <TodaySwaps pick={pick} board={board} api={api} />
    </ToastProvider>,
  );
  return { api, board };
}

const replaced = (board: TodayBoard) => vi.mocked(board.replace).mock.calls.at(-1)!;

describe("TodaySwaps: chips (AC-02-20)", () => {
  it("shows the lead-in and one chip per kind the server offered", () => {
    setup();
    expect(screen.getByText("Swap for something")).toBeTruthy();
    const chips = screen.getAllByRole("button").map((b) => b.textContent);
    expect(chips).toEqual(["Spicier", "Lighter"]);
  });

  it("shows nothing when the card has no chips", () => {
    const { container } = render(
      <ToastProvider>
        <TodaySwaps pick={view(1, "X/ref", "Plain")} board={{ sessionId: "s", replace: vi.fn() }} />
      </ToastProvider>,
    );
    expect(container.textContent).toBe("");
  });
});

describe("TodaySwaps: swap and back (AC-02-21)", () => {
  it("a chip asks the server for the swap and puts the swapped-in dish in the slot, remembering the original", async () => {
    const { api, board } = setup();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Spicier" })));
    expect(api.apply).toHaveBeenCalledWith({ sessionId: "s-1", slot: 2, dishId: "ORIG/ref", kind: "spicier" });
    const [slot, next] = replaced(board);
    expect(slot).toBe(2);
    expect(next?.dish.dishId).toBe("HOT/ref");
    expect(isSwappedPick(next!)).toBe(true);
    expect((next as SwappedPick).swap).toMatchObject({ swapId: "sw-1", kind: "spicier", original: ORIGINAL });
  });

  it("a swapped card says Swapped: {kind} and offers Back to {original}; Back restores the server's pick with the chips", async () => {
    const swapped: SwappedPick = { ...HOT, swap: { swapId: "sw-1", kind: "spicier", label: "Spicier", original: ORIGINAL } };
    const { api, board } = setup(swapped);
    expect(screen.getByText("Swapped: spicier")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back to Test noodles" })));
    expect(api.revert).toHaveBeenCalledWith("sw-1");
    const [slot, next] = replaced(board);
    expect(slot).toBe(2);
    expect(next?.dish.dishId).toBe("ORIG/ref");
    expect(next?.swaps).toEqual(ORIGINAL.swaps);
    expect(isSwappedPick(next!)).toBe(false);
  });

  it("another chip on a swapped card swaps the original again (one level deep)", async () => {
    const swapped: SwappedPick = { ...HOT, swap: { swapId: "sw-1", kind: "spicier", label: "Spicier", original: ORIGINAL } };
    const { api, board } = setup(swapped);
    expect(screen.getByRole("button", { name: "Spicier" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Lighter" })));
    expect(api.apply).toHaveBeenCalledWith({ sessionId: "s-1", slot: 2, dishId: "ORIG/ref", kind: "lighter" });
    expect((replaced(board)[1] as SwappedPick).swap.original).toBe(ORIGINAL);
  });

  it("[safety] Back shows what the server answers, never the remembered original, when a rule removed it", async () => {
    const swapped: SwappedPick = { ...HOT, swap: { swapId: "sw-1", kind: "spicier", label: "Spicier", original: ORIGINAL } };
    const refill = view(2, "REFILL/ref", "Refill");
    const { board } = setup(swapped, { revert: vi.fn(async () => ({ pick: refill })) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back to Test noodles" })));
    expect(replaced(board)[1]).toEqual(refill);
  });
});

describe("TodaySwaps: toasts (AC-02-22)", () => {
  it("shows the server's toast when the Taste of home pick moves segment", async () => {
    setup(ORIGINAL, {}, { toast: "Your taste of home pick is now in Eat out." });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Spicier" })));
    expect(screen.getByRole("status").textContent).toContain("Your taste of home pick is now in Eat out.");
  });

  it("says so and leaves the card when the swap is no longer available or fails", async () => {
    const { board } = setup(ORIGINAL, {
      apply: vi.fn(async () => {
        throw new SwapUnavailableError();
      }),
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Spicier" })));
    expect(board.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("That swap isn't available anymore.");
  });
});
