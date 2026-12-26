// @vitest-environment jsdom
/**
 * The Swipe screen's progress, Undo and states (issue #74; docs/features/03-swipe.md AC-03-12, -13, -20 to -23;
 * docs/features/07-dietary-safety.md AC-07-16), with a fake Swipe API.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

import { TASTE_CONSTANTS as K } from "../../../engine/config/taste-constants";
import type { DishCardModel } from "../../dish-card/dish-card";
import { TIP_SEEN_KEY } from "../states/tip";
import { SAVE_FAILED, SwipeScreen, type SwipeApi, type SwipeApiResult } from "./swipe-screen";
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
beforeEach(() => {
  push.mockReset();
  refresh.mockReset();
  window.localStorage.clear();
});

const model = (name: string, description = "A main dish."): DishCardModel => ({
  name,
  nativeName: null,
  description,
  emoji: null,
  tileHue: 200,
  place: { name: "Testland", flag: null },
  tag: null,
  meta: null,
  reason: "",
  flavourRows: [],
});

const deckCard = (position: number, name: string, description?: string): SwipeDeckCard => ({
  position,
  dishId: `D-${position}`,
  action: null,
  card: model(name, description),
  diet: { rules: ["dairy_free"], notes: [], hiddenIngredientRisks: null },
  whatGoesIn: { base: [], main: [], finish: [] },
});

const batch = (over: Partial<Extract<SwipeView, { kind: "batch" }>> = {}): SwipeView => ({
  kind: "batch",
  batchId: "b",
  cards: [deckCard(1, "Test stew"), deckCard(2, "Test pie")],
  total: 2,
  swiped: 0,
  canUndo: false,
  firstVisit: false,
  ...over,
});

const okAfter = (swiped: number): SwipeApiResult => ({
  ok: true,
  state: {
    kind: "batch",
    batchId: "b",
    cards: [1, 2].map((p) => ({ position: p, action: p <= swiped ? "nope" : null })),
    swiped,
    canUndo: swiped > 0,
  },
});

const api = (over: Partial<SwipeApi> = {}): SwipeApi => ({
  act: vi.fn(async () => okAfter(1)),
  undo: vi.fn(async () => okAfter(0)),
  ...over,
});

const topName = () => screen.getByTestId("swipe-top-card").getAttribute("data-dish-name");
const progressNow = () => screen.getByRole("progressbar").getAttribute("aria-valuenow");
const progressText = () => screen.getByRole("progressbar").getAttribute("aria-valuetext");

describe("Swipe screen: rules empty state (AC-07-16)", () => {
  it("[safety] shows the empty state and no dish card, progress or deck when the rules leave nothing", () => {
    render(<SwipeScreen initial={{ kind: "rules_empty" }} api={api()} />);
    expect(screen.getByRole("heading", { name: "Nothing fits all your rules right now" })).toBeTruthy();
    expect(screen.queryByTestId("swipe-top-card")).toBeNull();
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("group", { name: "Swipe actions" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review my rules" }));
    expect(push).toHaveBeenCalledWith("/my-taste/rules");
  });
});

describe("Swipe screen: out of cards (AC-03-20)", () => {
  it("shows the out-of-cards state with Back to Today", () => {
    render(<SwipeScreen initial={{ kind: "out_of_cards" }} api={api()} />);
    expect(screen.getByText("You've seen everything for now.")).toBeTruthy();
    expect(screen.queryByTestId("swipe-top-card")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(push).toHaveBeenCalledWith("/today");
  });
});

describe("Swipe screen: progress and Undo (AC-03-12, AC-03-13)", () => {
  it("shows the segmented progress under the title, and Undo disabled before the first swipe", () => {
    render(<SwipeScreen initial={batch()} api={api()} />);
    expect(progressNow()).toBe("0");
    // AC-03-12 (revised 2026-12-23; #266 round 8): the value is "{n} of {N}" and there is no visible caption.
    expect(progressText()).toBe("0 of 2");
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull();
    expect(screen.queryByText(/Your picks refresh/)).toBeNull();
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("advances on a saved swipe, and Undo brings the card back and steps progress back", async () => {
    const fake = api();
    render(<SwipeScreen initial={batch()} api={fake} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Nope" })));
    expect(progressNow()).toBe("1");
    expect(topName()).toBe("Test pie");
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("aria-disabled")).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(fake.undo).toHaveBeenCalledWith("b");
    expect(progressNow()).toBe("0");
    expect(topName()).toBe("Test stew");
  });
});

describe("Swipe screen: failed save (AC-03-23)", () => {
  it("keeps the card on top, does not advance progress, and says so in a toast", async () => {
    const fake = api({ act: vi.fn(async (): Promise<SwipeApiResult> => ({ ok: false, stale: false })) });
    render(<SwipeScreen initial={batch()} api={fake} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Want to try" })));
    expect(fake.act).toHaveBeenCalledOnce();
    expect(topName()).toBe("Test stew");
    expect(progressNow()).toBe("0");
    expect(screen.getByRole("status").textContent).toContain(SAVE_FAILED);
    expect(SAVE_FAILED).toBe("Couldn't save that swipe. Try again.");
  });
});

describe("Swipe screen: Picks Refreshed (issue #82; AC-03-17, AC-03-18)", () => {
  const refreshed = {
    steady: true,
    lines: ["Your taste is steady. Your picks are still a good fit."],
    band: null,
  } as const;
  const applied: SwipeApiResult = { ok: true, state: { kind: "applied", refresh: refreshed } };

  it("opens the sheet as soon as the last card's answer arrives, with no step in between", async () => {
    const fake = api({ act: vi.fn(async () => applied) });
    render(<SwipeScreen initial={batch({ swiped: 1, canUndo: true })} api={fake} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Want to try" })));
    expect(screen.getByRole("dialog", { name: "Picks refreshed" })).toBeTruthy();
    expect(screen.getByText(refreshed.lines[0])).toBeTruthy();
  });

  it("See new picks logs the choice and opens Today with picks loading", async () => {
    const refreshedChoice = vi.fn(async () => {});
    render(<SwipeScreen initial={{ kind: "applied", refresh: refreshed }} api={api({ refreshedChoice })} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "See new picks" })));
    expect(refreshedChoice).toHaveBeenCalledWith("see_new_picks");
    // A fresh start token each time, so a Today screen the router kept loads again (issue 206).
    expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/today\?start=[a-z0-9]+$/));
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["Keep swiping", "keep_swiping"],
    ["Escape", "dismissed"],
  ])("%s logs %s, closes the sheet and starts the next batch", async (how, choice) => {
    const refreshedChoice = vi.fn(async () => {});
    render(<SwipeScreen initial={{ kind: "applied", refresh: refreshed }} api={api({ refreshedChoice })} />);
    await act(async () => {
      if (how === "Escape") fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      else fireEvent.click(screen.getByRole("button", { name: how }));
    });
    expect(refreshedChoice).toHaveBeenCalledWith(choice);
    expect(refresh).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Swipe screen: the 10 starter cards after onboarding (AC-12-11, owner decision 2026-12-25; #266 round 6)", () => {
  // A user who finished onboarding but has no live answer gets the 10 starter cards (the server half is in
  // src/server/swipe/swipe-engine.test.ts). In normal Swipe they show with the normal progress bar and the normal
  // batch recap: no "Step n of m" label and no taste reveal ("…you're a…", 01).
  const STARTER = K.ONBOARDING_CARDS;
  const starter = (swiped = 0) =>
    batch({
      cards: Array.from({ length: STARTER }, (_, i) => ({ ...deckCard(i + 1, `Starter ${i + 1}`), action: i < swiped ? "would_order" : null })),
      total: STARTER,
      swiped,
      canUndo: swiped > 0,
    } as Partial<Extract<SwipeView, { kind: "batch" }>>);
  const noOnboardingChrome = () => {
    expect(screen.queryByText(/Step \d+ of \d+/)).toBeNull();
    expect(screen.queryByLabelText(/Step \d+ of \d+/)).toBeNull();
    expect(screen.queryByText(/you're a/i)).toBeNull();
  };

  // Round 8: the normal bar has no caption (AC-03-12 revised 2026-12-23); its value reads "0 of ONBOARDING_CARDS".
  it("shows the normal progress bar (value 0 of ONBOARDING_CARDS, no caption), with no step label and no reveal", () => {
    render(<SwipeScreen initial={starter()} api={api()} />);
    expect(progressNow()).toBe("0");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuemax")).toBe(String(STARTER));
    expect(progressText()).toBe(`0 of ${STARTER}`);
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull();
    expect(screen.queryByText(/Your picks refresh/)).toBeNull();
    noOnboardingChrome();
  });

  it("a later batch reads \"{n} of SWIPE_BATCH_SIZE\", with no caption", () => {
    render(
      <SwipeScreen
        initial={batch({
          cards: Array.from({ length: K.SWIPE_BATCH_SIZE }, (_, i) => deckCard(i + 1, `Later ${i + 1}`)),
          total: K.SWIPE_BATCH_SIZE,
        })}
        api={api()}
      />,
    );
    expect(progressText()).toBe(`0 of ${K.SWIPE_BATCH_SIZE}`);
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull();
  });

  it("the last starter card opens the normal batch recap (Picks refreshed), not a taste reveal", async () => {
    const applied: SwipeApiResult = {
      ok: true,
      state: { kind: "applied", refresh: { steady: false, lines: ["More like Starter 3 in your picks."], band: null } },
    };
    render(<SwipeScreen initial={starter(STARTER - 1)} api={api({ act: vi.fn(async () => applied) })} />);
    expect(progressText()).toBe(`${STARTER - 1} of ${STARTER}`);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Want to try" })));
    expect(screen.getByRole("dialog", { name: "Picks refreshed" })).toBeTruthy();
    expect(screen.getByText("More like Starter 3 in your picks.")).toBeTruthy();
    noOnboardingChrome();
  });
});

describe("Swipe screen: the one-time tip (AC-03-21)", () => {
  it("shows on the first visit, goes away after the first action and stays away", async () => {
    const first = render(<SwipeScreen initial={batch({ firstVisit: true })} api={api()} />);
    expect(screen.getByRole("note", { name: "How to swipe" })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Nope" })));
    expect(screen.queryByRole("note", { name: "How to swipe" })).toBeNull();
    expect(window.localStorage.getItem(TIP_SEEN_KEY)).toBe("1");
    first.unmount();

    // Back at card 1 (an undo, or a reload of the same batch): the tip does not come back.
    render(<SwipeScreen initial={batch({ firstVisit: true })} api={api()} />);
    expect(screen.queryByRole("note", { name: "How to swipe" })).toBeNull();
  });

  it("does not show when the server says this is not the first visit", () => {
    render(<SwipeScreen initial={batch({ firstVisit: false })} api={api()} />);
    expect(screen.queryByRole("note", { name: "How to swipe" })).toBeNull();
  });
});

describe("Swipe screen: enrichment arrives in place (AC-03-22)", () => {
  it("shows catalog text at once with no loader, and updates the same card when new text arrives", () => {
    const { rerender } = render(<SwipeScreen initial={batch()} api={api()} />);
    const card = screen.getByTestId("swipe-top-card");
    expect(card.textContent).toContain("A main dish.");
    expect(card.querySelector("[aria-busy='true'], [role='progressbar']")).toBeNull();

    const enriched = batch({ cards: [deckCard(1, "Test stew", "A slow bean stew."), deckCard(2, "Test pie")] });
    rerender(<SwipeScreen initial={enriched} api={api()} />);
    expect(screen.getByTestId("swipe-top-card")).toBe(card);
    expect(card.textContent).toContain("A slow bean stew.");
  });
});

describe("Swipe screen: AI enrichment (issue #98; AC-08-23, AC-03-22)", () => {
  const PAD_THAI = "\u0e1c\u0e31\u0e14\u0e44\u0e17\u0e22";
  type Answer = Awaited<ReturnType<NonNullable<SwipeApi["enrich"]>>>;

  it("asks once for the whole batch and updates the card in place when the answer arrives", async () => {
    let answer!: (value: Answer) => void;
    const enrich = vi.fn<NonNullable<SwipeApi["enrich"]>>(() => new Promise<Answer>((r) => (answer = r)));
    render(<SwipeScreen initial={batch()} api={api({ enrich })} />);
    const card = screen.getByTestId("swipe-top-card");
    // catalog text at once, no loader
    expect(card.textContent).toContain("A main dish.");
    expect(card.querySelector("[aria-busy='true'], [role='progressbar']")).toBeNull();
    expect(enrich).toHaveBeenCalledOnce();
    expect(enrich).toHaveBeenCalledWith(["D-1", "D-2"]);

    await act(async () =>
      answer([
        {
          dishId: "D-1",
          nativeName: { text: PAD_THAI, lang: "th", source: "generated" },
          description: { text: "Rice noodles with tamarind.", source: "generated" },
        },
        { dishId: "D-2", nativeName: null, description: null },
      ]),
    );
    expect(screen.getByTestId("swipe-top-card")).toBe(card);
    expect(card.textContent).toContain("Rice noodles with tamarind.");
    expect(card.textContent).not.toContain("A main dish.");
    const native = card.querySelector("[data-part='native-name']");
    expect(native?.textContent).toBe(PAD_THAI);
    expect(native?.getAttribute("lang")).toBe("th");
  });

  it("keeps catalog text when enrichment fails", async () => {
    const enrich = vi.fn(async (): Promise<Answer> => {
      throw new Error("down");
    });
    render(<SwipeScreen initial={batch()} api={api({ enrich })} />);
    await act(async () => {});
    expect(enrich).toHaveBeenCalledOnce();
    expect(screen.getByTestId("swipe-top-card").textContent).toContain("A main dish.");
  });
});
