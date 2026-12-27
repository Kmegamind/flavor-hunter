// @vitest-environment jsdom
/**
 * The Today card's ⋯ menu on the shared answer scale (issue #251; docs/features/02-today.md AC-02-26, AC-02-27,
 * AC-02-36; 04-feedback.md AC-04-10, AC-04-11; DESIGN 5.10). Replaces the issue #71 menu tests (Too mild, Too heavy,
 * Save for later; AC-04-13 retired 2026-12-23).
 *
 * Interface these tests expect (proposed by the test writer; a rename goes through a test change request):
 *   `TodayCardMenu({ pick, place, board?, api?, pickerApi? })`: `api` is the card signal API (send / undo, as before),
 *   `pickerApi` the shared picker API (src/features/picker/api.ts), so the two picker chips open the shared
 *   `DishPicker` sheet (DESIGN 5.9a) with stand-ins in tests.
 *   Card signal answers: `replacement` (Not for me), `replacements: { slot, pick }[]` (Has something I don't eat),
 *   `already: "want_to_eat" | "liked"` (Save, nothing written). See src/server/signals/card-signals.test.ts.
 * The captions on the card ("Replaced {dish} · Undo", "Noted: {chip} · Undo") live on the Today screen and are checked
 * in e2e/card-menu.spec.ts.
 *
 * Coordinator defaults pending (spec.md Q1, Q2): Save's toasts; Not for me with no replacement.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CardSignalResult } from "../../server/signals/card-signals";
import type { TodayPickView } from "../../server/today/picks";
import { ToastProvider } from "../../ui";
import type { PickerApi } from "../picker/api";

import type { CardSignalApi } from "./api";
import { TodayCardMenu, type TodayBoard } from "./today-card-menu";

afterEach(cleanup);

const pick = (slot: number, name: string, dishId = `D-${slot}/ref`): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: null,
  isHomePick: false,
  dietaryRules: ["dairy_free"],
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
});

const MENU = [
  "Not for me",
  "Too spicy",
  "Too sweet",
  "Has something I don't eat",
  "Not the version I know",
  "Save to Want to eat",
  "Share",
  "Report this reason",
];

function setup(answer: Record<string, unknown> = {}, options: { fail?: boolean } = {}) {
  const api = {
    send: vi.fn(async () => {
      if (options.fail) throw new Error("offline");
      return { signalId: "sig-1", ...answer } as unknown as CardSignalResult;
    }),
    undo: vi.fn(async () => {}),
  } satisfies CardSignalApi;
  const pickerApi = {
    ingredients: vi.fn(async () => [
      { ingredient: "Pork belly", term: "pork", optional: false },
      { ingredient: "Spring onion", term: "spring onion", optional: true },
    ]),
    versions: vi.fn(async () => [{ versionId: "D-2/vegan", name: "Test noodles", variantLabel: "Vegan", versionNote: null }]),
    pickIngredient: vi.fn(async (_v: string, term: string) => ({ term })),
    pickVersion: vi.fn(async () => ({ choiceId: "choice-1" })),
    undoVersion: vi.fn(async () => {}),
  } satisfies PickerApi;
  const board: TodayBoard = { sessionId: "s-1", replace: vi.fn() };
  const original = pick(2, "Test noodles");
  render(
    <ToastProvider>
      <TodayCardMenu
        pick={original}
        place="Japan"
        board={board}
        api={api}
        {...({ pickerApi } as Record<string, unknown>)}
      />
    </ToastProvider>,
  );
  return { api, pickerApi, board, original };
}

const open = () => fireEvent.click(screen.getByRole("button", { name: "More for Test noodles" }));
const choose = async (name: string) => {
  open();
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name })));
};
const toastText = () => screen.queryByRole("status")?.textContent ?? "";
const toast = () => screen.getByRole("status");
/** The toast's message without its action button. */
const toastMessage = () => {
  const status = screen.getByRole("status");
  const buttons = within(status).queryAllByRole("button").map((b) => b.textContent ?? "");
  return buttons.reduce((text, b) => text.replace(b, ""), status.textContent ?? "").trim();
};
const tapUndo = async () => {
  const status = screen.getByRole("status");
  await act(async () => fireEvent.click(within(status).getByRole("button", { name: "Undo" })));
};

describe("TodayCardMenu items and groups (AC-02-26, DESIGN 5.10)", () => {
  it("offers the eight items in four groups, in order; Not for me in destructive style", () => {
    setup();
    const button = screen.getByRole("button", { name: "More for Test noodles" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    open();
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(MENU);
    const groups = screen.getAllByRole("group").map((g) => within(g).getAllByRole("menuitem").map((i) => i.textContent));
    expect(groups).toEqual([
      ["Not for me"],
      ["Too spicy", "Too sweet", "Has something I don't eat", "Not the version I know"],
      ["Save to Want to eat", "Share"],
      ["Report this reason"],
    ]);
    expect(screen.getByRole("menuitem", { name: "Not for me" }).className).toContain("text-destructive");
    expect(screen.queryByRole("menuitem", { name: "Too mild" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Too heavy" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Save for later" })).toBeNull();
  });

  it("moves with arrow keys (wrapping) and closes with Escape, returning focus to the button", () => {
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
});

describe("Too spicy and Too sweet: Wouldn't order with the chip, the card stays (AC-02-36, AC-04-10)", () => {
  it.each([
    ["Too spicy", "too_spicy", "Noted: too spicy."],
    ["Too sweet", "too_sweet", "Noted: too sweet."],
  ])("%s sends %s, keeps the card and shows the toast with Undo", async (label, signal, message) => {
    const { api, board } = setup();
    await choose(label);
    expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ signal, dishId: "D-2/ref", segment: "cook", slot: 2, sessionId: "s-1" }));
    expect(toastMessage()).toBe(message);
    expect(board.replace).not.toHaveBeenCalled();
    await tapUndo();
    expect(api.undo).toHaveBeenCalledWith("sig-1");
    expect(board.replace).not.toHaveBeenCalled();
  });
});

describe("Not for me (AC-02-27, AC-04-11)", () => {
  // Round 2 (coordinator 2026-12-27, #249 contract): Undo sends the card's slot and session and shows the server's
  // re-checked `restored`, never the remembered copy.
  it("sends not_for_me, swaps in the replacement, toasts with Undo; Undo undoes the answer and puts back the server's re-checked dish", async () => {
    const replacement = pick(2, "Next best", "NEXT/ref");
    const { api, board, original } = setup({ replacement });
    const restored = { ...pick(2, "Test noodles"), notes: [] };
    api.undo.mockImplementation((async () => ({ signalId: "sig-1", restored })) as never);
    await choose("Not for me");
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ signal: "not_for_me", dishId: "D-2/ref", segment: "cook", slot: 2, sessionId: "s-1" }),
    );
    expect(board.replace).toHaveBeenCalledWith(2, replacement);
    expect(toastText()).toContain("Got it. We'll show fewer dishes like this.");
    await tapUndo();
    expect(api.undo).toHaveBeenCalledWith("sig-1", { slot: 2, sessionId: "s-1" });
    expect((board.replace as ReturnType<typeof vi.fn>).mock.lastCall?.[1]).toBe(restored);
    expect((board.replace as ReturnType<typeof vi.fn>).mock.lastCall?.[1]).not.toBe(original);
  });

  it("[coordinator default, Q2] with no eligible replacement the card leaves; the toast still offers Undo, which brings back the server's re-checked dish", async () => {
    const { api, board, original } = setup({ replacement: null });
    const restored = { ...pick(2, "Test noodles"), notes: [] };
    api.undo.mockImplementation((async () => ({ signalId: "sig-1", restored })) as never);
    await choose("Not for me");
    expect(board.replace).toHaveBeenCalledWith(2, null);
    expect(toastText()).toContain("Got it. We'll show fewer dishes like this.");
    await tapUndo();
    expect(api.undo).toHaveBeenCalledWith("sig-1", { slot: 2, sessionId: "s-1" });
    expect((board.replace as ReturnType<typeof vi.fn>).mock.lastCall).toEqual([2, restored]);
    expect((board.replace as ReturnType<typeof vi.fn>).mock.lastCall?.[1]).not.toBe(original);
  });

  it("[safety] an undo answer without `restored` brings nothing back (fail closed, AC-02-43)", async () => {
    const { api, board } = setup({ replacement: null });
    api.undo.mockImplementation((async () => ({ signalId: "sig-1" })) as never);
    await choose("Not for me");
    await tapUndo();
    expect(board.replace).toHaveBeenCalledTimes(1);
    expect(board.replace).toHaveBeenLastCalledWith(2, null);
  });

  it("says Couldn't save when the signal fails, and changes nothing", async () => {
    const { board } = setup({}, { fail: true });
    await choose("Not for me");
    expect(toastText()).toContain("Couldn't save. Try again.");
    expect(board.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

// Tests from the Swipe batch (#249, issue 227), kept as written in the merge with #251.
describe("TodayCardMenu (AC-02-26, AC-02-36; Swipe batch)", () => {
  // AC-02-26 (revised 2026-12-23) and DESIGN 5.10 fix the groups: Not for me alone and first, the reason chips in
  // order, Share, Report this reason alone and last. Today batch round 2 (coordinator 2026-12-27): the Today menu is
  // #251's, so the two picker chips ARE in it (the #249 "no picker chip" stop-gap is superseded) and the old Too mild /
  // Too heavy / Save for later rows are gone.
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
    expect(groups[1]).toEqual(["Too spicy", "Too sweet", "Has something I don't eat", "Not the version I know"]);
    const all = groups.flat();
    for (const retired of ["Too mild", "Too heavy", "Save for later"]) expect(all).not.toContain(retired);
    expect(groups[2]).toContain("Share");
    expect(groups[3]).toEqual(["Report this reason"]);
    expect(screen.getByRole("menuitem", { name: "Not for me" }).className).toContain("text-destructive");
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

  // Round 2: the #249 rows for Too mild, Too heavy and Save for later are superseded by #251's menu (AC-02-26):
  // Too sweet and "Save to Want to eat" (AC-02-42) take their places; the intent (store, card stays, toast Undo) is kept.
  it.each([
    ["Too spicy", "too_spicy", "Noted: too spicy."],
    ["Too sweet", "too_sweet", "Noted: too sweet."],
    ["Save to Want to eat", "save", "Saved to Want to eat."],
  ])("%s stores %s, keeps the card and shows a toast with Undo (AC-04-10, AC-02-42)", async (label, signal, message) => {
    const { api, board } = setup();
    await choose(label);
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({
        signal,
        dishId: "D-2/ref",
        segment: "cook",
        slot: 2,
        sessionId: "s-1",
      }),
    );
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
});

describe("Has something I don't eat: the ingredient picker first (AC-02-36, AC-12-05) [safety]", () => {
  it("opens the ingredient picker for the shown version and sends nothing before a pick", async () => {
    const { api, pickerApi } = setup();
    await choose("Has something I don't eat");
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    expect(pickerApi.ingredients).toHaveBeenCalledWith("D-2/ref");
    expect(await within(dialog).findByRole("button", { name: /Pork belly/ })).toBeTruthy();
    expect(api.send).not.toHaveBeenCalled();
  });

  it("Cancel records nothing and shows nothing (no answer, no skip term, no toast)", async () => {
    const { api, pickerApi, board } = setup();
    await choose("Has something I don't eat");
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    await within(dialog).findByRole("button", { name: /Pork belly/ });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pickerApi.pickIngredient).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
    expect(board.replace).not.toHaveBeenCalled();
    expect(toastText()).toBe("");
  });

  it("a pick stores the skip term, then sends has_avoided; every replaced slot is swapped; toast with Undo", async () => {
    const next = pick(2, "Next best", "NEXT/ref");
    const other = pick(1, "Other cook dish", "OTHER/ref");
    const { api, pickerApi, board } = setup({
      replacements: [
        { slot: 2, pick: next },
        { slot: 1, pick: other },
      ],
    });
    await choose("Has something I don't eat");
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Pork belly/ })));
    expect(pickerApi.pickIngredient).toHaveBeenCalledWith("D-2/ref", "pork", "Pork belly");
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({ signal: "has_avoided", dishId: "D-2/ref", segment: "cook", slot: 2, sessionId: "s-1" }),
    );
    // The skip term is stored before the answer, so the server's re-check sees it (AC-07-18).
    expect(pickerApi.pickIngredient.mock.invocationCallOrder[0]!).toBeLessThan(api.send.mock.invocationCallOrder[0]!);
    expect(board.replace).toHaveBeenCalledWith(2, next);
    expect(board.replace).toHaveBeenCalledWith(1, other);
    expect(toastMessage()).toBe("Noted: has something I don't eat.");
  });

  it("Undo removes the answer but keeps the skip term: replaced dishes do not come back (AC-12-08)", async () => {
    const next = pick(2, "Next best", "NEXT/ref");
    const { api, board } = setup({ replacements: [{ slot: 2, pick: next }] });
    await choose("Has something I don't eat");
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Pork belly/ })));
    const replaced = (board.replace as ReturnType<typeof vi.fn>).mock.calls.length;
    await tapUndo();
    expect(api.undo).toHaveBeenCalledWith("sig-1");
    expect((board.replace as ReturnType<typeof vi.fn>).mock.calls.length).toBe(replaced);
  });
});

describe("Not the version I know: the version picker first, no answer (AC-02-36, AC-12-05, AC-12-24)", () => {
  it("Cancel records nothing and shows nothing", async () => {
    const { api, pickerApi, board } = setup();
    await choose("Not the version I know");
    const dialog = await screen.findByRole("dialog", { name: "Which version do you know?" });
    expect(pickerApi.versions).toHaveBeenCalledWith("D-2/ref");
    await within(dialog).findByRole("button", { name: /Vegan/ });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    expect(pickerApi.pickVersion).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
    expect(board.replace).not.toHaveBeenCalled();
    expect(toastText()).toBe("");
  });

  // Round 2 [safety] (review-safety 1, review-design 2, review-correctness 8): the switched card is the server-built
  // TodayPickView of the picked version (its notes, risks and diet tags; AC-07-04, AC-07-12, AC-07-15), never a copy
  // of the old card with a new id. Pinned: `pickerApi.pickVersion(versionId, pickedVersionId, { slot, segment,
  // sessionId })` answers `{ choiceId, pick }`; the card shows exactly `pick`.
  it("a pick stores the version choice with the card's slot, sends no answer, and shows exactly the server's card for the picked version", async () => {
    const { api, pickerApi, board, original } = setup();
    const serverPick: TodayPickView = {
      ...pick(2, "Test noodles", "D-2/vegan"),
      notes: [{ rule: "pork_free", text: "Ask for it without the pork." }] as unknown as TodayPickView["notes"],
      dish: { ...pick(2, "Test noodles", "D-2/vegan").dish, variantLabel: "Vegan", hiddenIngredientRisks: "Fish sauce in the broth." },
    };
    pickerApi.pickVersion.mockImplementation((async () => ({ choiceId: "choice-1", pick: serverPick })) as never);
    await choose("Not the version I know");
    const dialog = await screen.findByRole("dialog", { name: "Which version do you know?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Vegan/ })));
    expect(pickerApi.pickVersion).toHaveBeenCalledWith(
      "D-2/ref",
      "D-2/vegan",
      expect.objectContaining({ slot: 2, segment: "cook", sessionId: "s-1" }),
    );
    expect(api.send).not.toHaveBeenCalled();
    expect(board.replace).toHaveBeenCalledTimes(1);
    const shown = (board.replace as ReturnType<typeof vi.fn>).mock.lastCall;
    expect(shown?.[0]).toBe(2);
    expect(shown?.[1]).toBe(serverPick);
    expect(shown?.[1]).not.toMatchObject({ dish: { hiddenIngredientRisks: original.dish.hiddenIngredientRisks } });
  });
});

describe("[coordinator default pending, Q1] Save to Want to eat", () => {
  it('sends save, keeps the card, toasts "Saved to Want to eat." with Undo; Undo undoes the save', async () => {
    const { api, board } = setup({ signalId: "row-1" });
    await choose("Save to Want to eat");
    expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ signal: "save", dishId: "D-2/ref", segment: "cook", slot: 2, sessionId: "s-1" }));
    expect(toastMessage()).toBe("Saved to Want to eat.");
    expect(board.replace).not.toHaveBeenCalled();
    await tapUndo();
    expect(api.undo).toHaveBeenCalledWith("row-1");
  });

  it.each([
    ["want_to_eat", "Already in Want to eat."],
    ["liked", "Already in Liked."],
  ])("already on %s: the toast says %s with no Undo", async (already, message) => {
    const { board } = setup({ signalId: undefined, already });
    await choose("Save to Want to eat");
    expect(toastMessage()).toBe(message);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(board.replace).not.toHaveBeenCalled();
  });
});

describe("Share (AC-02-28, AC-09-10)", () => {
  it("hands the name and place to the share sheet and stores nothing", async () => {
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    try {
      const { api } = setup();
      await choose("Share");
      expect(share).toHaveBeenCalledWith({ title: "Test noodles", text: "Test noodles, from Japan." });
      expect(api.send).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(navigator, "share");
    }
  });
});
