// @vitest-environment jsdom
/**
 * Issue #249 round 2: what the Swipe screen shows after "Done" on the batch recap, with a fake Swipe API and a
 * recorded router.
 *
 * Specs: docs/features/03-swipe.md AC-03-17 (rewritten 2026-12-27) and AC-03-18 ("Keep swiping" rewritten 2026-12-27);
 * docs/DESIGN.md 5.8a Done, 6.6 steps 1, 2 and 5; decisions.md 2026-12-27 (#249, coordinator default).
 *
 * Pinned interface (see .agent-handoff/swipe/tests.md, round 2):
 *   - `SwipeApi.done` still answers `{ kind: "applied", refresh }`. Once it has answered (the database transaction
 *     committed), the screen dismisses the recap and asks the server for the next Swipe state with `router.refresh()`
 *     exactly once: the server page then builds it from the committed state (src/app/(tabs)/swipe/page.tsx,
 *     getSwipeState), so the next batch already leaves out the skip terms and Don't show again dishes of this Done.
 *   - The new server view arrives as a new `initial` prop. The Picks Refreshed sheet stays open over it (the next batch,
 *     or the out-of-cards state of AC-03-20) until it is answered.
 *   - "Keep swiping" and dismissing close the sheet onto that state: no second reload, and never the recap again.
 *   - When Done fails: no reload, no sheet, the recap stays (the toast is tested in batch-recap.test.tsx).
 * Synthetic dishes only.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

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
beforeEach(() => {
  for (const fn of Object.values(router)) fn.mockClear();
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

const deckCard = (position: number, name: string, action: SwipeStoredAction | null, prefix = "D"): SwipeDeckCard => ({
  position,
  dishId: `${prefix}-${position}`,
  action,
  card: model(name),
  diet: { rules: [], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
});

/** The batch whose recap is open: every card answered (Crave, Would order, Wouldn't order, No impression). */
const RECAP: SwipeView = {
  kind: "batch",
  batchId: "b1",
  cards: [
    deckCard(1, "Test stew", "crave"),
    deckCard(2, "Test pie", "would_order"),
    deckCard(3, "Test soup", "wouldnt_order"),
    deckCard(4, "Test bake", "no_impression"),
  ],
  total: 4,
  swiped: 4,
  canUndo: true,
  firstBatch: false,
};

/** The next batch, as the server page builds it after the Done transaction committed. */
const NEXT: SwipeView = {
  kind: "batch",
  batchId: "b2",
  cards: [deckCard(1, "Next curry", null, "N"), deckCard(2, "Next noodles", null, "N")],
  total: 2,
  swiped: 0,
  canUndo: false,
  firstBatch: false,
};

const CHANGED = {
  steady: false,
  lines: ["New in your taste profile: Sweet-savory sauce.", "More like Test stew in your picks."],
} as unknown as PicksRefreshedView;

const picker = {
  ingredients: vi.fn(async () => []),
  versions: vi.fn(async () => []),
  pickIngredient: vi.fn(),
  pickVersion: vi.fn(),
  undoVersion: vi.fn(),
} as unknown as PickerApi;

function fakeApi(options: { fails?: boolean; hold?: boolean } = {}) {
  let release: (r: SwipeApiResult) => void = () => {};
  const api = {
    act: vi.fn(async (): Promise<SwipeApiResult> => ({ ok: false, stale: false })),
    undo: vi.fn(async (): Promise<SwipeApiResult> => ({ ok: false, stale: false })),
    done: vi.fn((): Promise<SwipeApiResult> => {
      if (options.hold) return new Promise((resolve) => (release = resolve));
      if (options.fails) return Promise.resolve({ ok: false, stale: false });
      return Promise.resolve({ ok: true, state: { kind: "applied", refresh: CHANGED } } as SwipeApiResult);
    }),
    refreshedChoice: vi.fn(async () => {}),
  };
  return { api: api as unknown as SwipeApi & typeof api, release: (r: SwipeApiResult) => release(r) };
}

function renderScreen(options: Parameters<typeof fakeApi>[0] = {}) {
  const { api, release } = fakeApi(options);
  const view = render(<SwipeScreen initial={RECAP} api={api} pickerApi={picker} />);
  /** The server's next view arriving (router.refresh re-ran the page). */
  const serverSends = async (next: SwipeView) => {
    await act(async () => view.rerender(<SwipeScreen initial={next} api={api} pickerApi={picker} />));
  };
  return { api, release, serverSends };
}

const sheet = () => screen.queryByRole("dialog", { name: "Picks refreshed" });
const recapHeaders = () => screen.queryAllByRole("heading", { level: 2 }).filter((h) => /(Crave|Would order|Wouldn't order|No impression)$/.test(h.textContent ?? ""));
const recapShown = () => recapHeaders().length > 0 || screen.queryByRole("button", { name: "Done" }) !== null;
const topCard = () => screen.queryByTestId("swipe-top-card");

async function tapDone() {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
  await act(async () => {});
}

describe("after Done commits, the recap is dismissed and Picks Refreshed opens over the next Swipe state (AC-03-17; DESIGN 6.6 step 2)", () => {
  it("Done answered: the recap is gone, the sheet shows, and the next state is asked for once, only after the commit", async () => {
    const { api, release } = renderScreen({ hold: true });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Done" })));
    // Still saving: nothing is built before the transaction commits.
    expect(router.refresh).not.toHaveBeenCalled();
    expect(recapShown()).toBe(true);
    await act(async () => release({ ok: true, state: { kind: "applied", refresh: CHANGED } } as SwipeApiResult));
    await act(async () => {});
    expect(api.done).toHaveBeenCalledOnce();
    expect(sheet()).not.toBeNull();
    expect(recapShown()).toBe(false);
    expect(screen.queryByText("Test soup")).toBeNull();
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("the next batch arriving from the server keeps the sheet open over it", async () => {
    const { serverSends } = renderScreen();
    await tapDone();
    await serverSends(NEXT);
    expect(sheet()).not.toBeNull();
    expect(topCard()?.getAttribute("data-dish-name")).toBe("Next curry");
    expect(recapShown()).toBe(false);
  });

  it("Keep swiping closes the sheet onto the next batch already behind it: no second reload, never the recap (AC-03-18)", async () => {
    const { api, serverSends } = renderScreen();
    await tapDone();
    await serverSends(NEXT);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep swiping" })));
    await act(async () => {});
    expect(sheet()).toBeNull();
    expect(recapShown()).toBe(false);
    expect(topCard()?.getAttribute("data-dish-name")).toBe("Next curry");
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(api.refreshedChoice).toHaveBeenCalledWith("keep_swiping");
  });

  it("dismissing the sheet (Escape) also closes onto the next batch, never the recap", async () => {
    const { serverSends } = renderScreen();
    await tapDone();
    await serverSends(NEXT);
    await act(async () => fireEvent.keyDown(screen.getByRole("dialog", { name: "Picks refreshed" }), { key: "Escape" }));
    await act(async () => {});
    expect(sheet()).toBeNull();
    expect(recapShown()).toBe(false);
    expect(topCard()?.getAttribute("data-dish-name")).toBe("Next curry");
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("Keep swiping before the next state has arrived never shows the recap", async () => {
    renderScreen();
    await tapDone();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep swiping" })));
    await act(async () => {});
    expect(sheet()).toBeNull();
    expect(recapShown()).toBe(false);
  });

  it("when no eligible unseen dish is left, the sheet opens over the out-of-cards state and closes onto it (AC-03-20)", async () => {
    const { serverSends } = renderScreen();
    await tapDone();
    await serverSends({ kind: "out_of_cards" });
    expect(sheet()).not.toBeNull();
    expect(screen.getByText(/You've seen everything for now\./)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep swiping" })));
    await act(async () => {});
    expect(sheet()).toBeNull();
    expect(recapShown()).toBe(false);
    expect(screen.getByText(/You've seen everything for now\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to Today" })).toBeTruthy();
  });

  it("See new picks opens Today; the recap never comes back", async () => {
    const { serverSends } = renderScreen();
    await tapDone();
    await serverSends(NEXT);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "See new picks" })));
    await act(async () => {});
    expect(router.push).toHaveBeenCalledOnce();
    expect(String(router.push.mock.calls[0]![0])).toMatch(/^\/today/);
    expect(recapShown()).toBe(false);
  });
});

describe("when Done fails, nothing moves on (AC-03-17 failure path; DESIGN 6.6 step 1)", () => {
  it("no next state is asked for, no sheet shows, and the recap stays with every pile", async () => {
    renderScreen({ fails: true });
    await tapDone();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
    expect(recapHeaders()).toHaveLength(4);
    expect(screen.getByText("Couldn't save your answers. Try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" }).hasAttribute("disabled")).toBe(false);
  });
});
