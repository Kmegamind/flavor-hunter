// @vitest-environment jsdom
/**
 * Polish A2 (owner, 2026-12-28): the Swipe card shows each text once (docs/features/03-swipe.md AC-03-06, revised
 * 2026-12-28): exactly one description, full text, not clamped, at body size, and exactly one ingredients line.
 *
 * The owner's live screenshot of the Laksa card (curry laksa version) showed the variant line and a small
 * description, then a larger, truncated repeat ("Yellow noodles and rice vermicelli in a coconut curry broth of laksa
 * paste with..."), then the ingredients line. Source found by the test writer: the concept has 3 versions, so the
 * card draws the version line, and the relabel's `version_note` for SEA-MSI-002/ref is a full description sentence
 * ("Yellow noodles and rice vermicelli in a coconut curry broth from a ... rempah, ..."), drawn as
 * `data-part="version-note"` (footnote). AI enrichment (/api/enrich, AC-08-23) then writes a second description from
 * the same ingredients into `data-part="description"` (body size, `line-clamp-3`, so it is cut with an ellipsis). The
 * texts below are those two strings as the relabel output and the enrichment prompt produce them (synthetic copies).
 *
 * These tests do not pin which source wins; they pin what the card shows: one description of the dish.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import type { DishCardModel } from "../../dish-card/dish-card";
import { SwipeScreen, type SwipeApi } from "./swipe-screen";
import type { SwipeDeckCard, SwipeView } from "./types";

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
afterEach(cleanup);

/** The relabel's version note for curry laksa (catalog `version_note`). */
const VERSION_NOTE =
  "Yellow noodles and rice vermicelli in a coconut curry broth from a chilli-lemongrass-galangal-shrimp-paste rempah, with prawns, cockles, tofu puffs, fish cake and bean sprouts, topped with laksa leaf and sambal.";
/** The enrichment's description of the same dish, built from its ingredients. */
const AI_DESCRIPTION =
  "Yellow noodles and rice vermicelli in a coconut curry broth of laksa paste with candlenut and shrimp paste, topped with tofu puffs, prawns, cockles, laksa leaf and sambal.";
const SAME_START = "Yellow noodles and rice vermicelli";
const INGREDIENTS =
  "Coconut curry broth (laksa paste with candlenut and shrimp paste), yellow noodles and rice vermicelli, tofu puffs, prawns and cockles, laksa leaf and sambal";

const laksa = (over: Partial<DishCardModel> = {}): DishCardModel => ({
  name: "Laksa",
  nativeName: null,
  description: "A main dish from Singapore.",
  emoji: null,
  tileHue: 30,
  place: { name: "Singapore", flag: null },
  tag: null,
  meta: { icon: "basket", text: INGREDIENTS },
  reason: "",
  flavourRows: [],
  version: { label: "curry laksa", note: VERSION_NOTE },
  ...over,
});

const deckCard = (position: number, card: DishCardModel): SwipeDeckCard => ({
  position,
  dishId: `D-${position}`,
  action: null,
  card,
  diet: { rules: [], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
});

const view = (card: DishCardModel): SwipeView => ({
  kind: "batch",
  batchId: "b",
  cards: [deckCard(1, card), deckCard(2, laksa({ name: "Test pie", version: null, meta: null }))],
  total: 2,
  swiped: 0,
  canUndo: false,
  firstBatch: false,
});

const api = (over: Partial<SwipeApi> = {}): SwipeApi => ({
  act: vi.fn(async () => ({ ok: false as const, error: "x" }) as never),
  undo: vi.fn(async () => ({ ok: false as const, error: "x" }) as never),
  ...over,
});

const topCard = () => screen.getByTestId("swipe-top-card");

/** The innermost elements on the top card whose own text starts with `start` (each drawn copy counts once). */
function copiesOf(start: string): HTMLElement[] {
  return Array.from(topCard().querySelectorAll<HTMLElement>("*")).filter(
    (el) =>
      (el.textContent ?? "").trim().startsWith(start) &&
      !Array.from(el.children).some((c) => (c.textContent ?? "").trim().startsWith(start)),
  );
}

/** Whether the element, or a wrapper up to the top card, clamps it (Tailwind line-clamp utilities, any variant). */
function clamped(el: HTMLElement): boolean {
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    if (/(^|\s|:)line-clamp-(?!none)/.test(n.className) || /\[data-part=description\]\]:line-clamp-(?!none)/.test(n.className)) return true;
    if (n === topCard()) break;
  }
  return false;
}

async function renderWithEnrichment(card: DishCardModel, description: string) {
  const enrich = vi.fn<NonNullable<SwipeApi["enrich"]>>(async () => [
    { dishId: "D-1", nativeName: null, description: { text: description, source: "generated" } },
    { dishId: "D-2", nativeName: null, description: null },
  ]);
  render(<SwipeScreen initial={view(card)} api={api({ enrich })} />);
  await act(async () => {});
  expect(enrich).toHaveBeenCalledOnce();
}

describe("the Swipe card draws one description (AC-03-06, polish A2)", () => {
  it("the Laksa card after enrichment: one paragraph describes the dish, not a small one and a larger repeat", async () => {
    await renderWithEnrichment(laksa(), AI_DESCRIPTION);
    expect(copiesOf(SAME_START)).toHaveLength(1);
    // The variant label stays (AC-03-06 version line).
    expect(within(topCard()).getAllByText("curry laksa")).toHaveLength(1);
  });

  it("the same text as version note and as description is drawn once", async () => {
    await renderWithEnrichment(laksa(), VERSION_NOTE);
    expect(copiesOf(SAME_START)).toHaveLength(1);
  });

  it("the same text as version note and catalog description, with no enrichment, is drawn once", () => {
    render(<SwipeScreen initial={view(laksa({ description: VERSION_NOTE }))} api={api()} />);
    expect(copiesOf(SAME_START)).toHaveLength(1);
  });

  it("the one description is the full text: not clamped and at body size", async () => {
    await renderWithEnrichment(laksa(), AI_DESCRIPTION);
    const [description] = copiesOf(SAME_START);
    expect(description).toBeDefined();
    expect(clamped(description!)).toBe(false);
    expect(description!.className).toMatch(/(^|\s)text-body(\s|$)/);
  });

  it("a card with no version line keeps its description, full text, unclamped, at body size", async () => {
    await renderWithEnrichment(laksa({ version: null }), AI_DESCRIPTION);
    const copies = copiesOf(SAME_START);
    expect(copies).toHaveLength(1);
    expect(copies[0]!.getAttribute("data-part")).toBe("description");
    expect(clamped(copies[0]!)).toBe(false);
    expect(copies[0]!.className).toMatch(/(^|\s)text-body(\s|$)/);
  });

  it("no part of the top card or the peek carries a description clamp (the old 3-line and short-viewport 2-line rules)", async () => {
    await renderWithEnrichment(laksa(), AI_DESCRIPTION);
    const deck = screen.getByTestId("swipe-deck");
    const clampers = Array.from(deck.querySelectorAll<HTMLElement>("*")).filter((el) =>
      /line-clamp-(?!none)/.test(el.className),
    );
    expect(clampers.map((el) => el.getAttribute("data-part") ?? el.className)).toEqual([]);
  });
});

describe("the Swipe card draws one ingredients line (AC-03-06, polish A2)", () => {
  it("the ingredients line appears exactly once on the top card", async () => {
    await renderWithEnrichment(laksa(), AI_DESCRIPTION);
    expect(topCard().querySelectorAll("[data-part='meta']")).toHaveLength(1);
    expect(copiesOf(INGREDIENTS.slice(0, 40))).toHaveLength(1);
  });
});
