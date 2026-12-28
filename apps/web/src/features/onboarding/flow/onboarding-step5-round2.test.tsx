// @vitest-environment jsdom
/**
 * PR #354 round 2 (issues #250, #330): onboarding step 5 with a fake Swipe server that behaves like the real one for the
 * onboarding batch (a No impression appends a replacement card, at most ONBOARDING_REPLACEMENTS_MAX; its Undo takes the
 * card back; `loadStack` answers the dressed view of the server's state).
 *
 * Specs: docs/features/01-onboarding.md AC-01-21, AC-01-24, AC-01-25, AC-01-26; 03-swipe.md AC-03-13, AC-03-17,
 * AC-03-23, AC-03-38; DESIGN 5.12, 6.2 ("Step 5 progress", "Reveal"). Review findings: review-correctness.md 1-3,
 * review-design.md 2-4; coordinator default 2026-12-27 (an already applied onboarding batch skips step 5).
 *
 * Pinned interface (as built; see .agent-handoff/329/tests.md): `OnboardingFlowActions.finish()` answers
 * `{ ok, reveal, stack }`, `actions.loadStack()` answers the current dressed `SwipeView` (`unavailable` or a rejection
 * when it fails), `actions.swipeApi` is the step's Swipe API. In step 5 every server reload goes through `loadStack`
 * (the Swipe tab's `router.refresh()` cannot reload a view held by the flow). Synthetic dishes only.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { TASTE_CONSTANTS as K } from "../../../engine/config/taste-constants";
import type { DishCardModel } from "../../dish-card/dish-card";
import type { SwipeApi, SwipeApiResult, SwipeApiState } from "../../swipe/stack/swipe-screen";
import type { SwipeDeckCard, SwipeStoredAction, SwipeView } from "../../swipe/stack/types";
import { Reveal } from "../reveal/reveal";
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

/** A stand-in for the Swipe service and its onboarding batch (src/server/swipe/swipe.ts). */
function fakeServer(answered: readonly SwipeStoredAction[] = []) {
  const s = {
    batchId: "onb",
    cards: N,
    actions: [...answered] as SwipeStoredAction[],
    applied: false,
    /** The next `loadStack` answers: "ok", "unavailable" or "throw" (then "ok"). */
    loads: [] as ("ok" | "unavailable" | "throw" | "hold")[],
    held: [] as (() => void)[],
    /** The next answers of `act`, `undo`, `done`: "ok" or "stale". */
    actReplies: [] as ("ok" | "stale")[],
    undoReplies: [] as ("ok" | "stale")[],
    doneReplies: [] as ("ok" | "stale")[],
  };
  const replacements = () => s.cards - N;
  const noImpressions = () => s.actions.filter((a) => a === "no_impression").length;
  const state = (): SwipeApiState => ({
    kind: "batch",
    batchId: s.batchId,
    cards: Array.from({ length: s.cards }, (_, i) => ({ position: i + 1, action: s.actions[i] ?? null })),
    swiped: s.actions.length,
    canUndo: s.actions.length > 0,
  });
  const view = (): SwipeView => ({
    kind: "batch",
    batchId: s.batchId,
    cards: Array.from({ length: s.cards }, (_, i) => deckCard(i + 1, s.actions[i] ?? null)),
    total: s.cards,
    swiped: s.actions.length,
    canUndo: s.actions.length > 0,
    firstBatch: true,
  });
  const api: SwipeApi = {
    act: vi.fn(async ({ position, action }): Promise<SwipeApiResult> => {
      if (s.actReplies.shift() === "stale") return { ok: false, stale: true };
      if (position !== s.actions.length + 1) return { ok: false, stale: true };
      const stored = (action === "curious" ? "no_impression" : action) as SwipeStoredAction;
      s.actions.push(stored);
      if (stored === "no_impression" && replacements() < K.ONBOARDING_REPLACEMENTS_MAX) s.cards += 1;
      return { ok: true, state: state() };
    }),
    undo: vi.fn(async (_batchId: string, position?: number): Promise<SwipeApiResult> => {
      if (s.undoReplies.shift() === "stale") return { ok: false, stale: true };
      if (position !== s.actions.length) return { ok: false, stale: true };
      const was = s.actions.pop();
      if (was === "no_impression" && s.cards > N + Math.min(noImpressions(), K.ONBOARDING_REPLACEMENTS_MAX)) s.cards -= 1;
      return { ok: true, state: state() };
    }) as unknown as SwipeApi["undo"],
    done: vi.fn(async (): Promise<SwipeApiResult> => {
      if (s.doneReplies.shift() === "stale") return { ok: false, stale: true };
      s.applied = true;
      return { ok: true, state: { kind: "applied", refresh: { steady: true, lines: ["x"], band: null } } } as SwipeApiResult;
    }),
  };
  const loadStack = vi.fn((): Promise<SwipeView> => {
    const how = s.loads.shift() ?? "ok";
    if (how === "throw") return Promise.reject(new Error("offline"));
    if (how === "unavailable") return Promise.resolve({ kind: "unavailable" });
    if (how === "hold") return new Promise((resolve) => s.held.push(() => resolve(view())));
    return Promise.resolve(view());
  });
  return { s, api, view, loadStack };
}

const THREE: FavouriteAnswer[] = [{ dishId: "D1" }, { dishId: "D2" }, { dishId: "D3" }];
const atStep4 = { ...DEFAULT_ANSWERS, displayName: "Mei", favourites: THREE };

function actionsFor(server: ReturnType<typeof fakeServer>, first?: SwipeView): OnboardingFlowActions {
  return {
    save: vi.fn(async () => ({ ok: true as const, step: 4 as const })),
    back: vi.fn(async () => {}),
    finish: vi.fn(async () => ({ ok: true as const, reveal: { displayName: "Mei", tags: [] }, stack: first ?? server.view() })),
    cards: vi.fn(async (favourites: readonly FavouriteAnswer[]) =>
      favourites.map((favourite, i) => ({ favourite, name: `Dish ${i + 1}`, variantLabel: null, place: null, tileHue: 0, words: [] })),
    ),
    complete: vi.fn(async () => ({ ok: true })),
    onFinished: vi.fn(),
    swipeApi: server.api,
    loadStack: server.loadStack,
  } as unknown as OnboardingFlowActions;
}

const buildMyTaste = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Build my taste" })));
const tap = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
const top = () => screen.queryByTestId("swipe-top-card")?.getAttribute("data-dish-name") ?? null;
const bar = () => screen.queryByRole("progressbar", { name: "Step 5 of 5" });
const barText = () => bar()?.getAttribute("aria-valuetext") ?? null;
const revealShown = () => screen.queryByRole("button", { name: "Show my picks" }) !== null;
const errorShown = () =>
  screen.queryByRole("heading", { name: "Something went wrong" }) !== null && screen.queryByRole("button", { name: "Try again" }) !== null;

async function start(server: ReturnType<typeof fakeServer>, first?: SwipeView) {
  const a = actionsFor(server, first);
  render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
  await buildMyTaste();
  return a;
}

describe("step 5: a stale answer reloads through loadStack, never stuck (review-correctness 1; AC-01-26, AC-03-23)", () => {
  it("a stale swipe (another device answered card 1) loads the view again and shows the next card", async () => {
    const server = fakeServer();
    await start(server);
    expect(top()).toBe("Starter 1");
    server.s.actions.push("would_order"); // stored elsewhere (or a lost reply): the server is ahead
    server.s.actReplies.push("stale");
    await tap("Would order");
    expect(server.loadStack).toHaveBeenCalled();
    expect(top()).toBe("Starter 2");
    expect(barText()).toBe(`1 of ${N}`);
  });

  it("a stale swipe whose reload fails shows the error view with Try again; Try again loads the stack", async () => {
    const server = fakeServer();
    await start(server);
    server.s.actReplies.push("stale");
    server.s.loads.push("unavailable");
    await tap("Would order");
    expect(errorShown()).toBe(true);
    await tap("Try again");
    expect(top()).toBe("Starter 1");
    expect(bar()).not.toBeNull();
  });

  it("a stale Undo loads the view again", async () => {
    const server = fakeServer();
    await start(server);
    await tap("Would order");
    server.s.actions.pop(); // undone on another device
    server.s.undoReplies.push("stale");
    await tap("Undo");
    expect(server.loadStack).toHaveBeenCalled();
    expect(top()).toBe("Starter 1");
    expect(barText()).toBe(`0 of ${N}`);
  });

  it("a stale Done (another device finished the batch) reloads; the applied onboarding batch opens the reveal", async () => {
    const server = fakeServer(Array.from({ length: N }, () => "would_order" as const));
    await start(server);
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    server.s.doneReplies.push("stale");
    // The other device's Done applied it: the server now builds a later batch (not the user's first).
    const later: SwipeView = {
      kind: "batch",
      batchId: "later",
      cards: Array.from({ length: K.SWIPE_BATCH_SIZE }, (_, i) => deckCard(i + 1, null)),
      total: K.SWIPE_BATCH_SIZE,
      swiped: 0,
      canUndo: false,
      firstBatch: false,
    };
    server.loadStack.mockImplementationOnce(async () => later);
    await tap("Done");
    expect(server.loadStack).toHaveBeenCalled();
    expect(revealShown()).toBe(true);
    expect(bar()).toBeNull();
  });
});

// Issue #356 (AC-01-28) revises these two: on reaching the replacement card its load is tried again, and only when that
// retry also fails does the error view show. A No impression on the last shown card reaches the replacement at once, so
// both the load after the answer and the retry on reaching it must fail for the error view.
describe("step 5: a replacement card that fails to load is never a bare placeholder (review-correctness 2; AC-01-26, AC-01-28)", () => {
  it("No impression on the last shown card, its card fails to load twice: error view with Try again; Try again shows it", async () => {
    const server = fakeServer(Array.from({ length: N - 1 }, () => "would_order" as const));
    await start(server);
    server.s.loads.push("unavailable", "unavailable");
    await tap("No impression");
    expect(errorShown()).toBe(true);
    await tap("Try again");
    expect(top()).toBe(`Starter ${N + 1}`);
    expect(barText()).toBe(`${N - 1} of ${N}`);
    // Undo still works on the reloaded view.
    await tap("Undo");
    expect(top()).toBe(`Starter ${N}`);
  });

  it("the same when the load rejects (network)", async () => {
    const server = fakeServer(Array.from({ length: N - 1 }, () => "would_order" as const));
    await start(server);
    server.s.loads.push("throw", "throw");
    await tap("No impression");
    expect(errorShown()).toBe(true);
    await tap("Try again");
    expect(top()).toBe(`Starter ${N + 1}`);
  });
});

/**
 * Issue #356 (AC-01-28, coordinator default pending): a replacement or top-up card was added on the server but its text
 * fails to load. The cards already shown stay usable and the error view does not show while any loaded card is left to
 * answer; the stack loads the card again in the background after the next answer and when the user reaches it; only
 * when the user reaches that card and the load fails again does the error view of AC-01-26 show, and its Try again
 * resumes at the same card with the answers given kept.
 */
describe("step 5: a replacement card's text that fails to load keeps the loaded cards usable (issue #356; AC-01-28)", () => {
  it("the load fails while loaded cards are left: no error view, and the next card can be answered", async () => {
    const server = fakeServer();
    await start(server);
    server.s.loads.push("unavailable");
    await tap("No impression");
    expect(errorShown()).toBe(false);
    expect(top()).toBe("Starter 2");
    await tap("Would order");
    expect(errorShown()).toBe(false);
    expect(top()).toBe("Starter 3");
    expect(barText()).toBe(`1 of ${N}`);
  });

  it("the same when the load rejects (network)", async () => {
    const server = fakeServer();
    await start(server);
    server.s.loads.push("throw");
    await tap("No impression");
    expect(errorShown()).toBe(false);
    expect(top()).toBe("Starter 2");
  });

  it("the card is loaded again in the background after the next answer, and shows when reached", async () => {
    const server = fakeServer();
    await start(server);
    server.s.loads.push("unavailable");
    await tap("No impression");
    const afterFailure = server.loadStack.mock.calls.length;
    await tap("Would order");
    expect(server.loadStack.mock.calls.length).toBeGreaterThan(afterFailure);
    // Answered to the last loaded card, the replacement shows; no error view on the way.
    for (let i = 3; i <= N; i += 1) await tap("Would order");
    expect(errorShown()).toBe(false);
    expect(top()).toBe(`Starter ${N + 1}`);
  });

  it("reaching the card retries the load; a retry that works shows the card, no error view", async () => {
    // A No impression on the last shown card reaches its replacement at once: one failed load, then the retry works.
    const server = fakeServer(Array.from({ length: N - 1 }, () => "would_order" as const));
    await start(server);
    server.s.loads.push("unavailable");
    await tap("No impression");
    expect(errorShown()).toBe(false);
    expect(top()).toBe(`Starter ${N + 1}`);
  });

  it("only when the user reaches the card and the load fails again does the error view show; Try again resumes at the same card with the answers kept", async () => {
    const server = fakeServer(Array.from({ length: N - 2 }, () => "would_order" as const));
    await start(server);
    expect(top()).toBe(`Starter ${N - 1}`);
    // Every load fails until Try again: after the No impression, after the next answer, and on reaching the card.
    server.s.loads.push("unavailable", "unavailable", "unavailable", "unavailable");
    await tap("No impression");
    expect(errorShown()).toBe(false);
    expect(top()).toBe(`Starter ${N}`);
    await tap("Would order");
    expect(errorShown()).toBe(true);
    server.s.loads.length = 0;
    await tap("Try again");
    expect(errorShown()).toBe(false);
    expect(top()).toBe(`Starter ${N + 1}`);
    expect(barText()).toBe(`${N - 1} of ${N}`);
    expect(server.s.actions).toHaveLength(N);
  });
});

describe("step 5: counted progress, replacements and their Undo on the client (review-correctness 3; AC-01-24, AC-03-13)", () => {
  it("a No impression leaves the bar, its replacement shows later; Undo takes it back; 10 Would order then end in the recap", async () => {
    const server = fakeServer();
    await start(server);
    await tap("No impression");
    expect(barText()).toBe(`0 of ${N}`);
    expect(top()).toBe("Starter 2");
    await tap("Would order");
    expect(barText()).toBe(`1 of ${N}`);
    await tap("Undo");
    await tap("Undo");
    expect(top()).toBe("Starter 1");
    expect(barText()).toBe(`0 of ${N}`);
    expect(server.s.cards).toBe(N);
    for (let i = 0; i < N; i += 1) await tap("Would order");
    // The replacement was taken back: the recap follows the 10th counted answer, with no card or placeholder left.
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(screen.queryByTestId("swipe-top-card")).toBeNull();
  });

  it("answers given while a replacement's view loads are kept when it arrives", async () => {
    const server = fakeServer();
    await start(server);
    server.s.loads.push("hold");
    await tap("No impression");
    await tap("Would order");
    expect(barText()).toBe(`1 of ${N}`);
    await act(async () => {
      for (const r of server.s.held.splice(0)) r();
    });
    expect(top()).toBe("Starter 3");
    expect(barText()).toBe(`1 of ${N}`);
  });
});

describe("step 5: the bar shows full after the 10th counted answer (review-design 2; AC-01-24, DESIGN 6.2)", () => {
  it("answering the 10th card leaves the bar at 10 of 10 on screen", async () => {
    const server = fakeServer(Array.from({ length: N - 1 }, () => "would_order" as const));
    await start(server);
    expect(barText()).toBe(`${N - 1} of ${N}`);
    await tap("Would order");
    expect(bar()?.getAttribute("aria-valuenow")).toBe(String(N));
    expect(barText()).toBe(`${N} of ${N}`);
  });
});

describe("step 5: the error view's Try again shows it is working (review-design 4; DESIGN 5.12)", () => {
  it("while the stack loads after Try again, the button is busy and taps do nothing more", async () => {
    const server = fakeServer();
    server.s.loads.push("hold");
    await start(server, { kind: "unavailable" });
    expect(errorShown()).toBe(true);
    await tap("Try again");
    const busy = screen.getByRole("button", { name: /Try again|Loading/ });
    expect(busy.getAttribute("aria-busy") === "true" || busy.getAttribute("aria-disabled") === "true").toBe(true);
    fireEvent.click(busy);
    expect(server.loadStack).toHaveBeenCalledTimes(1);
    await act(async () => {
      for (const r of server.s.held.splice(0)) r();
    });
    expect(top()).toBe("Starter 1");
  });
});

describe("an already applied onboarding batch skips step 5 (coordinator default 2026-12-27; review-correctness 6)", () => {
  it("Build my taste with a later batch (firstBatch false) shows the reveal, never that batch as Step 5 of 5", async () => {
    const server = fakeServer();
    const later: SwipeView = {
      kind: "batch",
      batchId: "later",
      cards: Array.from({ length: K.SWIPE_BATCH_SIZE }, (_, i) => deckCard(i + 1, null)),
      total: K.SWIPE_BATCH_SIZE,
      swiped: 0,
      canUndo: false,
      firstBatch: false,
    };
    await start(server, later);
    expect(revealShown()).toBe(true);
    expect(bar()).toBeNull();
    expect(screen.queryByTestId("swipe-top-card")).toBeNull();
  });
});

describe("the reveal (AC-01-21; DESIGN 6.2 Reveal; review-design 3)", () => {
  it("after step 5, lists the three favourites first, then the dishes answered Crave in step 5", async () => {
    const answered: SwipeStoredAction[] = Array.from({ length: N }, (_, i) => (i === 2 || i === 6 ? "crave" : "would_order"));
    const server = fakeServer(answered);
    await start(server);
    await tap("Done");
    expect(revealShown()).toBe(true);
    const text = document.body.textContent ?? "";
    const order = ["Dish 1", "Dish 2", "Dish 3", "Starter 3", "Starter 7"].map((n) => text.indexOf(n));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    // Only Crave answers join: a Would order dish is not a starting dish.
    expect(text).not.toContain("Starter 1");
  });

  const favourites = [1, 2, 3].map((i) => ({
    favourite: { dishId: `D${i}` },
    name: `Dish ${i}`,
    variantLabel: null,
    place: null,
    tileHue: 0,
    words: [],
  }));
  const renderReveal = (tags: string[]) =>
    render(
      <Reveal
        reveal={{ displayName: "Mei", tags }}
        favourites={favourites as never}
        errorMessage="x"
        onShowPicks={async () => true}
      />,
    );
  const classesOf = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/);

  it("the title sits in the accent hero band, in the on-accent colour; no name and no \"you're a\" line", () => {
    renderReveal([]);
    const title = screen.getByRole("heading", { level: 1, name: "Your starting dishes" });
    const band = screen.getByTestId("reveal-band");
    expect(classesOf(band)).toContain("bg-accent");
    expect(band.contains(title)).toBe(true);
    expect(classesOf(title)).toContain("text-on-accent");
    expect(document.body.textContent).not.toMatch(/you're a/i);
    expect(document.body.textContent).not.toContain("Mei");
  });

  it("no identity capsules; a taste-profile tag shows as a row under \"Taste profile\", and none means no header", () => {
    renderReveal(["Sweet-savory sauce"]);
    expect(screen.getByText("Taste profile")).toBeTruthy();
    expect(screen.getByText("Sweet-savory sauce")).toBeTruthy();
    // Tag capsules only: the prominent "Show my picks" button is capsule-shaped by design (DESIGN 5.1).
    const capsules = Array.from(document.querySelectorAll("*")).filter(
      (el) => classesOf(el).includes("rounded-capsule") && !el.closest("button"),
    );
    expect(capsules).toEqual([]);
    cleanup();
    renderReveal([]);
    expect(screen.queryByText("Taste profile")).toBeNull();
  });
});

/**
 * Round-2 design review blocker (AC-01-21; DESIGN 6.2 Reveal): after step 5's Done the answers are applied, and only
 * then does the reveal list the taste-profile tags that meet the evidence rule (AC-12-19). Tags read at Build my taste
 * (before step 5) are out of date: a step-5 Crave can make a tag qualify, and step-5 answers can make one drop out.
 *
 * Pinned interface (see .agent-handoff/329/tests.md): `OnboardingFlowActions.revealTags(): Promise<readonly string[]>`,
 * called once after Done is applied (a server action reading the Taste profile tags, as Build my taste does). Its
 * answer replaces the step-4 tags on the reveal. When it fails, or has not answered within the 2 s budget of AC-01-21,
 * the reveal still shows (favourites and Crave rows) with no "Taste profile" section, never the step-4 tags.
 */
describe("the reveal's tags are read after step 5's Done (AC-01-21; round-2 design blocker)", () => {
  const answered: SwipeStoredAction[] = Array.from({ length: N }, (_, i) => (i === 2 ? "crave" : "would_order"));
  function withTags(revealTags: () => Promise<readonly string[]>) {
    const server = fakeServer(answered);
    const a = actionsFor(server) as unknown as Record<string, unknown>;
    a.finish = vi.fn(async () => ({
      ok: true as const,
      reveal: { displayName: "Mei", tags: ["Step-4 tag"] },
      stack: server.view(),
    }));
    a.revealTags = vi.fn(revealTags);
    return { server, a: a as unknown as OnboardingFlowActions & { revealTags: ReturnType<typeof vi.fn> } };
  }
  const startWith = async (a: OnboardingFlowActions) => {
    render(<OnboardingFlow initialStep={4} initialAnswers={atStep4} actions={a} />);
    await buildMyTaste();
  };

  it("a tag that qualifies through the step-5 answers appears, and a step-4 tag they disqualify is gone", async () => {
    const { server, a } = withTags(async () => ["Crave-made tag"]);
    await startWith(a);
    expect(a.revealTags).not.toHaveBeenCalled();
    await tap("Done");
    expect(server.s.applied).toBe(true);
    expect(a.revealTags).toHaveBeenCalledTimes(1);
    // Read after the apply, not before.
    expect((server.api.done as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]).toBeLessThan(
      a.revealTags.mock.invocationCallOrder[0]!,
    );
    expect(revealShown()).toBe(true);
    expect(screen.getByText("Taste profile")).toBeTruthy();
    expect(screen.getByText("Crave-made tag")).toBeTruthy();
    expect(screen.queryByText("Step-4 tag")).toBeNull();
  });

  it("when the read fails, the reveal shows with the favourites and Crave rows and no Taste profile section", async () => {
    const { a } = withTags(async () => {
      throw new Error("offline");
    });
    await startWith(a);
    await tap("Done");
    expect(revealShown()).toBe(true);
    for (const name of ["Dish 1", "Dish 2", "Dish 3", "Starter 3"]) expect(screen.getByText(name)).toBeTruthy();
    expect(screen.queryByText("Taste profile")).toBeNull();
    expect(screen.queryByText("Step-4 tag")).toBeNull();
  });

  it("when the read does not answer, the reveal still shows within the 2 s budget, with no Taste profile section", async () => {
    const { a } = withTags(() => new Promise<readonly string[]>(() => {}));
    await startWith(a);
    const started = Date.now();
    await tap("Done");
    await screen.findByRole("button", { name: "Show my picks" }, { timeout: 2000 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(screen.getByText("Starter 3")).toBeTruthy();
    expect(screen.queryByText("Taste profile")).toBeNull();
    expect(screen.queryByText("Step-4 tag")).toBeNull();
  });
});
