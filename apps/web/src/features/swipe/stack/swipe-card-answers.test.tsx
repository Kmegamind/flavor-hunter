// @vitest-environment jsdom
/**
 * Issue #248: the new Swipe card answers on the real Swipe screen with a fake Swipe API.
 *
 * Specs: docs/features/03-swipe.md AC-03-07, AC-03-08, AC-03-09, AC-03-12, AC-03-31, AC-03-32 (revised 2026-12-23;
 * AC-03-07 and AC-03-08 again 2026-12-28, polish A2: only left/right drags answer), AC-03-21 and AC-03-35 (retired);
 * docs/DESIGN.md 5.8 "Swipe card and actions".
 *
 * Pinned interface (see .agent-handoff/248/tests.md):
 *   - SwipeActionKind = "crave" | "would_order" | "wouldnt_order" | "no_impression" | "eat"; the API body carries it.
 *   - SwipeBatchView.firstBatch: boolean (the user's first batch ever, the whole batch); `firstVisit` is gone.
 *   - The action row (group "Swipe actions") holds exactly three buttons, in order: "Wouldn't order", "No impression",
 *     "Would order". The ★ "Crave" button sits on the top card (`data-testid="swipe-crave-star"`), a sibling of the
 *     card's "Details for {dish}" button, not nested in it.
 *   - Edge labels are retired (AC-03-35, polish A2): no `swipe-edge-label` test id and no `[data-edge]` element on the
 *     top card or the peek, in the first batch or any later one.
 * Synthetic dishes only.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import type { DishCardModel } from "../../dish-card/dish-card";
import { SwipeScreen, type SwipeApi, type SwipeApiResult } from "./swipe-screen";
import type { SwipeDeckCard, SwipeView } from "./types";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  // jsdom has no Web Animations API: every animation finishes at once.
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.animate ??= function () {
    return { finished: Promise.resolve(), cancel: () => {} } as unknown as Animation;
  };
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

const deckCard = (position: number): SwipeDeckCard => ({
  position,
  dishId: `D-${position}`,
  action: null,
  card: model(NAMES[position - 1]!),
  diet: { rules: [], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
});

const view = (firstBatch = false): SwipeView => ({
  kind: "batch",
  batchId: "b",
  cards: NAMES.map((_, i) => deckCard(i + 1)),
  total: NAMES.length,
  swiped: 0,
  canUndo: false,
  firstBatch,
});

type ActBody = Parameters<SwipeApi["act"]>[0];

/** An in-memory Swipe API that keeps the batch's answers, like the server. */
function fakeApi() {
  const answers: (string | null)[] = NAMES.map(() => null);
  const state = (): SwipeApiResult => {
    const swiped = answers.filter((a) => a !== null).length;
    return {
      ok: true,
      state: {
        kind: "batch",
        batchId: "b",
        cards: answers.map((a, i) => ({ position: i + 1, action: a as SwipeDeckCard["action"] })),
        swiped,
        canUndo: swiped > 0,
      },
    };
  };
  const api = {
    act: vi.fn(async (body: ActBody) => {
      answers[body.position - 1] = body.action;
      return state();
    }),
    undo: vi.fn(async () => {
      const last = answers.findLastIndex((a) => a !== null);
      if (last >= 0) answers[last] = null;
      return state();
    }),
    detailOpened: vi.fn(async () => {}),
  } satisfies SwipeApi;
  return api;
}

const topCard = () => screen.getByTestId("swipe-top-card");
const topName = () => topCard().getAttribute("data-dish-name");
const actionRow = () => screen.getByRole("group", { name: "Swipe actions" });
const progressNow = () => screen.getByRole("progressbar").getAttribute("aria-valuenow");

async function renderScreen(firstBatch = false) {
  const api = fakeApi();
  const utils = render(<SwipeScreen initial={view(firstBatch)} api={api} />);
  await act(async () => {});
  return { api, ...utils };
}

describe("the action row: Wouldn't order, No impression, Would order (AC-03-08; DESIGN 5.8)", () => {
  it("holds exactly three buttons in order, labels only, with no old answer and no Crave in the row", async () => {
    await renderScreen();
    const names = within(actionRow())
      .getAllByRole("button")
      // The label is part of the button; an icon glyph before it is decoration (aria-hidden).
      .map((b) => b.getAttribute("aria-label") ?? b.textContent?.replace(/^[^A-Za-z]+/, "").trim());
    expect(names).toEqual(["Wouldn't order", "No impression", "Would order"]);
    for (const old of ["Nope", "Curious", "Want to try"]) expect(screen.queryByRole("button", { name: old })).toBeNull();
    expect(within(actionRow()).queryByRole("button", { name: "Crave" })).toBeNull();
  });

  it.each([
    ["Wouldn't order", "wouldnt_order"],
    ["No impression", "no_impression"],
    ["Would order", "would_order"],
  ] as const)("%s records %s with input button and moves to the next card (AC-03-31, AC-03-32, AC-03-11)", async (name, action) => {
    const { api } = await renderScreen();
    await act(async () => fireEvent.click(within(actionRow()).getByRole("button", { name })));
    expect(api.act).toHaveBeenCalledOnce();
    expect(api.act).toHaveBeenCalledWith({ batchId: "b", position: 1, action, input: "button" });
    expect(topName()).toBe("Test pie");
    expect(progressNow()).toBe("1");
  });

  it("No impression is neutral: its button uses grey system colours, never a brand colour (DESIGN 5.8)", async () => {
    await renderScreen();
    const button = within(actionRow()).getByRole("button", { name: "No impression" });
    expect(button.outerHTML).not.toMatch(/\b(bg|text|fill|stroke|border)-(chili|matcha|pea|tint)\b/);
    expect(button.outerHTML).toMatch(/\bbg-fill\b/);
  });
});

describe("the Crave star on the card (AC-03-08; DESIGN 5.8 Crave star)", () => {
  it("is one button named Crave on the top card, a sibling after the Details button, never inside it", async () => {
    await renderScreen();
    const crave = screen.getAllByRole("button", { name: "Crave" });
    // Only the top card's star is reachable: the peeking card's star is not focusable (inert, aria-hidden).
    expect(crave).toHaveLength(1);
    const star = crave[0]!;
    expect(star.getAttribute("data-testid")).toBe("swipe-crave-star");
    expect(topCard().contains(star)).toBe(true);
    const details = within(topCard()).getByRole("button", { name: "Details for Test stew" });
    expect(details.contains(star)).toBe(false);
    expect(star.contains(details)).toBe(false);
    // Placed after the card button in the DOM, so it is its own tab stop after it.
    expect(details.compareDocumentPosition(star) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(star.tabIndex).toBeGreaterThanOrEqual(0);
    expect(star.hasAttribute("disabled")).toBe(false);
  });

  it("a tap records Crave with input button and moves to the next card (AC-03-31)", async () => {
    const { api } = await renderScreen();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Crave" })));
    expect(api.act).toHaveBeenCalledOnce();
    expect(api.act).toHaveBeenCalledWith({ batchId: "b", position: 1, action: "crave", input: "button" });
    expect(topName()).toBe("Test pie");
    expect(progressNow()).toBe("1");
    // The next card has its own star.
    expect(within(topCard()).getByRole("button", { name: "Crave" })).toBeTruthy();
  });

  it("a pointer press on the star never opens the detail sheet or starts a drag", async () => {
    const { api } = await renderScreen();
    const star = screen.getByTestId("swipe-crave-star");
    await act(async () => {
      fireEvent.pointerDown(star, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 300, clientY: 100 });
      fireEvent.pointerUp(star, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 300, clientY: 100 });
      fireEvent.click(star, { detail: 1 });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.detailOpened).not.toHaveBeenCalled();
    expect(api.act).toHaveBeenCalledOnce();
    expect(api.act).toHaveBeenCalledWith({ batchId: "b", position: 1, action: "crave", input: "button" });
  });

  it("after a Crave tap and Undo, the card comes back with the outline star, not the pressed one", async () => {
    await renderScreen();
    // Phosphor's fill and regular weights draw different paths, so the svg markup tells a filled star apart.
    const outline = screen.getByTestId("swipe-crave-star").querySelector("svg")!.innerHTML;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Crave" })));
    expect(topName()).toBe("Test pie");
    await act(async () => fireEvent.keyDown(window, { key: "Backspace" }));
    expect(topName()).toBe("Test stew");
    expect(screen.getByTestId("swipe-crave-star").querySelector("svg")!.innerHTML).toBe(outline);
  });
});

describe("the keyboard: ← Wouldn't order, → Would order, ↑ Crave, ↓ No impression (AC-03-09)", () => {
  it.each([
    ["ArrowLeft", "wouldnt_order"],
    ["ArrowRight", "would_order"],
    ["ArrowUp", "crave"],
    ["ArrowDown", "no_impression"],
  ] as const)("%s records %s with input keyboard", async (key, action) => {
    const { api } = await renderScreen();
    await act(async () => fireEvent.keyDown(window, { key }));
    expect(api.act).toHaveBeenCalledOnce();
    expect(api.act).toHaveBeenCalledWith({ batchId: "b", position: 1, action, input: "keyboard" });
    expect(topName()).toBe("Test pie");
  });

  it("the four arrows in a row answer four cards in order; Backspace undoes the last", async () => {
    const { api } = await renderScreen();
    for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      await act(async () => fireEvent.keyDown(window, { key }));
    }
    expect(api.act.mock.calls.map(([b]) => [b.position, b.action])).toEqual([
      [1, "wouldnt_order"],
      [2, "would_order"],
      [3, "crave"],
      [4, "no_impression"],
    ]);
    expect(progressNow()).toBe("4");
    await act(async () => fireEvent.keyDown(window, { key: "Backspace" }));
    expect(api.undo).toHaveBeenCalledOnce();
    expect(topName()).toBe("Test bake");
  });
});

describe("labels only: no caption, tip, counter sentence or tooltip (AC-03-08, AC-03-12, AC-03-21 retired; DESIGN 5.8)", () => {
  it.each([true, false])("firstBatch %s: no title attribute, no note, no visible counter", async (firstBatch) => {
    const { container } = await renderScreen(firstBatch);
    expect(container.querySelectorAll("[title]")).toHaveLength(0);
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByRole("button", { name: "Got it" })).toBeNull();
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull();
    // The progress value is for screen readers only, with N the actual batch size (AC-03-12).
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(`0 of ${NAMES.length}`);
  });
});

// AC-03-35 retired (owner, 2026-12-28, polish A2): the faint edge labels overlapped the flavour words. No batch draws
// them, neither on the top card nor on the peek.
describe("no edge labels in any batch (AC-03-35 retired, polish A2)", () => {
  const deck = () => screen.getByTestId("swipe-deck");
  const edgeLabels = () => [
    ...within(deck()).queryAllByTestId("swipe-edge-label"),
    ...Array.from(deck().querySelectorAll("[data-edge]")),
  ];
  /** Visible words on the cards other than the Crave star and the drag label: what an edge label would add. */
  const strayAnswerWords = () =>
    within(deck())
      .queryAllByText(/^(Crave|Would order|Wouldn't order|No impression)$/)
      .filter((el) => !el.closest("[data-testid='swipe-crave-star']") && !el.closest("[data-testid='swipe-label']"))
      // The peek's Crave capsule is the same star, drawn but inert.
      .filter((el) => !(el.closest("[data-part='peek']") && el.textContent === "Crave"));

  it.each([true, false])("firstBatch %s: neither the top card nor the peek has an edge label", async (firstBatch) => {
    await renderScreen(firstBatch);
    expect(edgeLabels()).toHaveLength(0);
    expect(strayAnswerWords()).toHaveLength(0);
  });

  it("stays without edge labels after answers in the first batch", async () => {
    await renderScreen(true);
    await act(async () => fireEvent.click(within(actionRow()).getByRole("button", { name: "Would order" })));
    expect(topName()).toBe("Test pie");
    expect(edgeLabels()).toHaveLength(0);
    await act(async () => fireEvent.keyDown(window, { key: "ArrowDown" }));
    expect(topName()).toBe("Test soup");
    expect(edgeLabels()).toHaveLength(0);
    expect(strayAnswerWords()).toHaveLength(0);
  });
});

describe("Reduce Motion: the committing control holds its pressed state (DESIGN motion 2)", () => {
  it("ArrowLeft shows only Wouldn't order pressed while the card fades; the pressed state clears after", async () => {
    const realMatch = window.matchMedia;
    const realAnimate = Element.prototype.animate;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    // An animation that does not finish until the test says so, so the fade can be observed.
    let finish = () => {};
    Element.prototype.animate = function () {
      const finished = new Promise<void>((resolve) => (finish = resolve));
      return { finished, cancel: () => {} } as unknown as Animation;
    };
    try {
      await renderScreen();
      await act(async () => fireEvent.keyDown(window, { key: "ArrowLeft" }));
      const pressed = () =>
        within(actionRow())
          .getAllByRole("button")
          .filter((b) => b.hasAttribute("data-pressed"))
          .map((b) => b.getAttribute("aria-label") ?? b.textContent?.replace(/^[^A-Za-z]+/, "").trim());
      expect(pressed()).toEqual(["Wouldn't order"]);
      await act(async () => finish());
      expect(topName()).toBe("Test pie");
      expect(pressed()).toEqual([]);
    } finally {
      window.matchMedia = realMatch;
      Element.prototype.animate = realAnimate;
    }
  });

  // jsdom tracks no active pointers, so its setPointerCapture throws for a synthetic pointer: make it a no-op here.
  const realCapture = Element.prototype.setPointerCapture;
  beforeEach(() => {
    Element.prototype.setPointerCapture = () => {};
  });
  afterEach(() => {
    Element.prototype.setPointerCapture = realCapture;
  });

  const pointer = (clientX: number, clientY: number) => ({
    pointerId: 7,
    button: 0,
    pointerType: "touch",
    clientX,
    clientY,
  });

  it("a right drag past the commit threshold shows Would order pressed; back below the threshold it clears", async () => {
    const realMatch = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      const { api } = await renderScreen();
      const pressed = () =>
        within(actionRow())
          .getAllByRole("button")
          .filter((b) => b.hasAttribute("data-pressed"))
          .map((b) => b.getAttribute("aria-label") ?? b.textContent?.replace(/^[^A-Za-z]+/, "").trim());
      const card = topCard();
      const x0 = 100;
      const y0 = 200;
      // The commit threshold is 35 % of the viewport width (AC-03-07).
      const past = Math.ceil(window.innerWidth * 0.35) + 40;
      const below = Math.floor(window.innerWidth * 0.35 * 0.5);
      await act(async () => fireEvent.pointerDown(card, pointer(x0, y0)));
      await act(async () => fireEvent.pointerMove(card, pointer(x0 + below, y0)));
      expect(pressed()).toEqual([]);
      await act(async () => fireEvent.pointerMove(card, pointer(x0 + past, y0)));
      expect(pressed()).toEqual(["Would order"]);
      await act(async () => fireEvent.pointerMove(card, pointer(x0 + below, y0)));
      expect(pressed()).toEqual([]);
      // Still a drag, not an answer.
      expect(api.act).not.toHaveBeenCalled();
      expect(topName()).toBe("Test stew");
    } finally {
      window.matchMedia = realMatch;
    }
  });

  // AC-03-07 (polish A2): an up-drag no longer means Crave, so it shows no star cue and presses nothing.
  it("an up-drag past the old threshold shows no Crave star cue, presses no row button and records nothing", async () => {
    const realMatch = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      const { api } = await renderScreen();
      const starSvg = () => screen.getByTestId("swipe-crave-star").querySelector("svg")!.innerHTML;
      const outline = starSvg();
      const card = topCard();
      const x0 = 100;
      const y0 = 600;
      // The old upward threshold was 25 % of the viewport height; go well past it.
      const past = Math.ceil(window.innerHeight * 0.25) + 40;
      await act(async () => fireEvent.pointerDown(card, pointer(x0, y0)));
      await act(async () => fireEvent.pointerMove(card, pointer(x0, y0 - past)));
      expect(starSvg()).toBe(outline);
      expect(
        within(actionRow())
          .getAllByRole("button")
          .filter((b) => b.hasAttribute("data-pressed")),
      ).toHaveLength(0);
      await act(async () => fireEvent.pointerUp(card, pointer(x0, y0 - past)));
      await act(async () => {});
      expect(api.act).not.toHaveBeenCalled();
      expect(topName()).toBe("Test stew");
    } finally {
      window.matchMedia = realMatch;
    }
  });
});

// Issue #234 (Swipe part): the commit cue, DESIGN 7 motion 2 and 5.8 "Commit cue" (owner decisions 2026-12-21 and
// 2026-12-24). Past the commit threshold the matching bottom button grows to 1.1 (`scale-110`), and back below it
// returns to 1. Polish A2 (AC-03-07, 2026-12-28): only left and right drags have a matching control; an up or down
// drag grows nothing. Reduce Motion is covered above (no scale).
describe("the commit cue: the matching control grows to 1.1 past the commit threshold (AC-03-07; DESIGN 7 motion 2)", () => {
  const realCapture = Element.prototype.setPointerCapture;
  beforeEach(() => {
    Element.prototype.setPointerCapture = () => {};
  });
  afterEach(() => {
    Element.prototype.setPointerCapture = realCapture;
  });

  const pointer = (clientX: number, clientY: number) => ({ pointerId: 9, button: 0, pointerType: "touch", clientX, clientY });
  const grown = (el: Element) => [el, ...Array.from(el.querySelectorAll("*"))].some((n) => n.classList.contains("scale-110"));
  const grownButtons = () =>
    within(actionRow())
      .getAllByRole("button")
      .filter(grown)
      .map((b) => b.getAttribute("aria-label") ?? b.textContent?.replace(/^[^A-Za-z]+/, "").trim());
  const starGrown = () => grown(screen.getByTestId("swipe-crave-star"));

  it.each([
    ["right", "Would order", 1, 0],
    ["left", "Wouldn't order", -1, 0],
  ] as const)("a %s drag: %s grows past the threshold, and only then; back below, it returns", async (_dir, name, sx, sy) => {
    const { api } = await renderScreen();
    const card = topCard();
    const x0 = 200;
    const y0 = 300;
    const threshold = window.innerWidth * 0.35;
    const below = Math.floor(threshold * 0.5);
    const past = Math.ceil(threshold) + 40;
    await act(async () => fireEvent.pointerDown(card, pointer(x0, y0)));
    await act(async () => fireEvent.pointerMove(card, pointer(x0 + sx * below, y0 + sy * below)));
    expect(grownButtons()).toEqual([]);
    await act(async () => fireEvent.pointerMove(card, pointer(x0 + sx * past, y0 + sy * past)));
    expect(grownButtons()).toEqual([name]);
    expect(starGrown()).toBe(false);
    await act(async () => fireEvent.pointerMove(card, pointer(x0 + sx * below, y0 + sy * below)));
    expect(grownButtons()).toEqual([]);
    expect(api.act).not.toHaveBeenCalled();
  });

  it.each([
    ["up", -1],
    ["down", 1],
  ] as const)("a %s drag past the old threshold grows no control and shows no drag label (AC-03-07, polish A2)", async (_dir, sy) => {
    const { api } = await renderScreen();
    const card = topCard();
    const x0 = 200;
    const y0 = sy < 0 ? 700 : 100;
    const past = Math.ceil(window.innerHeight * 0.25) + 40;
    await act(async () => fireEvent.pointerDown(card, pointer(x0, y0)));
    await act(async () => fireEvent.pointerMove(card, pointer(x0, y0 + sy * Math.floor(past / 2))));
    await act(async () => fireEvent.pointerMove(card, pointer(x0, y0 + sy * past)));
    expect(starGrown()).toBe(false);
    expect(grownButtons()).toEqual([]);
    expect(screen.queryByTestId("swipe-label")).toBeNull();
    await act(async () => fireEvent.pointerUp(card, pointer(x0, y0 + sy * past)));
    await act(async () => {});
    expect(api.act).not.toHaveBeenCalled();
    expect(topName()).toBe("Test stew");
  });

  it.each([
    ["up", -1],
    ["down", 1],
  ] as const)("a fast %s flick records no answer and keeps the card (AC-03-07, polish A2)", async (_dir, sy) => {
    const { api } = await renderScreen();
    const card = topCard();
    const x0 = 200;
    const y0 = 400;
    // 60 px in 20 ms is 3000 px/s, far past the 800 px/s flick speed.
    await act(async () => fireEvent.pointerDown(card, { ...pointer(x0, y0), timeStamp: 1000 }));
    await act(async () => fireEvent.pointerMove(card, { ...pointer(x0, y0 + sy * 30), timeStamp: 1010 }));
    await act(async () => fireEvent.pointerMove(card, { ...pointer(x0, y0 + sy * 60), timeStamp: 1020 }));
    await act(async () => fireEvent.pointerUp(card, { ...pointer(x0, y0 + sy * 60), timeStamp: 1020 }));
    await act(async () => {});
    expect(api.act).not.toHaveBeenCalled();
    expect(topName()).toBe("Test stew");
  });
});
