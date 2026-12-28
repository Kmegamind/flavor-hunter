// @vitest-environment jsdom
/**
 * Polish A2 (docs/features/03-swipe.md AC-03-06, revised in 432b0ac): one shared description chooser serves the Swipe
 * card, the Swipe detail sheet and the Today card, so the same version shows the same description on all three.
 * A sentence-length `version_note` is the one description (body size, not clamped) and is not repeated as the small
 * line under the variant label, even after AI enrichment answers; a short note ("with pork") stays the small line and
 * the catalog or AI description shows as usual. The chooser itself: src/features/dish-card/description.test.ts.
 * Synthetic dishes; the Laksa note is the relabel's text for SEA-MSI-002/ref.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import type { TodayPickView } from "../../../server/today/picks";
import { ToastProvider } from "../../../ui";
import type { DishCardModel } from "../../dish-card/dish-card";
import type { DishVersionLine } from "../../dish-card/version";
import type { EatThisApi } from "../../eat-this/api";
import { EatThisProvider } from "../../eat-this/eat-this-state";
import type { TodayPlace } from "../../today/card-model";
import { TodayCard } from "../../today/TodayCard";
import { SwipeDetailSheet } from "../detail/detail-sheet";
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
beforeEach(() => {
  // Why this on the Today card asks POST /api/reasons; nothing leaves the test.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ reasons: [] }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LAKSA_NOTE =
  "Yellow noodles and rice vermicelli in a coconut curry broth from a chilli-lemongrass-galangal-shrimp-paste rempah, with prawns, cockles, tofu puffs, fish cake and bean sprouts, topped with laksa leaf and sambal.";
const SENTENCE: DishVersionLine = { label: "curry laksa", note: LAKSA_NOTE };
const SHORT: DishVersionLine = { label: "Pork version", note: "with pork" };
const CATALOG = "A main dish from Singapore.";
const AI_TEXT = "Yellow noodles and rice vermicelli in a coconut curry broth of laksa paste, topped with sambal.";

const swipeModel = (version: DishVersionLine): DishCardModel => ({
  name: "Laksa",
  nativeName: null,
  description: CATALOG,
  emoji: null,
  tileHue: 30,
  place: { name: "Singapore", flag: null },
  tag: null,
  meta: null,
  reason: "",
  flavourRows: [],
  version,
});

const deckCard = (position: number, card: DishCardModel): SwipeDeckCard => ({
  position,
  dishId: `D-${position}`,
  action: null,
  card,
  diet: { rules: [], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
});

const view = (version: DishVersionLine): SwipeView => ({
  kind: "batch",
  batchId: "b",
  cards: [deckCard(1, swipeModel(version)), deckCard(2, { ...swipeModel(SHORT), name: "Test pie", version: null })],
  total: 2,
  swiped: 0,
  canUndo: false,
  firstBatch: false,
});

const swipeApi = (enrichText: string | null): SwipeApi => ({
  act: vi.fn(async () => ({ ok: false as const, stale: false })),
  undo: vi.fn(async () => ({ ok: false as const, stale: false })),
  enrich: vi.fn(async () => [
    { dishId: "D-1", nativeName: null, description: enrichText ? { text: enrichText, source: "generated" as const } : null },
  ]),
});

const todayPick = (version: DishVersionLine): TodayPickView => ({
  slot: 1,
  segment: "cook",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: "D-1",
    name: "Laksa",
    variantLabel: version.label,
    countryCode: "SG",
    region: "Southeast Asia",
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    hiddenIngredientRisks: null,
    version,
  },
});
const PLACES: readonly TodayPlace[] = [{ iso2: "SG", displayName: "Singapore", flag: null }];
const eatApi: EatThisApi = { eat: async () => { throw new Error("not in this test"); }, undo: async () => {}, todaysMeals: async () => [] };

/** What a surface's card draws: its description text and classes, and its small version-note line. */
function read(root: HTMLElement) {
  const article = within(root).getAllByRole("article")[0]!;
  const description = article.querySelector<HTMLElement>('[data-part="description"]');
  return {
    description: description?.textContent?.trim() ?? null,
    descriptionClass: description?.className ?? "",
    versionNote: article.querySelector('[data-part="version-note"]')?.textContent?.trim() ?? null,
    label: article.querySelector('[data-part="variant-label"]')?.textContent?.trim() ?? null,
    noteCopies: (article.textContent ?? "").split(LAKSA_NOTE).length - 1,
  };
}

async function onSwipeCard(version: DishVersionLine, enrichText: string | null) {
  render(<SwipeScreen initial={view(version)} api={swipeApi(enrichText)} />);
  await act(async () => {});
  const r = read(screen.getByTestId("swipe-top-card"));
  cleanup();
  return r;
}

async function onDetailSheet(version: DishVersionLine) {
  render(
    <ToastProvider>
      <EatThisProvider api={eatApi}>
        <SwipeDetailSheet card={deckCard(1, swipeModel(version))} onClose={() => {}} onAction={async () => true} />
      </EatThisProvider>
    </ToastProvider>,
  );
  await act(async () => {});
  const r = read(screen.getByRole("dialog"));
  cleanup();
  return r;
}

async function onTodayCard(version: DishVersionLine) {
  render(
    <ToastProvider>
      <EatThisProvider api={eatApi}>
        <TodayCard pick={todayPick(version)} places={PLACES} />
      </EatThisProvider>
    </ToastProvider>,
  );
  await act(async () => {});
  const r = read(document.body);
  cleanup();
  return r;
}

describe("a sentence-length version note is the one description on every surface (AC-03-06, polish A2)", () => {
  it("Swipe card (after enrichment answers), detail sheet and Today card show the note once, as the description", async () => {
    const surfaces = {
      swipe: await onSwipeCard(SENTENCE, AI_TEXT),
      detail: await onDetailSheet(SENTENCE),
      today: await onTodayCard(SENTENCE),
    };
    for (const [name, r] of Object.entries(surfaces)) {
      expect({ name, description: r.description }).toEqual({ name, description: LAKSA_NOTE });
      expect({ name, versionNote: r.versionNote }).toEqual({ name, versionNote: null });
      expect({ name, label: r.label }).toEqual({ name, label: "curry laksa" });
      expect({ name, copies: r.noteCopies }).toEqual({ name, copies: 1 });
      expect(r.descriptionClass).toMatch(/(^|\s)text-body(\s|$)/);
      expect(r.descriptionClass).not.toMatch(/line-clamp-(?!none)/);
    }
  });

  it("the enriched AI text never shows on the Swipe card for that version", async () => {
    render(<SwipeScreen initial={view(SENTENCE)} api={swipeApi(AI_TEXT)} />);
    await act(async () => {});
    expect(screen.getByTestId("swipe-top-card").textContent).not.toContain(AI_TEXT);
    expect(screen.getByTestId("swipe-top-card").textContent).not.toContain(CATALOG);
  });
});

describe("a short version note stays the small line (AC-03-06, polish A2)", () => {
  it("Swipe card and detail sheet: the note under the label, the catalog or AI description as usual", async () => {
    const swipe = await onSwipeCard(SHORT, AI_TEXT);
    expect(swipe).toMatchObject({ description: AI_TEXT, versionNote: "with pork", label: "Pork version" });
    const swipeCatalog = await onSwipeCard(SHORT, null);
    expect(swipeCatalog).toMatchObject({ description: CATALOG, versionNote: "with pork" });
    const detail = await onDetailSheet(SHORT);
    expect(detail).toMatchObject({ description: CATALOG, versionNote: "with pork", label: "Pork version" });
  });

  it("Today card: the note under the label, and the description slot not filled with the note", async () => {
    const today = await onTodayCard(SHORT);
    expect(today.versionNote).toBe("with pork");
    expect(today.label).toBe("Pork version");
    expect(today.description).not.toBe("with pork");
  });
});
