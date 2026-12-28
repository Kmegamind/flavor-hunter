// @vitest-environment jsdom
/**
 * Issue #330: onboarding step 5, the `ONBOARDING_CARDS` (10) card stack after "Build my taste", and what "Done" on its
 * recap opens. Specs: docs/features/01-onboarding.md AC-01-24 ("Build my taste" → the 10-card stack, progress bar
 * labelled "Step 5 of 5" reading "0 of 10" at the first card) and AC-01-25 ("Given the 10th answered card, then the
 * batch recap (03, AC-03-33) shows; Done applies the answers and opens the reveal"); docs/features/03-swipe.md AC-03-17
 * ("after the onboarding batch the reveal shows instead" of Picks Refreshed); DESIGN 5.8a, 6.2 "Step 5 progress".
 * A later batch's Done still opens Picks Refreshed (AC-03-17, AC-03-18): src/features/swipe/recap/recap-after-done.test.tsx
 * and the starter-cards case in src/features/swipe/stack/swipe-screen.test.tsx (decision 2026-12-25 #266 (3): starter
 * cards after onboarding is finished keep the normal recap and Picks Refreshed) pin that and stay unchanged.
 *
 * On main, "Build my taste" goes straight to the reveal and the Swipe screen has no reveal path, so a new user's first
 * batch ends on Picks Refreshed (the bug).
 *
 * Pinned interface (see .agent-handoff/329/tests.md; the implementer may ask to change it):
 *   - `OnboardingFlowActions.finish()` may answer `{ ok: true, reveal, stack }`, where `stack` is the onboarding batch
 *     (`SwipeView`, kind "batch") the server built for the new profile. With a stack, step 5 shows it; without one
 *     (the rating study, AC-11-30, or no stack), the flow behaves as before.
 *   - `OnboardingFlowActions.swipeApi` is the Swipe API the stack uses (act, undo, done); the app passes
 *     `fetchSwipeApi`.
 *   - After the recap's Done is applied (`done` answers `applied`), the flow shows the reveal ("Show my picks"), and no
 *     Picks Refreshed sheet. Show my picks then finishes onboarding as before (AC-01-23).
 * Synthetic dishes only.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { TASTE_CONSTANTS as K } from "../../../engine/config/taste-constants";
import type { DishCardModel } from "../../dish-card/dish-card";
import type { SwipeApi, SwipeApiResult } from "../../swipe/stack/swipe-screen";
import type { SwipeDeckCard, SwipeStoredAction, SwipeView } from "../../swipe/stack/types";
import { DEFAULT_ANSWERS, type FavouriteAnswer } from "./answers";
import { OnboardingFlow, type OnboardingFlowActions } from "./onboarding-flow";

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
beforeEach(() => {
  for (const fn of Object.values(router)) fn.mockClear();
  // Anything else the screens ask the network for answers with nothing.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ query: "", results: [] })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const N = K.ONBOARDING_CARDS;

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
  dishId: `S-${position}`,
  action,
  card: model(`Starter ${position}`),
  diet: { rules: [], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
});

/** The onboarding batch with `answered` cards answered (Would order). */
const stack = (answered: number): SwipeView => ({
  kind: "batch",
  batchId: "onb",
  cards: Array.from({ length: N }, (_, i) => deckCard(i + 1, i < answered ? "would_order" : null)),
  total: N,
  swiped: answered,
  canUndo: answered > 0,
  firstBatch: true,
});

const REFRESH = { steady: true, lines: ["Your taste is steady. Your picks are still a good fit."], band: null } as const;

function swipeApi(options: { doneFails?: boolean } = {}): SwipeApi {
  let swiped = 0;
  return {
    act: vi.fn(async ({ position }): Promise<SwipeApiResult> => {
      swiped = position;
      return {
        ok: true,
        state: {
          kind: "batch",
          batchId: "onb",
          cards: Array.from({ length: N }, (_, i) => ({ position: i + 1, action: i < swiped ? "would_order" : null })),
          swiped,
          canUndo: true,
        },
      };
    }),
    undo: vi.fn(async (): Promise<SwipeApiResult> => ({ ok: false, stale: false })),
    done: vi.fn(
      async (): Promise<SwipeApiResult> =>
        options.doneFails ? { ok: false, stale: false } : { ok: true, state: { kind: "applied", refresh: REFRESH } },
    ),
  };
}

const THREE: FavouriteAnswer[] = [{ dishId: "D1" }, { dishId: "D2" }, { dishId: "D3" }];
const atStep4 = { ...DEFAULT_ANSWERS, displayName: "Mei", favourites: THREE };

function actions(view: SwipeView, api: SwipeApi): OnboardingFlowActions {
  const a = {
    save: vi.fn(async () => ({ ok: true as const, step: 4 as const })),
    back: vi.fn(async () => {}),
    finish: vi.fn(async () => ({ ok: true as const, reveal: { displayName: "Mei", tags: [] }, stack: view })),
    cards: vi.fn(async (favourites: readonly FavouriteAnswer[]) =>
      favourites.map((favourite, i) => ({
        favourite,
        name: `Dish ${i + 1}`,
        variantLabel: null,
        place: null,
        tileHue: 0,
        words: [],
      })),
    ),
    complete: vi.fn(async () => ({ ok: true })),
    onFinished: vi.fn(),
    swipeApi: api,
  };
  return a as unknown as OnboardingFlowActions;
}

const buildMyTaste = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Build my taste" })));
const tapDone = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
const revealShown = () => screen.queryByRole("button", { name: "Show my picks" }) !== null;
const picksRefreshed = () => screen.queryByRole("dialog", { name: "Picks refreshed" });

describe("onboarding step 5: the 10-card stack (issue #330; AC-01-24)", () => {
  it("Build my taste shows the stack, labelled Step 5 of 5 and reading 0 of 10, before any reveal", async () => {
    const a = actions(stack(0), swipeApi());
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    expect(a.finish).toHaveBeenCalled();

    expect(screen.getByTestId("swipe-top-card").getAttribute("data-dish-name")).toBe("Starter 1");
    const bar = screen.getByRole("progressbar", { name: "Step 5 of 5" });
    expect(bar.getAttribute("aria-valuetext")).toBe(`0 of ${N}`);
    // One progress bar on the screen (DESIGN 6.2 "Step 5 progress").
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(revealShown()).toBe(false);
    expect(a.onFinished).not.toHaveBeenCalled();
  });

  // AC-03-35 retired (polish A2, 2026-12-28): the onboarding batch is the user's first batch ever, and still no
  // static answer label sits on the top card or the peek (AC-01-24 cites it).
  it("the onboarding stack (the first batch ever) draws no edge labels on the top card or the peek", async () => {
    const a = actions(stack(0), swipeApi());
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    const deck = screen.getByTestId("swipe-deck");
    expect(deck.querySelectorAll("[data-testid='swipe-edge-label'], [data-edge]")).toHaveLength(0);
    const stray = Array.from(deck.querySelectorAll("*")).filter(
      (el) =>
        el.children.length === 0 &&
        /^(Would order|Wouldn't order|No impression)$/.test(el.textContent?.trim() ?? ""),
    );
    expect(stray).toHaveLength(0);
  });
});

describe("onboarding step 5: Done on the recap opens the reveal, never Picks Refreshed (issue #330; AC-01-25, AC-03-17)", () => {
  it("the 10th answered card shows the recap, not the reveal and not Picks Refreshed", async () => {
    const api = swipeApi();
    const a = actions(stack(N - 1), api);
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Would order" })));
    expect(api.act).toHaveBeenCalledWith(expect.objectContaining({ batchId: "onb", position: N }));
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(revealShown()).toBe(false);
    expect(picksRefreshed()).toBeNull();
  });

  it("Done applies the answers and opens the reveal; no Picks Refreshed sheet, Today is not opened", async () => {
    const api = swipeApi();
    const a = actions(stack(N), api);
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    expect(revealShown()).toBe(false);

    await tapDone();
    expect(api.done).toHaveBeenCalledTimes(1);
    expect(api.done).toHaveBeenCalledWith(expect.objectContaining({ batchId: "onb" }));
    expect(revealShown()).toBe(true);
    expect(picksRefreshed()).toBeNull();
    expect(screen.queryByRole("button", { name: "See new picks" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep swiping" })).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
    expect(a.onFinished).not.toHaveBeenCalled();

    // Show my picks finishes onboarding as before (AC-01-23).
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show my picks" })));
    expect(a.complete).toHaveBeenCalledTimes(1);
    expect(a.onFinished).toHaveBeenCalledTimes(1);
  });

  it("a failed Done keeps the recap: no reveal and no sheet (AC-03-17 failure path)", async () => {
    const api = swipeApi({ doneFails: true });
    const a = actions(stack(N), api);
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    await tapDone();
    expect(api.done).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(revealShown()).toBe(false);
    expect(picksRefreshed()).toBeNull();
  });
});

/**
 * Coordinator defaults 2026-12-27 (#330), when Build my taste cannot show a stack:
 *   (a) nothing eligible to build one (the Swipe state is `rules_empty` or `out_of_cards`, or no stack at all): the
 *       reveal shows at once, as before;
 *   (b) the stack failed to load (`stack: { kind: "unavailable" }`): a visible failure state with "Try again", never a
 *       silent skip of step 5. Try again asks `actions.loadStack()` for the stack again: a batch shows step 5; nothing
 *       eligible then shows the reveal; another failure (throws, or `unavailable`) keeps the failure state.
 * Step 5 has no Back (coordinator default 2026-12-27); leaving during step 5 resumes at step 4 with the same open batch
 * (e2e/onboarding-finish.spec.ts).
 * Pinned interface addition: `OnboardingFlowActions.loadStack?(): Promise<SwipeView>`.
 */
describe("onboarding step 5 when no stack can be shown (issue #330; coordinator defaults 2026-12-27)", () => {
  const withStack = (view: SwipeView | undefined, loadStack?: () => Promise<SwipeView>) => {
    const a = actions(stack(0), swipeApi()) as unknown as Record<string, unknown>;
    a.finish = vi.fn(async () => ({ ok: true as const, reveal: { displayName: "Mei", tags: [] }, ...(view ? { stack: view } : {}) }));
    if (loadStack) a.loadStack = vi.fn(loadStack);
    return a as unknown as OnboardingFlowActions & { loadStack: ReturnType<typeof vi.fn> };
  };

  it.each<[string, SwipeView | undefined]>([
    ["no stack", undefined],
    ["rules_empty", { kind: "rules_empty" }],
    ["out_of_cards", { kind: "out_of_cards" }],
  ])("(a) nothing eligible (%s): the reveal shows at once", async (_, view) => {
    const a = withStack(view);
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    expect(revealShown()).toBe(true);
    expect(screen.queryByTestId("swipe-top-card")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("(b) a load error shows a failure state with Try again, not the reveal and not step 5", async () => {
    const a = withStack({ kind: "unavailable" }, async () => stack(0));
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(revealShown()).toBe(false);
    expect(screen.queryByTestId("swipe-top-card")).toBeNull();
    expect(a.loadStack).not.toHaveBeenCalled();
    expect(a.onFinished).not.toHaveBeenCalled();
  });

  it("(b) Try again that loads the stack shows step 5", async () => {
    const a = withStack({ kind: "unavailable" }, async () => stack(0));
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(a.loadStack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("progressbar", { name: "Step 5 of 5" })).toBeTruthy();
    expect(screen.getByTestId("swipe-top-card").getAttribute("data-dish-name")).toBe("Starter 1");
    expect(revealShown()).toBe(false);
  });

  it("(b) Try again that finds nothing eligible shows the reveal", async () => {
    const a = withStack({ kind: "unavailable" }, async () => ({ kind: "rules_empty" }));
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(a.loadStack).toHaveBeenCalledTimes(1);
    expect(revealShown()).toBe(true);
  });

  it("(b) Try again that fails again keeps the failure state; the next Try again can still succeed", async () => {
    let calls = 0;
    const a = withStack({ kind: "unavailable" }, async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      if (calls === 2) return { kind: "unavailable" };
      return stack(0);
    });
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    for (let i = 0; i < 2; i += 1) {
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
      expect(revealShown()).toBe(false);
      expect(screen.queryByTestId("swipe-top-card")).toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    }
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(a.loadStack).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("progressbar", { name: "Step 5 of 5" })).toBeTruthy();
  });

  it("step 5 has no Back", async () => {
    const a = actions(stack(2), swipeApi());
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
    expect(screen.getByRole("progressbar", { name: "Step 5 of 5" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });
});
