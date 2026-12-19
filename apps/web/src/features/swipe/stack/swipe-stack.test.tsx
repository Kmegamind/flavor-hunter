// @vitest-environment jsdom
/**
 * Swipe cards show their diet tags and safety notes (AC-07-14, AC-07-15): the top card, the card peeking behind it
 * and the detail sheet all draw them from the card's `diet` (built on the server from the eligibility result).
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { DishCardModel } from "../../dish-card/dish-card";
import { ToastProvider } from "../../../ui";
import { EatThisProvider } from "../../eat-this/eat-this-state";
import { SwipeDetailSheet } from "../detail/detail-sheet";
import { SwipeStack } from "./swipe-stack";
import type { SwipeDeckCard } from "./types";

beforeAll(() => {
  // jsdom has no matchMedia; the stack reads Reduce Motion through it.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  // Nor the Web Animations API; the stack cancels a card's animations when the top card changes.
  Element.prototype.getAnimations ??= () => [];
});
afterEach(cleanup);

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

const ASK: SwipeDeckCard = {
  position: 1,
  dishId: "ASK-1",
  action: null,
  card: model("Pork-topped noodles"),
  diet: {
    rules: ["pork_free", "dairy_free"],
    notes: [{ rule: "pork_free", text: "Ask for it without the pork." }],
    hiddenIngredientRisks: "Broth may be made with pork bones",
  },
  whatGoesIn: { base: [], main: [], finish: [] },
};
const PLAIN: SwipeDeckCard = {
  position: 2,
  dishId: "PLAIN-1",
  action: null,
  card: model("Plain rice"),
  diet: { rules: ["dairy_free"], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
};

const noop = vi.fn();

function expectDiet(scope: HTMLElement, tags: string[], notes: string[]) {
  const tagList = within(scope).getByRole("list", { name: "Diet", hidden: true });
  expect(within(tagList).getAllByRole("listitem", { hidden: true }).map((t) => t.textContent)).toEqual(tags);
  if (notes.length === 0) {
    expect(within(scope).queryByRole("list", { name: "Notes", hidden: true })).toBeNull();
    return;
  }
  const noteList = within(scope).getByRole("list", { name: "Notes", hidden: true });
  expect(within(noteList).getAllByRole("listitem", { hidden: true }).map((n) => n.textContent)).toEqual(notes);
}

describe("Swipe cards: diet tags and safety notes", () => {
  it("the top card and the peeking card show the No ... tag, the ask tag and the notes", () => {
    render(<SwipeStack cards={[ASK, PLAIN]} onCommit={async () => true} onOpenDetail={noop} onUndo={noop} />);
    expectDiet(
      screen.getByTestId("swipe-top-card"),
      ["Ask without the pork", "No dairy"],
      ["Ask for it without the pork.", "Check with the cook: broth may be made with pork bones."],
    );
    const peek = document.querySelector<HTMLElement>('[data-part="peek"]')!;
    expectDiet(peek, ["No dairy"], []);
  });

  it("the detail sheet shows them too", () => {
    const eatApi = { eat: vi.fn(), undo: vi.fn(), todaysMeals: async () => [] };
    render(
      <ToastProvider>
        <EatThisProvider api={eatApi}>
          <SwipeDetailSheet card={ASK} onClose={noop} onAction={async () => true} />
        </EatThisProvider>
      </ToastProvider>,
    );
    expect(screen.getByText("Ask for it without the pork.")).toBeTruthy();
    expect(screen.getByText("No dairy")).toBeTruthy();
  });
});
