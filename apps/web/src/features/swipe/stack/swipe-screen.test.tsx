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
  firstBatch: false,
  ...over,
});

const okAfter = (swiped: number): SwipeApiResult => ({
  ok: true,
  state: {
    kind: "batch",
    batchId: "b",
    cards: [1, 2].map((p) => ({ position: p, action: p <= swiped ? "wouldnt_order" : null })),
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
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Wouldn't order" })));
    expect(progressNow()).toBe("1");
    expect(topName()).toBe("Test pie");
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("aria-disabled")).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(fake.undo).toHaveBeenCalledWith("b", 1);
    expect(progressNow()).toBe("0");
    expect(topName()).toBe("Test stew");
  });
});

describe("Swipe screen: failed save (AC-03-23)", () => {
  it("keeps the card on top, does not advance progress, and says so in a toast", async () => {
    const fake = api({ act: vi.fn(async (): Promise<SwipeApiResult> => ({ ok: false, stale: false })) });
    render(<SwipeScreen initial={batch()} api={fake} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Would order" })));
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
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Would order" })));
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
    expect(screen.queryByText("Your starting dishes")).toBeNull(); // the onboarding reveal title (AC-01-21)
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
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Would order" })));
    expect(screen.getByRole("dialog", { name: "Picks refreshed" })).toBeTruthy();
    expect(screen.getByText("More like Starter 3 in your picks.")).toBeTruthy();
    noOnboardingChrome();
  });
});

// Issue #248: AC-03-21 is retired (2026-12-23); the edge labels that replaced it are retired too (AC-03-35, polish A2,
// tested in swipe-card-answers.test.tsx). No tip sentence, Got it button or tutorial shows in any batch.
describe("Swipe screen: no tip in any batch (AC-03-21 and AC-03-35 retired)", () => {
  it.each([true, false])("firstBatch %s: no tip note, no Got it, no tip sentence", (firstBatch) => {
    render(<SwipeScreen initial={batch({ firstBatch })} api={api()} />);
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByRole("button", { name: "Got it" })).toBeNull();
    expect(screen.queryByText(/How to swipe/i)).toBeNull();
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

/**
 * Issue #329 (PRD rule 4 "every signal can be undone in one tap"; AC-03-13; AC-03-38, coordinator default 2026-12-27,
 * owner may change): a failed Undo shows the screen's failure toast with a "Try again" action that re-sends the same
 * Undo; the card stays where it is and progress does not change until an Undo succeeds; a second failure shows the
 * toast again. The retry is idempotent: two Undo requests for the same swipe that both land (a double tap, or a retry
 * after a request that committed but whose reply was lost) undo that one swipe only, never the swipe before it.
 *
 * Pinned interface (see .agent-handoff/329/tests.md): `SwipeApi.undo(batchId, position)` names the card whose swipe is
 * undone (the last answered card); the server undoes it only while it is the last live action and answers the current
 * state, unchanged, when that card is already undone (src/server/swipe/swipe.test.ts). The fake below plays that
 * server: an undo without a position undoes whatever is last, as the old request did.
 */
describe("Swipe screen: a failed Undo can be tried again, once per swipe (issue #329; AC-03-13, AC-03-38)", () => {
  const cards3 = [deckCard(1, "Test stew"), deckCard(2, "Test pie"), deckCard(3, "Test soup")];
  const stateOf = (total: number, swiped: number): SwipeApiResult => ({
    ok: true,
    state: {
      kind: "batch",
      batchId: "b",
      cards: Array.from({ length: total }, (_, i) => ({ position: i + 1, action: i + 1 <= swiped ? "wouldnt_order" : null })),
      swiped,
      canUndo: swiped > 0,
    },
  });

  /** A stateful stand-in for /api/swipe: `failUndos` replies fail; with `committed`, those undos were stored anyway. */
  function server(total: number, options: { failUndos?: number; committed?: boolean; hold?: boolean } = {}) {
    let failUndos = options.failUndos ?? 0;
    const held: (() => void)[] = [];
    const s = {
      swiped: 0,
      undos: [] as (number | undefined)[],
      release: async () => {
        await act(async () => {
          for (const r of held.splice(0)) r();
        });
      },
      api: undefined as unknown as SwipeApi,
    };
    const undoOnServer = (position: number | undefined): SwipeApiResult | null => {
      const target = position ?? s.swiped;
      if (s.swiped > 0 && target === s.swiped) {
        s.swiped -= 1;
        return null;
      }
      if (target > s.swiped) return null; // already undone: answer the current state, change nothing
      return { ok: false, stale: true };
    };
    s.api = {
      act: vi.fn(async () => {
        s.swiped += 1;
        return stateOf(total, s.swiped);
      }),
      undo: vi.fn((batchId: string, position?: number): Promise<SwipeApiResult> => {
        expect(batchId).toBe("b");
        s.undos.push(position);
        const answer = (): SwipeApiResult => {
          if (failUndos > 0) {
            failUndos -= 1;
            if (options.committed) undoOnServer(position);
            return { ok: false, stale: false };
          }
          return undoOnServer(position) ?? stateOf(total, s.swiped);
        };
        if (options.hold) return new Promise((resolve) => held.push(() => resolve(answer())));
        return Promise.resolve(answer());
      }) as unknown as SwipeApi["undo"],
    };
    return s;
  }

  const tapUndo = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
  const swipe = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Wouldn't order" })));
  const toastTryAgain = () => screen.getByRole("status").querySelector("button");
  const tapTryAgain = async () => {
    const button = toastTryAgain();
    expect(button?.textContent).toBe("Try again");
    await act(async () => fireEvent.click(button!));
  };

  it("fails once: the toast offers Try again, nothing moves; Try again restores the card and steps progress back", async () => {
    const s = server(2, { failUndos: 1 });
    render(<SwipeScreen initial={batch()} api={s.api} />);
    await swipe();
    expect(progressNow()).toBe("1");

    await tapUndo();
    expect(s.api.undo).toHaveBeenCalledTimes(1);
    expect(s.api.undo).toHaveBeenLastCalledWith("b", 1);
    // The card stays where it is and progress does not change until an Undo succeeds.
    expect(topName()).toBe("Test pie");
    expect(progressNow()).toBe("1");
    expect(screen.getByRole("status").textContent).toMatch(/Couldn't/);
    expect(toastTryAgain()?.textContent).toBe("Try again");

    await tapTryAgain();
    // The same Undo again: same batch, same card.
    expect(s.api.undo).toHaveBeenCalledTimes(2);
    expect(s.api.undo).toHaveBeenLastCalledWith("b", 1);
    expect(topName()).toBe("Test stew");
    expect(progressNow()).toBe("0");
    expect(s.swiped).toBe(0);
  });

  it("fails twice: the toast shows again with Try again, and nothing has changed", async () => {
    const s = server(2, { failUndos: 2 });
    render(<SwipeScreen initial={batch()} api={s.api} />);
    await swipe();
    await tapUndo();
    await tapTryAgain();
    expect(s.api.undo).toHaveBeenCalledTimes(2);
    expect(topName()).toBe("Test pie");
    expect(progressNow()).toBe("1");
    expect(s.swiped).toBe(1);
    // The second failure offers Try again again (TOAST: one at a time, the new one is on screen now).
    expect(screen.getByRole("status").textContent).toMatch(/Couldn't/);
    expect(toastTryAgain()?.textContent).toBe("Try again");

    await tapTryAgain();
    expect(topName()).toBe("Test stew");
    expect(progressNow()).toBe("0");
  });

  it("a retry after an Undo that was stored but whose reply was lost undoes that one swipe only", async () => {
    const s = server(3, { failUndos: 1, committed: true });
    render(<SwipeScreen initial={batch({ cards: cards3, total: 3 })} api={s.api} />);
    await swipe();
    await swipe();
    expect(progressNow()).toBe("2");

    await tapUndo(); // stored on the server, but the reply is lost
    expect(progressNow()).toBe("2");
    expect(s.swiped).toBe(1);

    await tapTryAgain();
    // The retry names the same swipe (card 2), so the server undoes nothing more: card 1 keeps its answer.
    expect(s.undos).toEqual([2, 2]);
    expect(s.swiped).toBe(1);
    expect(progressNow()).toBe("1");
    expect(topName()).toBe("Test pie");
  });

  it("a double tap on Undo while the first request is on its way undoes one swipe, not two", async () => {
    const s = server(3, { hold: true });
    render(<SwipeScreen initial={batch({ cards: cards3, total: 3 })} api={s.api} />);
    await swipe();
    await swipe();
    await tapUndo();
    await tapUndo();
    await s.release();
    await s.release();
    expect(s.swiped).toBe(1);
    expect(progressNow()).toBe("1");
    expect(topName()).toBe("Test pie");
  });

  it("Try again on an old failure toast, after Undo has since worked, undoes nothing more", async () => {
    const s = server(3, { failUndos: 1 });
    render(<SwipeScreen initial={batch({ cards: cards3, total: 3 })} api={s.api} />);
    await swipe();
    await swipe();
    await tapUndo(); // fails, toast with Try again stays on screen
    const stale = toastTryAgain();
    expect(stale?.textContent).toBe("Try again");
    await tapUndo(); // the user taps Undo in the bar instead: it works
    expect(s.swiped).toBe(1);
    expect(progressNow()).toBe("1");

    await act(async () => fireEvent.click(stale!));
    expect(s.swiped).toBe(1);
    expect(progressNow()).toBe("1");
    expect(topName()).toBe("Test pie");
  });

  it("fetchSwipeApi.undo sends the batch and the card position to /api/swipe/undo", async () => {
    const fetchMock = vi.fn(async () => Response.json(stateOf(2, 0).ok ? (stateOf(2, 0) as { state: unknown }).state : {}));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { fetchSwipeApi } = await import("./swipe-screen");
      await (fetchSwipeApi.undo as unknown as (batchId: string, position: number) => Promise<SwipeApiResult>)("b", 2);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/swipe/undo");
      expect(JSON.parse(String(init.body))).toEqual({ batchId: "b", position: 2 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
