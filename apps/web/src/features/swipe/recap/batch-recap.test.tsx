// @vitest-environment jsdom
/**
 * Issue #249: the batch recap on the real Swipe screen with a fake Swipe API and a fake picker API.
 *
 * Specs: docs/features/03-swipe.md AC-03-17, AC-03-33, AC-03-34 and open questions 5 and 6 (closed 2026-12-25);
 * docs/features/12-taste-model.md AC-12-05, AC-12-08; docs/DESIGN.md 5.8a "Batch recap".
 *
 * Pinned interface (see .agent-handoff/swipe/tests.md):
 *   - The recap shows when the batch view has every card answered (`swiped === total`): after the last card's answer,
 *     and on a resumed batch (AC-03-05). Nothing is applied before Done.
 *   - Piles: four `h2` headers (label only, after an icon) in the order Crave, Would order, Wouldn't order,
 *     No impression; each pile is a `list` labelled by its header (`aria-labelledby`), so `getByRole("list",
 *     { name: /Crave$/ })` finds it. Rows: a button named "{dish}, {pile}" with `aria-haspopup="menu"`.
 *   - `SwipeApi.done({ batchId, answers })` sends one entry per recap dish (an `eat` card is not in the recap), in
 *     position order: `{ position, action, chips, wantToEat, skipTerms }`, chips from the shared ids `too_spicy`,
 *     `too_sweet`, `has_avoided`, `other_version`, `dont_show`; `skipTerms` is `{ term, ingredient }[]`.
 *   - `SwipeScreen` takes `pickerApi?: PickerApi` (src/features/picker/api.ts) for the two picker chips. In the recap an
 *     ingredient pick is not written when it is confirmed: it travels with Done, and only if its chip is still on
 *     (03 open question 6, closed 2026-12-25), so `pickerApi.pickIngredient` is never called by the recap.
 * Synthetic dishes only.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import type { DishCardModel } from "../../dish-card/dish-card";
import type { PickerApi } from "../../picker/api";
import type { PicksRefreshedView } from "../refreshed/model";
import { SwipeScreen, type SwipeApi, type SwipeApiResult } from "../stack/swipe-screen";
import type { SwipeDeckCard, SwipeStoredAction, SwipeView } from "../stack/types";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.animate ??= function () {
    return { finished: Promise.resolve(), cancel: () => {} } as unknown as Animation;
  };
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

const NAMES = ["Test stew", "Test pie", "Test soup", "Test bake", "Test curry"];

const model = (name: string): DishCardModel => ({
  name,
  nativeName: null,
  description: "A main dish.",
  emoji: null,
  tileHue: 200,
  place: { name: "Testland", flag: null },
  tag: null,
  meta: null,
  reason: "",
  flavourRows: [],
});

const deckCard = (position: number, action: SwipeStoredAction | null): SwipeDeckCard => ({
  position,
  dishId: `D-${position}`,
  action,
  card: model(NAMES[position - 1]!),
  diet: { rules: [], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
});

/** Positions 1-5: Crave, Would order, Wouldn't order, No impression, I'm eating this now. */
const ANSWERS: readonly SwipeStoredAction[] = ["crave", "would_order", "wouldnt_order", "no_impression", "eat"];

const answeredBatch = (answers: readonly (SwipeStoredAction | null)[] = ANSWERS): SwipeView => ({
  kind: "batch",
  batchId: "b",
  cards: answers.map((a, i) => deckCard(i + 1, a)),
  total: answers.length,
  swiped: answers.filter((a) => a !== null).length,
  canUndo: true,
  firstBatch: false,
});

const CHANGED: PicksRefreshedView = {
  steady: false,
  lines: ["New in your taste profile: Sweet-savory sauce.", "More like Test stew in your picks."],
} as unknown as PicksRefreshedView;

type DoneBody = { batchId: string; answers: readonly Record<string, unknown>[] };

function fakeApi(options: { doneFails?: boolean; holdDone?: boolean } = {}) {
  let release: (r: SwipeApiResult) => void = () => {};
  const api = {
    act: vi.fn(
      async (body: { position: number; action: string }): Promise<SwipeApiResult> => ({
        ok: true,
        state: {
          kind: "batch",
          batchId: "b",
          cards: NAMES.map((_, i) => ({
            position: i + 1,
            action: (i + 1 <= body.position ? (i + 1 === body.position ? body.action : ANSWERS[i]) : null) as SwipeDeckCard["action"],
          })),
          swiped: body.position,
          canUndo: true,
        },
      }),
    ),
    undo: vi.fn(async (): Promise<SwipeApiResult> => ({ ok: false, stale: false })),
    done: vi.fn((body: DoneBody): Promise<SwipeApiResult> => {
      if (body.batchId !== "b") return Promise.resolve({ ok: false, stale: true });
      if (options.holdDone) return new Promise((resolve) => (release = resolve));
      if (options.doneFails) return Promise.resolve({ ok: false, stale: false });
      return Promise.resolve({ ok: true, state: { kind: "applied", refresh: CHANGED } } as SwipeApiResult);
    }),
    refreshedChoice: vi.fn(async () => {}),
  };
  return { api, release: (r: SwipeApiResult) => release(r) };
}

function fakePicker(): PickerApi & { [K in keyof PickerApi]: ReturnType<typeof vi.fn> } {
  return {
    ingredients: vi.fn(async () => [
      { ingredient: "Peanuts", term: "peanut", optional: false },
      { ingredient: "Cilantro", term: "cilantro", optional: true },
    ]),
    versions: vi.fn(async () => [{ versionId: "D-3/other", name: "Test soup", variantLabel: "Clear" }]),
    pickIngredient: vi.fn(async (_v: string, term: string) => ({ term })),
    pickVersion: vi.fn(async () => ({ choiceId: "choice-1" })),
    undoVersion: vi.fn(async () => {}),
  } as never;
}

async function renderRecap(view: SwipeView = answeredBatch(), options: Parameters<typeof fakeApi>[0] = {}) {
  const { api, release } = fakeApi(options);
  const picker = fakePicker();
  render(<SwipeScreen initial={view} api={api as unknown as SwipeApi} pickerApi={picker} />);
  await act(async () => {});
  return { api, picker, release };
}

const label = (el: HTMLElement) => (el.textContent ?? "").replace(/^[^A-Za-z]+/, "").trim();
const pile = (name: RegExp) => screen.getByRole("list", { name });
const CRAVE = /Crave$/;
const WOULD = /Would order$/;
const WOULDNT = /Wouldn't order$/;
const NONE = /No impression$/;
const rowsIn = (name: RegExp) =>
  within(pile(name))
    .queryAllByRole("button", { name: /, (Crave|Would order|Wouldn't order|No impression)$/ })
    .map((b) => b.getAttribute("aria-label") ?? b.textContent);
const doneButton = () => screen.getByRole("button", { name: "Done" });
const lastDone = (api: ReturnType<typeof fakeApi>["api"]) => api.done.mock.calls.at(-1)![0] as DoneBody;

async function moveByMenu(dish: string, from: string, to: RegExp) {
  const row = screen.getByRole("button", { name: `${dish}, ${from}` });
  await act(async () => fireEvent.click(row));
  const menu = screen.getByRole("menu");
  await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: to })));
}

describe("the recap shows at the end of the batch, before anything is applied (AC-03-17, AC-03-33)", () => {
  it("the last card's answer opens the recap, not Picks Refreshed and not the out-of-cards state", async () => {
    const { api } = await renderRecap(answeredBatch(["crave", "would_order", "wouldnt_order", "no_impression", null]));
    await act(async () => fireEvent.click(within(screen.getByRole("group", { name: "Swipe actions" })).getByRole("button", { name: "Would order" })));
    expect(api.act).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("heading", { level: 2 }).map(label)).toEqual([
      "Crave",
      "Would order",
      "Wouldn't order",
      "No impression",
    ]);
    expect(api.done).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Picks refreshed" })).toBeNull();
    expect(screen.queryByText("You've seen everything for now.")).toBeNull();
  });

  it("a resumed batch with every card answered opens on the recap (AC-03-05)", async () => {
    await renderRecap();
    expect(screen.getAllByRole("heading", { level: 2 }).map(label)).toEqual([
      "Crave",
      "Would order",
      "Wouldn't order",
      "No impression",
    ]);
    expect(screen.queryByTestId("swipe-top-card")).toBeNull();
    expect(screen.queryByText("You've seen everything for now.")).toBeNull();
  });
});

describe("four piles titled only with their labels, and one Done button (AC-03-33; DESIGN 5.8a)", () => {
  it("lists each dish in the pile of its answer; an I'm eating this now card is not listed (03 open question 5)", async () => {
    await renderRecap();
    expect(rowsIn(CRAVE)).toEqual(["Test stew, Crave"]);
    expect(rowsIn(WOULD)).toEqual(["Test pie, Would order"]);
    expect(rowsIn(WOULDNT)).toEqual(["Test soup, Wouldn't order"]);
    expect(rowsIn(NONE)).toEqual(["Test bake, No impression"]);
    expect(screen.queryByText("Test curry")).toBeNull();
  });

  it("headers carry no count or helper sentence; Undo is hidden; Done is the only button outside the rows", async () => {
    await renderRecap();
    for (const h of screen.getAllByRole("heading", { level: 2 })) expect(h.textContent).not.toMatch(/\d/);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Swipe actions" })).toBeNull();
    expect(doneButton()).toBeTruthy();
  });

  it("each row button opens a menu and says so (aria-haspopup menu)", async () => {
    await renderRecap();
    expect(screen.getByRole("button", { name: "Test pie, Would order" }).getAttribute("aria-haspopup")).toBe("menu");
  });

  it("an empty pile keeps its header and its list, so it stays a drop target", async () => {
    await renderRecap(answeredBatch(["would_order", "would_order", "would_order", "would_order", "would_order"]));
    for (const name of [CRAVE, WOULD, WOULDNT, NONE]) expect(pile(name)).toBeTruthy();
    expect(rowsIn(CRAVE)).toEqual([]);
  });

  it("on entry, focus moves to the first pile header (DESIGN 5.8a Accessibility)", async () => {
    await renderRecap();
    expect(document.activeElement).toBe(screen.getAllByRole("heading", { level: 2 })[0]);
  });
});

describe("moving a dish replaces its answer before the batch is applied (AC-03-33, AC-12-08)", () => {
  it("the star on a Would order dish moves it to Crave; the lit star moves it back (same toggle as the card)", async () => {
    await renderRecap();
    const outline = screen.getByRole("button", { name: "Move Test pie to Crave" });
    expect(outline.getAttribute("aria-pressed")).not.toBe("true");
    await act(async () => fireEvent.click(outline));
    expect([...rowsIn(CRAVE)].sort()).toEqual(["Test pie, Crave", "Test stew, Crave"]);
    expect(rowsIn(WOULD)).toEqual([]);
    const lit = screen.getByRole("button", { name: "Move Test pie to Would order" });
    expect(lit.getAttribute("aria-pressed")).toBe("true");
    await act(async () => fireEvent.click(lit));
    expect(rowsIn(WOULD)).toEqual(["Test pie, Would order"]);
    expect(rowsIn(CRAVE)).toEqual(["Test stew, Crave"]);
  });

  it("only Would order and Crave rows carry a star; no other row has a trailing control", async () => {
    await renderRecap();
    expect(within(pile(WOULDNT)).queryByRole("button", { name: /^Move / })).toBeNull();
    expect(within(pile(NONE)).queryByRole("button", { name: /^Move / })).toBeNull();
  });

  // A native button turns Enter and Space into a click; jsdom does not, so the click stands in for them here and
  // e2e/batch-recap.spec.ts presses the real keys.
  it("keyboard and screen reader alternative to drag: activating a row opens a menu of the three other piles", async () => {
    await renderRecap();
    const row = screen.getByRole("button", { name: "Test bake, No impression" });
    expect(row.tagName).toBe("BUTTON");
    await act(async () => fireEvent.click(row));
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem").map(label);
    expect(items).toEqual(["Crave", "Would order", "Wouldn't order"]);
  });

  it("choosing a pile in the menu moves the dish to the top of that pile, keeps focus on it and announces the move", async () => {
    await renderRecap();
    await moveByMenu("Test bake", "No impression", CRAVE);
    expect(rowsIn(CRAVE)[0]).toBe("Test bake, Crave");
    expect(rowsIn(NONE)).toEqual([]);
    const moved = screen.getByRole("button", { name: "Test bake, Crave" });
    expect(document.activeElement).toBe(moved);
    const live = screen.getByText("Test bake moved to Crave");
    expect(live.closest('[aria-live="polite"]')).not.toBeNull();
  });

  it("Done sends the moved answer in place of the swiped one, once, for every recap dish (AC-03-17)", async () => {
    const { api } = await renderRecap();
    await moveByMenu("Test stew", "Crave", WOULDNT);
    await act(async () => fireEvent.click(doneButton()));
    expect(api.done).toHaveBeenCalledOnce();
    const body = lastDone(api);
    expect(body.batchId).toBe("b");
    expect(body.answers).toEqual([
      { position: 1, action: "wouldnt_order", chips: [], wantToEat: false, skipTerms: [] },
      { position: 2, action: "would_order", chips: [], wantToEat: false, skipTerms: [] },
      { position: 3, action: "wouldnt_order", chips: [], wantToEat: false, skipTerms: [] },
      { position: 4, action: "no_impression", chips: [], wantToEat: false, skipTerms: [] },
    ]);
    // No answer goes out while the user moves dishes: only Done applies (AC-03-17).
    expect(api.act).not.toHaveBeenCalled();
  });
});

describe("reason chips under Wouldn't order and + Want to eat under No impression (AC-03-34; DESIGN 5.8a)", () => {
  const CHIPS = ["Too spicy", "Too sweet", "Has something I don't eat", "Not the version I know", "Don't show again"];

  it("a Wouldn't order row shows the five chips with no heading, all off; no other pile shows them", async () => {
    await renderRecap();
    const row = within(pile(WOULDNT));
    for (const chip of CHIPS) expect(row.getByRole("button", { name: chip }).getAttribute("aria-pressed")).toBe("false");
    for (const other of [CRAVE, WOULD, NONE]) {
      for (const chip of CHIPS) expect(within(pile(other)).queryByRole("button", { name: chip })).toBeNull();
    }
  });

  it("a No impression row shows one + Want to eat toggle and no reason chip", async () => {
    await renderRecap();
    const want = within(pile(NONE)).getByRole("button", { name: /Want to eat/ });
    expect(want.getAttribute("aria-pressed")).toBe("false");
    expect(within(pile(NONE)).queryByRole("button", { name: "Too spicy" })).toBeNull();
    for (const other of [CRAVE, WOULD, WOULDNT]) {
      expect(within(pile(other)).queryByRole("button", { name: /Want to eat/ })).toBeNull();
    }
  });

  it("toggle chips map to the engine's chip ids at Done; several may be on (AC-12-05)", async () => {
    const { api } = await renderRecap();
    const row = within(pile(WOULDNT));
    await act(async () => fireEvent.click(row.getByRole("button", { name: "Too spicy" })));
    await act(async () => fireEvent.click(row.getByRole("button", { name: "Don't show again" })));
    expect(row.getByRole("button", { name: "Too spicy" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => fireEvent.click(within(pile(NONE)).getByRole("button", { name: /Want to eat/ })));
    await act(async () => fireEvent.click(doneButton()));
    const answers = lastDone(api).answers;
    expect(answers.find((a) => a.position === 3)).toEqual({
      position: 3,
      action: "wouldnt_order",
      chips: ["too_spicy", "dont_show"],
      wantToEat: false,
      skipTerms: [],
    });
    expect(answers.find((a) => a.position === 4)).toEqual({
      position: 4,
      action: "no_impression",
      chips: [],
      wantToEat: true,
      skipTerms: [],
    });
  });

  it("Too sweet maps to too_sweet; a chip tapped twice is off again", async () => {
    const { api } = await renderRecap();
    const row = within(pile(WOULDNT));
    await act(async () => fireEvent.click(row.getByRole("button", { name: "Too sweet" })));
    await act(async () => fireEvent.click(row.getByRole("button", { name: "Too spicy" })));
    await act(async () => fireEvent.click(row.getByRole("button", { name: "Too spicy" })));
    await act(async () => fireEvent.click(doneButton()));
    expect(lastDone(api).answers.find((a) => a.position === 3)?.chips).toEqual(["too_sweet"]);
  });

  it("a move clears chips that do not apply to the new pile, and they do not come back on a move back (AC-03-33)", async () => {
    const { api } = await renderRecap();
    await act(async () => fireEvent.click(within(pile(WOULDNT)).getByRole("button", { name: "Too spicy" })));
    await act(async () => fireEvent.click(within(pile(NONE)).getByRole("button", { name: /Want to eat/ })));
    await moveByMenu("Test soup", "Wouldn't order", WOULD);
    await moveByMenu("Test bake", "No impression", CRAVE);
    // Move back before Done: Done dismisses the recap (AC-03-17, pinned interface 9).
    await moveByMenu("Test soup", "Would order", WOULDNT);
    expect(within(pile(WOULDNT)).getByRole("button", { name: "Too spicy" }).getAttribute("aria-pressed")).toBe("false");

    await act(async () => fireEvent.click(doneButton()));
    const answers = lastDone(api).answers;
    expect(answers.find((a) => a.position === 3)).toMatchObject({ action: "wouldnt_order", chips: [], wantToEat: false });
    expect(answers.find((a) => a.position === 4)).toMatchObject({ action: "crave", chips: [], wantToEat: false });
  });

  it("Has something I don't eat opens the ingredient picker; a confirmed pick travels with Done, not before (03 open question 6)", async () => {
    const { api, picker } = await renderRecap();
    await act(async () => fireEvent.click(within(pile(WOULDNT)).getByRole("button", { name: "Has something I don't eat" })));
    expect(picker.ingredients).toHaveBeenCalledWith("D-3");
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Peanuts/ })));
    expect(screen.queryByRole("dialog", { name: "What don't you eat?" })).toBeNull();
    expect(within(pile(WOULDNT)).getByRole("button", { name: "Has something I don't eat" }).getAttribute("aria-pressed")).toBe("true");
    // Not written yet: the skip term joins at Done (AC-03-17), only if the chip is still on.
    expect(picker.pickIngredient).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(doneButton()));
    expect(lastDone(api).answers.find((a) => a.position === 3)).toEqual({
      position: 3,
      action: "wouldnt_order",
      chips: ["has_avoided"],
      wantToEat: false,
      skipTerms: [{ term: "peanut", ingredient: "Peanuts" }],
    });
    expect(picker.pickIngredient).not.toHaveBeenCalled();
  });

  it("an ingredient chip cleared by a pile move adds no skip term at Done (03 open question 6, AC-12-08)", async () => {
    const { api, picker } = await renderRecap();
    await act(async () => fireEvent.click(within(pile(WOULDNT)).getByRole("button", { name: "Has something I don't eat" })));
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Peanuts/ })));
    await moveByMenu("Test soup", "Wouldn't order", NONE);
    await act(async () => fireEvent.click(doneButton()));
    expect(lastDone(api).answers.find((a) => a.position === 3)).toEqual({
      position: 3,
      action: "no_impression",
      chips: [],
      wantToEat: false,
      skipTerms: [],
    });
    expect(picker.pickIngredient).not.toHaveBeenCalled();
  });

  it("cancelling the ingredient picker records nothing: the chip stays off (AC-12-05)", async () => {
    const { api } = await renderRecap();
    await act(async () => fireEvent.click(within(pile(WOULDNT)).getByRole("button", { name: "Has something I don't eat" })));
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    expect(within(pile(WOULDNT)).getByRole("button", { name: "Has something I don't eat" }).getAttribute("aria-pressed")).toBe("false");
    await act(async () => fireEvent.click(doneButton()));
    expect(lastDone(api).answers.find((a) => a.position === 3)).toMatchObject({ chips: [], skipTerms: [] });
  });

  it("Not the version I know opens the version picker; cancelling it records nothing (AC-03-34, AC-12-05)", async () => {
    const { api, picker } = await renderRecap();
    await act(async () => fireEvent.click(within(pile(WOULDNT)).getByRole("button", { name: "Not the version I know" })));
    expect(picker.versions).toHaveBeenCalledWith("D-3");
    const dialog = await screen.findByRole("dialog", { name: "Which version do you know?" });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    expect(picker.pickVersion).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(doneButton()));
    expect(lastDone(api).answers.find((a) => a.position === 3)).toMatchObject({ chips: [] });
  });

  // Coordinator-confirmed default (2026-12-27, tests.md open question 1): in the recap a confirmed version pick is not
  // written on confirm; it travels with Done as `versionId`, only while "Not the version I know" is still on (AC-12-05).
  async function pickVersionInRecap() {
    await act(async () => fireEvent.click(within(pile(WOULDNT)).getByRole("button", { name: "Not the version I know" })));
    const dialog = await screen.findByRole("dialog", { name: "Which version do you know?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Test soup \(Clear\)/ })));
    expect(screen.queryByRole("dialog", { name: "Which version do you know?" })).toBeNull();
  }

  it("a confirmed version pick turns the chip on and travels with Done, not before (AC-12-05, default 2026-12-27)", async () => {
    const { api, picker } = await renderRecap();
    await pickVersionInRecap();
    expect(within(pile(WOULDNT)).getByRole("button", { name: "Not the version I know" }).getAttribute("aria-pressed")).toBe("true");
    expect(picker.pickVersion).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(doneButton()));
    expect(lastDone(api).answers.find((a) => a.position === 3)).toMatchObject({
      position: 3,
      action: "wouldnt_order",
      chips: ["other_version"],
      versionId: "D-3/other",
    });
    expect(picker.pickVersion).not.toHaveBeenCalled();
  });

  it("a version pick whose chip is turned off before Done is not sent (AC-12-05, default 2026-12-27)", async () => {
    const { api, picker } = await renderRecap();
    await pickVersionInRecap();
    await act(async () => fireEvent.click(within(pile(WOULDNT)).getByRole("button", { name: "Not the version I know" })));
    await act(async () => fireEvent.click(doneButton()));
    const answer = lastDone(api).answers.find((a) => a.position === 3)!;
    expect(answer).toMatchObject({ action: "wouldnt_order", chips: [] });
    expect(answer.versionId).toBeUndefined();
    expect(picker.pickVersion).not.toHaveBeenCalled();
  });

  it("a version pick cleared by a pile move is not sent, and does not come back on a move back (AC-03-33, AC-12-05)", async () => {
    const { api, picker } = await renderRecap();
    await pickVersionInRecap();
    await moveByMenu("Test soup", "Wouldn't order", WOULD);
    await moveByMenu("Test soup", "Would order", WOULDNT);
    expect(within(pile(WOULDNT)).getByRole("button", { name: "Not the version I know" }).getAttribute("aria-pressed")).toBe("false");
    await act(async () => fireEvent.click(doneButton()));
    const answer = lastDone(api).answers.find((a) => a.position === 3)!;
    expect(answer).toMatchObject({ action: "wouldnt_order", chips: [] });
    expect(answer.versionId).toBeUndefined();
    expect(picker.pickVersion).not.toHaveBeenCalled();
  });
});

describe("Done applies the final answers in one update, then Picks Refreshed (AC-03-17; DESIGN 5.8a Done, 6.6)", () => {
  it("while saving, Done is disabled with its label kept; a second tap sends nothing", async () => {
    const { api, release } = await renderRecap(answeredBatch(), { holdDone: true });
    await act(async () => fireEvent.click(doneButton()));
    const button = doneButton();
    expect(button.textContent).toContain("Done");
    expect(button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true").toBe(true);
    await act(async () => fireEvent.click(button));
    expect(api.done).toHaveBeenCalledOnce();
    await act(async () => release({ ok: true, state: { kind: "applied", refresh: CHANGED } } as SwipeApiResult));
    expect(screen.getByRole("dialog", { name: "Picks refreshed" })).toBeTruthy();
  });

  it("after Done is saved, the Picks Refreshed sheet shows with the server's change lines", async () => {
    await renderRecap();
    await act(async () => fireEvent.click(doneButton()));
    const sheet = screen.getByRole("dialog", { name: "Picks refreshed" });
    expect(within(sheet).getByText("New in your taste profile: Sweet-savory sauce.")).toBeTruthy();
    expect(within(sheet).getByText("More like Test stew in your picks.")).toBeTruthy();
  });

  it("when Done fails: the toast says so and the recap stays as it was, moves and chips kept", async () => {
    const { api } = await renderRecap(answeredBatch(), { doneFails: true });
    await act(async () => fireEvent.click(within(pile(WOULDNT)).getByRole("button", { name: "Too spicy" })));
    await moveByMenu("Test pie", "Would order", CRAVE);
    await act(async () => fireEvent.click(doneButton()));
    expect(screen.getByText("Couldn't save your answers. Try again.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Picks refreshed" })).toBeNull();
    expect(rowsIn(CRAVE)).toContain("Test pie, Crave");
    expect(within(pile(WOULDNT)).getByRole("button", { name: "Too spicy" }).getAttribute("aria-pressed")).toBe("true");
    expect(doneButton().hasAttribute("disabled")).toBe(false);
    expect(api.done).toHaveBeenCalledOnce();
  });
});

// Round 2 (coordinator default 2026-12-27, AC-03-37): on one dish a confirmed "Not the version I know" and "Don't show
// again" turn each other off, last tap wins; "Has something I don't eat" stays combinable with either.
describe("Not the version I know and Don't show again turn each other off (AC-03-37; DESIGN 5.8a chips)", () => {
  const chip = (name: string) => within(pile(WOULDNT)).getByRole("button", { name });
  const pressed = (name: string) => chip(name).getAttribute("aria-pressed");

  async function confirmVersion() {
    await act(async () => fireEvent.click(chip("Not the version I know")));
    const dialog = await screen.findByRole("dialog", { name: "Which version do you know?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Test soup \(Clear\)/ })));
  }
  async function confirmIngredient() {
    await act(async () => fireEvent.click(chip("Has something I don't eat")));
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Peanuts/ })));
  }

  it("version confirmed, then Don't show again: the version chip turns off and its pick is dropped", async () => {
    const { api } = await renderRecap();
    await confirmVersion();
    expect(pressed("Not the version I know")).toBe("true");
    await act(async () => fireEvent.click(chip("Don't show again")));
    expect(pressed("Don't show again")).toBe("true");
    expect(pressed("Not the version I know")).toBe("false");
    await act(async () => fireEvent.click(doneButton()));
    const answer = lastDone(api).answers.find((a) => a.position === 3)!;
    expect(answer).toMatchObject({ action: "wouldnt_order", chips: ["dont_show"] });
    expect(answer.versionId).toBeUndefined();
  });

  it("Don't show again on, then a version confirmed: Don't show again turns off", async () => {
    const { api } = await renderRecap();
    await act(async () => fireEvent.click(chip("Don't show again")));
    await confirmVersion();
    expect(pressed("Not the version I know")).toBe("true");
    expect(pressed("Don't show again")).toBe("false");
    await act(async () => fireEvent.click(doneButton()));
    const answer = lastDone(api).answers.find((a) => a.position === 3)!;
    expect(answer).toMatchObject({ action: "wouldnt_order", chips: ["other_version"], versionId: "D-3/other" });
    expect(answer.chips).not.toContain("dont_show");
  });

  it("Don't show again stays on when the version picker is cancelled (nothing confirmed, AC-12-05)", async () => {
    const { api } = await renderRecap();
    await act(async () => fireEvent.click(chip("Don't show again")));
    await act(async () => fireEvent.click(chip("Not the version I know")));
    const dialog = await screen.findByRole("dialog", { name: "Which version do you know?" });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    expect(pressed("Don't show again")).toBe("true");
    expect(pressed("Not the version I know")).toBe("false");
    await act(async () => fireEvent.click(doneButton()));
    expect(lastDone(api).answers.find((a) => a.position === 3)).toMatchObject({ chips: ["dont_show"] });
  });

  it("Has something I don't eat stays on with Don't show again, and with a confirmed version", async () => {
    const first = await renderRecap();
    await confirmIngredient();
    await act(async () => fireEvent.click(chip("Don't show again")));
    expect(pressed("Has something I don't eat")).toBe("true");
    expect(pressed("Don't show again")).toBe("true");
    await act(async () => fireEvent.click(doneButton()));
    const withDontShow = lastDone(first.api).answers.find((a) => a.position === 3)!;
    expect([...(withDontShow.chips as string[])].sort()).toEqual(["dont_show", "has_avoided"]);
    expect(withDontShow.skipTerms).toEqual([{ term: "peanut", ingredient: "Peanuts" }]);
    cleanup();

    const second = await renderRecap();
    await confirmIngredient();
    await confirmVersion();
    expect(pressed("Has something I don't eat")).toBe("true");
    expect(pressed("Not the version I know")).toBe("true");
    await act(async () => fireEvent.click(doneButton()));
    const withVersion = lastDone(second.api).answers.find((a) => a.position === 3)!;
    expect([...(withVersion.chips as string[])].sort()).toEqual(["has_avoided", "other_version"]);
    expect(withVersion).toMatchObject({ versionId: "D-3/other", skipTerms: [{ term: "peanut", ingredient: "Peanuts" }] });
  });
});

// Round 2, design review finding 4 (DESIGN 5.8a "after a move, focus stays on the moved row", DESIGN 8): the star
// press moves the row to another pile; focus must not drop to the page body.
describe("focus after a star press (DESIGN 5.8a, 8)", () => {
  it.each([
    ["Move Test pie to Crave", "Test pie, Crave", "Move Test pie to Would order"],
    ["Move Test stew to Would order", "Test stew, Would order", "Move Test stew to Crave"],
  ])("pressing %s keeps focus on the moved row or its star in the new pile", async (star, movedRow, newStar) => {
    await renderRecap();
    const button = screen.getByRole("button", { name: star });
    button.focus();
    await act(async () => fireEvent.click(button));
    const active = document.activeElement;
    expect(active).not.toBe(document.body);
    expect([screen.getByRole("button", { name: movedRow }), screen.getByRole("button", { name: newStar })]).toContain(active);
  });
});
