// @vitest-environment jsdom
/**
 * The Swipe detail sheet (issue #81; docs/features/03-swipe.md AC-03-15, AC-03-16) inside the real Swipe screen, with
 * a fake Swipe API and a fake Eat this API.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import type { EatThisApi, EatThisResponse } from "../../eat-this/api";
import { hideTabBadge } from "../../../lib/tab-badge";
import { SAVE_FAILED, SwipeScreen, type SwipeApi, type SwipeApiResult } from "../stack/swipe-screen";
import type { SwipeDeckCard, SwipeView } from "../stack/types";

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
});
afterEach(() => {
  cleanup();
  hideTabBadge("my-taste");
});

const LONG =
  "A slow bean stew with smoked paprika, cooked for hours until the beans fall apart, then finished with a spoon " +
  "of herb oil and a squeeze of lemon. It is eaten with bread on cold days.";

const deckCard = (position: number, name: string): SwipeDeckCard => ({
  position,
  dishId: `D-${position}`,
  action: null,
  card: {
    name,
    nativeName: null,
    description: position === 1 ? LONG : "A dessert.",
    emoji: null,
    tileHue: 200,
    place: { name: "Testland", flag: null },
    tag: null,
    meta: { icon: "basket", text: "Tomato, beans, parsley" },
    reason: "",
    flavourRows: [],
  },
  diet: { rules: ["dairy_free"], notes: [], hiddenIngredientRisks: "Herb oil may be made with butter" },
  whatGoesIn: {
    base: [{ name: "Tomato", optional: false }],
    main: [{ name: "Beans", optional: false }],
    finish: [{ name: "Parsley", optional: true }],
  },
});

const view: SwipeView = {
  kind: "batch",
  batchId: "b",
  cards: [deckCard(1, "Test stew"), deckCard(2, "Test pie")],
  total: 2,
  swiped: 0,
  canUndo: false,
  firstBatch: false,
};

const after = (action: SwipeDeckCard["action"]): SwipeApiResult => ({
  ok: true,
  state: { kind: "batch", batchId: "b", cards: [{ position: 1, action }, { position: 2, action: null }], swiped: 1, canUndo: true },
});

function fakes(actResult: SwipeApiResult | null = null) {
  const swipe = {
    act: vi.fn(async (body: Parameters<SwipeApi["act"]>[0]) => actResult ?? after(body.action)),
    undo: vi.fn(async () => after(null)),
    detailOpened: vi.fn(async () => {}),
  } satisfies SwipeApi;
  const eaten: EatThisResponse = {
    mealLogId: "00000000-0000-4000-b000-000000000001",
    dishId: "D-1",
    newStamp: true,
    firstStamp: false,
    firstForPlace: false,
    place: null,
    levelUp: null,
  };
  const eat = {
    eat: vi.fn(async () => eaten),
    undo: vi.fn(async () => {}),
    todaysMeals: vi.fn(async () => []),
  } satisfies EatThisApi;
  return { swipe, eat };
}

async function openSheet(f = fakes()) {
  render(<SwipeScreen initial={view} api={f.swipe} eatApi={f.eat} />);
  await act(async () => {});
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Details for Test stew" })));
  return { f, sheet: screen.getByRole("dialog", { name: "Test stew" }) };
}

const progressNow = () => screen.getByRole("progressbar").getAttribute("aria-valuenow");

describe("Swipe detail sheet (AC-03-15)", () => {
  it("opens on a card tap with the card, the full description, What goes in, the actions and I'm eating this now", async () => {
    const { f, sheet } = await openSheet();
    const s = within(sheet);
    expect(s.getByRole("article", { name: "Test stew" })).toBeTruthy();
    // Full description: the sheet lifts the card's 3-line clamp.
    const description = sheet.querySelector("[data-part='description']")!;
    expect(description.textContent).toBe(LONG);
    expect(sheet.querySelector("[data-slot='detail']")!.className).toContain("line-clamp-none");

    const goesIn = s.getByRole("region", { name: "What goes in" });
    expect(within(goesIn).getByRole("list", { name: "Base" }).textContent).toBe("Tomato");
    expect(within(goesIn).getByRole("list", { name: "Main" }).textContent).toBe("Beans");
    expect(within(goesIn).getByRole("list", { name: "Finish" }).textContent).toBe("Parsley (optional)");

    expect(s.getByRole("group", { name: "Swipe actions" })).toBeTruthy();
    // Issue #248 (AC-03-15, AC-03-08 revised 2026-12-23): the four answer buttons, and none of the old ones.
    for (const name of ["Crave", "Would order", "Wouldn't order", "No impression", "I'm eating this now"]) {
      expect(s.getByRole("button", { name })).toBeTruthy();
    }
    for (const old of ["Nope", "Curious", "Want to try"]) expect(s.queryByRole("button", { name: old })).toBeNull();
    expect(f.swipe.detailOpened).toHaveBeenCalledWith({ batchId: "b", position: 1 });
  });

  it("[safety] keeps the diet tags and the safety note on the card in the sheet (AC-07-14, AC-07-15)", async () => {
    const { sheet } = await openSheet();
    expect(within(sheet).getByRole("list", { name: "Diet" }).textContent).toContain("No dairy");
    expect(sheet.textContent).toContain("butter");
  });

  it("leaves out a What goes in group with no ingredients, and the section when all are empty", async () => {
    const empty = { ...view, cards: [{ ...deckCard(1, "Test stew"), whatGoesIn: { base: [], main: [], finish: [] } }] };
    render(<SwipeScreen initial={empty} api={fakes().swipe} eatApi={fakes().eat} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Details for Test stew" })));
    expect(within(screen.getByRole("dialog")).queryByRole("region", { name: "What goes in" })).toBeNull();
  });

  it("shows no Origin section for an unlabelled dish", async () => {
    const { sheet } = await openSheet();
    expect(within(sheet).queryByRole("region", { name: "Origin" })).toBeNull();
  });

  it("shows the Origin section of a fusion dish after the card, before What goes in", async () => {
    const first = deckCard(1, "Test stew");
    const fusion = {
      ...first,
      card: {
        ...first.card,
        originKind: "fusion" as const,
        inspiredBy: [{ name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" }],
        originStory: "First cooked in a harbour canteen.",
        originBlurb: null,
      },
    };
    render(<SwipeScreen initial={{ ...view, cards: [fusion] }} api={fakes().swipe} eatApi={fakes().eat} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Details for Test stew" })));
    const sheet = screen.getByRole("dialog", { name: "Test stew" });
    const origin = within(sheet).getByRole("region", { name: "Origin" });
    expect(origin.textContent).toContain("inspired by");
    expect(origin.textContent).toContain("First cooked in a harbour canteen.");
    const regions = within(sheet).getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
    const names = regions.map((id) => document.getElementById(id!)!.textContent);
    expect(names).toEqual(["Origin", "What goes in"]);
  });

  // Issue #248: each of the four answers in the sheet records the same answer as the matching swipe (AC-03-08, AC-03-31).
  it.each([
    ["Crave", "crave"],
    ["Would order", "would_order"],
    ["Wouldn't order", "wouldnt_order"],
    ["No impression", "no_impression"],
  ] as const)("%s in the sheet is the card's %s, with input sheet, and closes the sheet", async (name, action) => {
    const { f, sheet } = await openSheet();
    await act(async () => fireEvent.click(within(sheet).getByRole("button", { name })));
    expect(f.swipe.act).toHaveBeenCalledWith({ batchId: "b", position: 1, action, input: "sheet" });
    expect(f.swipe.act).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(progressNow()).toBe("1");
    expect(screen.getByTestId("swipe-top-card").getAttribute("data-dish-name")).toBe("Test pie");
    expect(f.eat.eat).not.toHaveBeenCalled();
  });
});

describe("I'm eating this now (AC-03-16)", () => {
  it("counts as the card's eat action, fills the progress segment and runs the shared Eat this flow", async () => {
    const { f, sheet } = await openSheet();
    await act(async () => fireEvent.click(within(sheet).getByRole("button", { name: "I'm eating this now" })));
    expect(f.swipe.act).toHaveBeenCalledWith({ batchId: "b", position: 1, action: "eat", input: "sheet" });
    expect(progressNow()).toBe("1");
    expect(f.eat.eat).toHaveBeenCalledWith({ dishId: "D-1", source: "swipe", idempotencyKey: expect.any(String) });
    expect(screen.getByText("Stamped! Test stew added to your Passport.")).toBeTruthy();

    // Undo on the stamp toast undoes the meal (and with it the stamp and the feedback prompt), as on Today.
    await act(async () => fireEvent.click(within(screen.getByRole("status")).getByRole("button", { name: "Undo" })));
    expect(f.eat.undo).toHaveBeenCalledWith("00000000-0000-4000-b000-000000000001");
  });

  it("a dish eaten earlier today shows the Matcha done state with a check (DESIGN 5.2, C15)", async () => {
    const f = fakes();
    f.eat.todaysMeals.mockResolvedValue([{ mealLogId: "00000000-0000-4000-b000-000000000009", dishId: "D-1" }] as never);
    const { sheet } = await openSheet(f);
    const done = within(sheet).getByRole("button", { name: "Eating this" });
    expect(done.getAttribute("aria-disabled")).toBe("true");
    expect(done.getAttribute("data-state")).toBe("done");
    expect(done.className).toContain("bg-matcha");
    expect(done.querySelector("svg")).not.toBeNull();
  });

  it("logs no meal when the swipe could not be saved, and says so", async () => {
    const { f, sheet } = await openSheet(fakes({ ok: false, stale: false }));
    await act(async () => fireEvent.click(within(sheet).getByRole("button", { name: "I'm eating this now" })));
    expect(f.eat.eat).not.toHaveBeenCalled();
    expect(progressNow()).toBe("0");
    expect(screen.getByTestId("swipe-top-card").getAttribute("data-dish-name")).toBe("Test stew");
    expect(screen.getByRole("status").textContent).toContain(SAVE_FAILED);
  });
});
