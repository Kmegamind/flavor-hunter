// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CardSignalResult } from "../../server/signals/card-signals";
import type { TodayPickView } from "../../server/today/picks";
import { ToastProvider } from "../../ui";

import type { CardSignalApi } from "./api";
import { MY_RULES_HREF, TodayCardMenu, type TodayBoard } from "./today-card-menu";

afterEach(cleanup);

const pick = (slot: number, name: string): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: null,
  isHomePick: false,
  dietaryRules: ["dairy_free"],
  notes: [],
  dish: {
    dishId: `D-${slot}/ref`,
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
});

function setup(answer: Partial<CardSignalResult> = {}, options: { fail?: boolean } = {}) {
  const api = {
    send: vi.fn(async () => {
      if (options.fail) throw new Error("offline");
      return { signalId: "sig-1", ...answer } as CardSignalResult;
    }),
    undo: vi.fn(async () => {}),
  } satisfies CardSignalApi;
  const board: TodayBoard = { sessionId: "s-1", replace: vi.fn() };
  const navigate = vi.fn();
  const original = pick(2, "Test noodles");
  render(
    <ToastProvider>
      <TodayCardMenu pick={original} place="Japan" board={board} api={api} navigate={navigate} />
    </ToastProvider>,
  );
  return { api, board, navigate, original };
}

const open = () => fireEvent.click(screen.getByRole("button", { name: "More for Test noodles" }));
const choose = async (name: string) => {
  open();
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name })));
};
const toast = () => screen.getByRole("status");

describe("TodayCardMenu (AC-02-26)", () => {
  // AC-02-26 (revised 2026-12-23) and DESIGN 5.10 fix the groups: Not for me alone and first, the reason chips in
  // order, Share, Report this reason alone and last. Round 2 (coordinator 2026-12-27, review-correctness finding 2):
  // "Has something I don't eat" and "Not the version I know" are NOT in the Today menu in this batch; issue #251
  // builds them with their AC-02-36 confirm paths. Whether the old Too mild / Too heavy / Save for later rows go (and
  // "Save to Want to eat" comes) is also #251's, so it is not pinned here.
  it("offers the AC-02-26 actions in their groups, Not for me in destructive style", () => {
    setup();
    const button = screen.getByRole("button", {
      name: "More for Test noodles",
    });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    open();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const groups = screen.getAllByRole("group").map((g) => Array.from(g.querySelectorAll('[role="menuitem"]'), (i) => i.textContent));
    expect(groups).toHaveLength(4);
    expect(groups[0]).toEqual(["Not for me"]);
    expect(groups[1]!.slice(0, 2)).toEqual(["Too spicy", "Too sweet"]);
    const all = groups.flat();
    expect(all).not.toContain("Has something I don't eat");
    expect(all).not.toContain("Not the version I know");
    expect(groups[2]).toContain("Share");
    expect(groups[3]).toEqual(["Report this reason"]);
    expect(screen.getByRole("menuitem", { name: "Not for me" }).className).toContain("text-destructive");
  });

  it("moves with arrow keys and closes with Escape, returning focus to the button", () => {
    setup();
    open();
    const items = screen.getAllByRole("menuitem");
    const last = items[items.length - 1]!;
    expect(last.textContent).toBe("Report this reason");
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "ArrowUp" });
    fireEvent.keyDown(items[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More for Test noodles" }));
  });

  // AC-02-36 (2026-12-25): the Too spicy toast is "Noted: {chip}." exactly (review-design finding 9, review-correctness
  // finding 4); the Too mild / Too heavy wording is #251's and stays as it is.
  it("the Too spicy toast reads exactly \"Noted: too spicy.\" with Undo (AC-02-36)", async () => {
    setup();
    await choose("Too spicy");
    const status = toast();
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(status.contains(undo)).toBe(true);
    expect((status.textContent ?? "").replace(undo.textContent ?? "", "").trim()).toBe("Noted: too spicy.");
  });

  it.each([
    ["Too spicy", "too_spicy", "Noted: too spicy."],
    ["Too mild", "too_mild", "Noted: too mild. We'll bring more heat."],
    ["Too heavy", "too_heavy", "Noted: too heavy. We'll keep it lighter."],
    ["Save for later", "save", "Saved to Want to try."],
  ])("%s stores %s, keeps the card and shows a toast with Undo (AC-04-10)", async (label, signal, message) => {
    const { api, board } = setup();
    await choose(label);
    expect(api.send).toHaveBeenCalledWith({
      signal,
      dishId: "D-2/ref",
      segment: "cook",
      slot: 2,
      sessionId: "s-1",
    });
    expect(toast().textContent).toContain(message);
    expect(board.replace).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(api.undo).toHaveBeenCalledWith("sig-1");
  });

  it("Not for me replaces the card and Undo shows the dish the server re-checked (AC-02-27, AC-04-11, AC-02-36)", async () => {
    const replacement = pick(2, "Next best");
    // The server's re-checked copy of the old dish: a different object from the one the card remembers.
    const restored = { ...pick(2, "Test noodles"), notes: [] };
    const { api, board, original } = setup({ replacement });
    api.undo.mockImplementation((async () => ({ signalId: "sig-1", restored })) as never);
    await choose("Not for me");
    expect(board.replace).toHaveBeenCalledWith(2, replacement);
    expect(toast().textContent).toContain("Got it. We'll show fewer dishes like this.");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(api.undo).toHaveBeenCalledWith("sig-1", { slot: 2, sessionId: "s-1" });
    const last = (board.replace as ReturnType<typeof vi.fn>).mock.lastCall;
    expect(last?.[0]).toBe(2);
    expect(last?.[1]).toBe(restored);
    expect(last?.[1]).not.toBe(original);
  });

  it("[safety] Undo of Not for me keeps the replacement when the server answers restored: null (AC-02-36, AC-07-18)", async () => {
    const replacement = pick(2, "Next best");
    const { api, board } = setup({ replacement });
    api.undo.mockImplementation((async () => ({ signalId: "sig-1", restored: null })) as never);
    await choose("Not for me");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(api.undo).toHaveBeenCalledWith("sig-1", { slot: 2, sessionId: "s-1" });
    expect(board.replace).toHaveBeenCalledTimes(1);
    expect(board.replace).toHaveBeenLastCalledWith(2, replacement);
  });

  it("Too mild at the heat ceiling adds the My rules hint with a way there (AC-04-13)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { navigate } = setup({ heatHint: true });
      await choose("Too mild");
      expect(toast().textContent).toContain("Noted: too mild. We'll bring more heat.");
      await act(async () => vi.advanceTimersByTime(5100));
      expect(toast().textContent).toContain("Want more heat? Change it in My rules.");
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "My rules" })));
      expect(navigate).toHaveBeenCalledWith(MY_RULES_HREF);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says Couldn't save when the signal fails, and changes nothing", async () => {
    const { board } = setup({}, { fail: true });
    await choose("Not for me");
    expect(toast().textContent).toContain("Couldn't save. Try again.");
    expect(board.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("Share hands the name, place and description to the share sheet, nothing else (AC-02-28, AC-09-10)", async () => {
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, "share", {
      value: share,
      configurable: true,
    });
    try {
      const { api } = setup();
      await choose("Share");
      expect(share).toHaveBeenCalledWith({
        title: "Test noodles",
        text: "Test noodles, from Japan.",
      });
      expect(api.send).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(navigator, "share");
    }
  });
});
