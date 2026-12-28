// @vitest-environment jsdom
/**
 * Issue #358: a failed Undo on a Today card (docs/features/02-today.md AC-02-44 [safety], coordinator default pending;
 * DESIGN 6.3 "Undo failed" row, 5.11; the Swipe pattern of 03 AC-03-38; PRD rule 4), on the real Today screen with the
 * HTTP routes stubbed.
 *
 * Given an Undo of a card signal, save or version pick (the toast's Undo or the change caption's Undo) whose request
 * fails, then the toast "Couldn't undo. Try again." shows with "Try again" in the toast's Undo slot that re-sends the
 * same Undo; the card and its change caption stay exactly as they were, the caption's Undo still working, until an
 * Undo succeeds. A retry answered as already undone (`alreadyUndone: true`, see
 * src/server/signals/card-signals.test.ts) is a success.
 *
 * Interface assumed (as in feedback-answers.tsx and the Swipe stack): the toast is `toast.show({ message: COULDNT_UNDO,
 * undoLabel: "Try again", onUndo })`; POST /api/signals/undo and POST /api/picker/undo-version unchanged on the way in.
 * Synthetic dishes only.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { TodayPickView, TodayPicksResult } from "../../server/today/picks";
import type { TodayPlace } from "../today/card-model";
import { TodayScreen } from "../today/today-screen";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => {};
});

const COULDNT_UNDO = "Couldn't undo. Try again.";
const PLACES: readonly TodayPlace[] = [{ iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" }];

const idOf = (slot: number, name: string) => `d${slot}-${name.toLowerCase().replace(/\W+/g, "-")}`;
const pick = (slot: number, name: string, over: Partial<TodayPickView> = {}, dish: Partial<TodayPickView["dish"]> = {}): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: idOf(slot, name),
    name,
    variantLabel: null,
    countryCode: "JP",
    region: "East Asia",
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    hiddenIngredientRisks: null,
    ...dish,
  },
  ...over,
});

const PICKS = [
  pick(1, "Test noodles"),
  pick(2, "Test rice"),
  pick(3, "Test soup"),
  pick(4, "Test grill"),
  pick(5, "Test bun"),
  pick(6, "Test stew"),
];
const REPLACEMENT = pick(1, "Test dumplings");
const PORK_VERSION_ID = "d2-test-rice/pork";
const SERVER_VERSION_PICK = pick(
  2,
  "Test rice",
  {
    dietaryRules: ["pork_free"],
    notes: [{ rule: "pork_free", text: "Ask for it without the pork." }] as unknown as TodayPickView["notes"],
  },
  { dishId: PORK_VERSION_ID, variantLabel: "With pork" },
);

const result = (picks: readonly TodayPickView[]): TodayPicksResult => ({
  sessionId: "s1",
  hunger: "hungry",
  mode: "cook",
  isRefresh: false,
  picks: [...picks],
  home: { status: "no_home", note: null, slot: null },
  complete: true,
  partial: false,
  empty: false,
  engineVersion: "test",
  latencyMs: 5,
});

type Route = (body: Record<string, unknown>) => unknown;
/** A route answer that makes the stub answer this HTTP status. */
const FAIL = (status: number) => ({ __status: status });
/** Fails the first `n` calls with 503 (or throws a network error with `network`), then answers `ok`. */
function failing(n: number, ok: Route, network = false): Route {
  let left = n;
  return (body) => {
    if (left > 0) {
      left -= 1;
      if (network) return { __network: true };
      return FAIL(503);
    }
    return ok(body);
  };
}

interface Call {
  path: string;
  body: Record<string, unknown>;
}
let calls: Call[] = [];
function stubFetch(routes: Record<string, Route>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split("?")[0]!;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ path, body });
      if (path.startsWith("/api/eat-this")) return new Response(JSON.stringify({ meals: [] }), { status: 200 });
      const route = routes[path];
      const answer = route ? route(body) : {};
      if ((answer as { __network?: boolean } | null)?.__network) throw new TypeError("Failed to fetch");
      const status = (answer as { __status?: number } | null)?.__status;
      if (status) return new Response(JSON.stringify({ error: "unavailable" }), { status });
      return new Response(JSON.stringify(answer), { status: 200 });
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const FRIDAY_EVENING = () => new Date(2026, 11, 18, 18, 30);

async function showPicks(routes: Record<string, Route>) {
  stubFetch(routes);
  render(<TodayScreen places={PLACES} loadPicks={async () => result(PICKS)} now={FRIDAY_EVENING} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show my picks" })));
  await act(async () => {});
}

const settle = () => act(async () => {});
const card = (name: string) =>
  screen.queryAllByRole("article").find((a) => within(a).queryByRole("heading", { name }) !== null) ?? null;
const cardNames = () => screen.getAllByRole("article").map((a) => within(a).getAllByRole("heading")[0]!.textContent);
async function openMenu(dish: string, action: string) {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: `More for ${dish}` })));
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: action })));
  await settle();
}
const callsTo = (path: string) => calls.filter((c) => c.path === path);
const toasts = () => screen.queryAllByRole("status");
const toastWith = (text: string | RegExp) =>
  toasts().find((s) => (typeof text === "string" ? (s.textContent ?? "").includes(text) : text.test(s.textContent ?? ""))) ?? null;
async function tapToastAction(text: string | RegExp, action: string) {
  const toast = toastWith(text);
  expect(toast, `a toast with ${String(text)}`).not.toBeNull();
  await act(async () => fireEvent.click(within(toast!).getByRole("button", { name: action })));
  await settle();
}
async function tapCaptionUndo(dish: string) {
  await act(async () => fireEvent.click(within(card(dish)!).getByRole("button", { name: "Undo" })));
  await settle();
}

/** The failure toast: exact copy, a "Try again" action in the Undo slot, no "Undo" and no "Couldn't save". */
function expectUndoFailedToast() {
  const toast = toastWith(COULDNT_UNDO);
  expect(toast, `toast "${COULDNT_UNDO}"`).not.toBeNull();
  expect(within(toast!).getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(within(toast!).queryByRole("button", { name: "Undo" })).toBeNull();
  expect(toastWith("Couldn't save. Try again."), "not the save-failure copy").toBeNull();
}

const chipRoutes = (undo: Route): Record<string, Route> => ({
  "/api/signals": (body) => ({ signalId: `sig-${String(body.signal)}` }),
  "/api/signals/undo": undo,
});

describe("#358 Too spicy: a failed Undo keeps the card and caption and offers Try again (AC-02-44)", () => {
  it.each([
    ["503", false],
    ["network error", true],
  ])("the toast's Undo fails (%s): Couldn't undo toast with Try again; card and caption unchanged", async (_name, network) => {
    await showPicks(chipRoutes(failing(1, (b) => ({ signalId: b.signalId }), network)));
    await openMenu("Test rice", "Too spicy");
    await tapToastAction("Noted: too spicy.", "Undo");
    expectUndoFailedToast();
    expect(cardNames()).toEqual(["Test noodles", "Test rice", "Test soup"]);
    const rice = card("Test rice")!;
    expect(within(rice).getByText("Noted: too spicy"), "the caption stays").toBeTruthy();
    expect(within(rice).getByRole("button", { name: "Undo" }), "the caption's Undo stays").toBeTruthy();
  });

  it("Try again re-sends the same Undo; on success the caption goes and no failure toast is left", async () => {
    await showPicks(chipRoutes(failing(1, (b) => ({ signalId: b.signalId }))));
    await openMenu("Test rice", "Too spicy");
    await tapToastAction("Noted: too spicy.", "Undo");
    await tapToastAction(COULDNT_UNDO, "Try again");
    const undos = callsTo("/api/signals/undo");
    expect(undos).toHaveLength(2);
    expect(undos[1]!.body).toEqual(undos[0]!.body);
    expect(undos[1]!.body).toMatchObject({ signalId: "sig-too_spicy" });
    expect(within(card("Test rice")!).queryByText("Noted: too spicy")).toBeNull();
    expect(toastWith(COULDNT_UNDO)).toBeNull();
  });

  it("the caption's Undo fails: the caption stays and its Undo still works (re-sends the same Undo)", async () => {
    await showPicks(chipRoutes(failing(1, (b) => ({ signalId: b.signalId }))));
    await openMenu("Test rice", "Too spicy");
    await tapCaptionUndo("Test rice");
    expectUndoFailedToast();
    expect(within(card("Test rice")!).getByText("Noted: too spicy")).toBeTruthy();
    await tapCaptionUndo("Test rice");
    const undos = callsTo("/api/signals/undo");
    expect(undos).toHaveLength(2);
    expect(undos[1]!.body).toEqual(undos[0]!.body);
    expect(within(card("Test rice")!).queryByText("Noted: too spicy")).toBeNull();
  });

  it("a retry answered as already undone counts as a success: the caption goes, no failure toast", async () => {
    await showPicks(chipRoutes(failing(1, (b) => ({ signalId: b.signalId, alreadyUndone: true }))));
    await openMenu("Test rice", "Too spicy");
    await tapToastAction("Noted: too spicy.", "Undo");
    await tapToastAction(COULDNT_UNDO, "Try again");
    expect(within(card("Test rice")!).queryByText("Noted: too spicy")).toBeNull();
    expect(toastWith(COULDNT_UNDO)).toBeNull();
  });
});

describe("#358 [safety] Not for me: a failed Undo keeps the replacement and its caption (AC-02-44, AC-02-36)", () => {
  const routes = (undo: Route): Record<string, Route> => ({
    "/api/signals": () => ({ signalId: "sig-1", replacement: REPLACEMENT }),
    "/api/signals/undo": undo,
  });
  const restoredOk: Route = (b) => ({ signalId: b.signalId, restored: PICKS[0] });

  it("the toast's Undo fails: the replacement card and \"Replaced Test noodles\" caption stay; Couldn't undo with Try again", async () => {
    await showPicks(routes(failing(1, restoredOk)));
    await openMenu("Test noodles", "Not for me");
    await tapToastAction("show fewer", "Undo");
    expectUndoFailedToast();
    expect(cardNames()).toEqual(["Test dumplings", "Test rice", "Test soup"]);
    const replaced = card("Test dumplings")!;
    expect(within(replaced).getByText("Replaced Test noodles")).toBeTruthy();
    expect(within(replaced).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("Try again re-sends the same Undo with the slot and session and shows the server's restored dish", async () => {
    await showPicks(routes(failing(1, restoredOk)));
    await openMenu("Test noodles", "Not for me");
    await tapToastAction("show fewer", "Undo");
    await tapToastAction(COULDNT_UNDO, "Try again");
    const undos = callsTo("/api/signals/undo");
    expect(undos).toHaveLength(2);
    expect(undos[1]!.body).toEqual(undos[0]!.body);
    expect(undos[1]!.body).toMatchObject({ signalId: "sig-1", slot: 1, sessionId: "s1" });
    expect(cardNames()).toEqual(["Test noodles", "Test rice", "Test soup"]);
    expect(screen.queryByText(/^Replaced /)).toBeNull();
  });

  it("the caption's Undo fails, then works on a second tap", async () => {
    await showPicks(routes(failing(1, restoredOk)));
    await openMenu("Test noodles", "Not for me");
    await tapCaptionUndo("Test dumplings");
    expectUndoFailedToast();
    expect(within(card("Test dumplings")!).getByText("Replaced Test noodles")).toBeTruthy();
    await tapCaptionUndo("Test dumplings");
    expect(callsTo("/api/signals/undo")).toHaveLength(2);
    expect(cardNames()).toEqual(["Test noodles", "Test rice", "Test soup"]);
  });

  it("[safety] a retry answered as already undone with restored: null keeps the replacement; the old dish never comes back", async () => {
    await showPicks(routes(failing(1, (b) => ({ signalId: b.signalId, alreadyUndone: true, restored: null }))));
    await openMenu("Test noodles", "Not for me");
    await tapToastAction("show fewer", "Undo");
    await tapToastAction(COULDNT_UNDO, "Try again");
    expect(cardNames()).toEqual(["Test dumplings", "Test rice", "Test soup"]);
    expect(card("Test noodles")).toBeNull();
    expect(screen.queryByText(/^Replaced /)).toBeNull();
    expect(toastWith(COULDNT_UNDO)).toBeNull();
  });
});

describe("#358 Save to Want to eat: a failed Undo offers Try again (AC-02-44, AC-02-42)", () => {
  it("the toast's Undo fails: Couldn't undo with Try again; Try again re-sends the same Undo", async () => {
    await showPicks({
      "/api/signals": () => ({ signalId: "row-1" }),
      "/api/signals/undo": failing(1, (b) => ({ signalId: b.signalId })),
    });
    await openMenu("Test rice", "Save to Want to eat");
    await tapToastAction("Saved to Want to eat.", "Undo");
    expectUndoFailedToast();
    expect(cardNames()).toEqual(["Test noodles", "Test rice", "Test soup"]);
    await tapToastAction(COULDNT_UNDO, "Try again");
    const undos = callsTo("/api/signals/undo");
    expect(undos).toHaveLength(2);
    expect(undos[1]!.body).toEqual(undos[0]!.body);
    expect(undos[1]!.body).toMatchObject({ signalId: "row-1" });
    expect(toastWith(COULDNT_UNDO)).toBeNull();
  });
});

describe("#358 [safety] Not the version I know: a failed Undo keeps the switched card and caption (AC-02-44, AC-02-36)", () => {
  const routes = (undo: Route): Record<string, Route> => ({
    "/api/picker/versions": () => ({
      result: { options: [{ versionId: PORK_VERSION_ID, name: "Test rice", variantLabel: "With pork", versionNote: null }] },
    }),
    "/api/picker/version": (body) => ({
      result: { choiceId: "c-1", conceptId: "d2-test-rice", versionId: body.pickedVersionId, pick: SERVER_VERSION_PICK },
    }),
    "/api/picker/undo-version": undo,
  });
  async function pickVersion() {
    await openMenu("Test rice", "Not the version I know");
    const dialog = await screen.findByRole("dialog", { name: "Which version do you know?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /With pork/ })));
    await settle();
  }

  it("the caption's Undo fails: the switched version and its caption stay; Couldn't undo with Try again", async () => {
    await showPicks(routes(failing(1, (b) => ({ result: { choiceId: b.choiceId, pick: PICKS[1] } }))));
    await pickVersion();
    await tapCaptionUndo("Test rice");
    expectUndoFailedToast();
    const switched = card("Test rice")!;
    expect(within(switched).getByText("Ask for it without the pork."), "still the switched version").toBeTruthy();
    expect(within(switched).getByText("Noted: not the version I know")).toBeTruthy();
    expect(within(switched).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("Try again re-sends the same version Undo and shows the server's re-checked old card", async () => {
    await showPicks(routes(failing(1, (b) => ({ result: { choiceId: b.choiceId, pick: PICKS[1] } }))));
    await pickVersion();
    await tapCaptionUndo("Test rice");
    await tapToastAction(COULDNT_UNDO, "Try again");
    const undos = callsTo("/api/picker/undo-version");
    expect(undos).toHaveLength(2);
    expect(undos[1]!.body).toEqual(undos[0]!.body);
    expect(undos[1]!.body).toMatchObject({ choiceId: "c-1", versionId: PICKS[1]!.dish.dishId, slot: 2, segment: "cook", sessionId: "s1" });
    const back = card("Test rice")!;
    expect(within(back).queryByText("Ask for it without the pork.")).toBeNull();
    expect(within(back).queryByText("Noted: not the version I know")).toBeNull();
  });

  it("the caption's Undo still works after a failure", async () => {
    await showPicks(routes(failing(1, (b) => ({ result: { choiceId: b.choiceId, pick: PICKS[1] } }))));
    await pickVersion();
    await tapCaptionUndo("Test rice");
    await tapCaptionUndo("Test rice");
    expect(callsTo("/api/picker/undo-version")).toHaveLength(2);
    expect(within(card("Test rice")!).queryByText("Ask for it without the pork.")).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------ #358 round 2
//
// review-design blocker (DESIGN 6.3 "Undo failed": focus stays where it was; AC-02-44): Undo or Try again pressed in the
// toast dismisses that toast, so the focused button is gone. On failure (and after Try again) focus moves to that
// card's ⋯ button ("More for {dish}"), never to the page body. When the caption's Undo had focus, it still exists, so
// focus stays on it. The tests focus the button first, as a keyboard or VoiceOver user would, then activate it.

async function pressToastAction(text: string | RegExp, action: string) {
  const toast = toastWith(text);
  expect(toast, `a toast with ${String(text)}`).not.toBeNull();
  const button = within(toast!).getByRole("button", { name: action });
  button.focus();
  await act(async () => fireEvent.click(button));
  await settle();
}
const moreButton = (dish: string) => screen.getByRole("button", { name: `More for ${dish}` });
const focused = () => document.activeElement;

describe("#358 round 2: focus after a failed Undo (DESIGN 6.3, AC-02-44)", () => {
  it("Too spicy: Undo pressed in the toast fails; focus moves to that card's ⋯ button, not the page body", async () => {
    await showPicks(chipRoutes(failing(1, (b) => ({ signalId: b.signalId }))));
    await openMenu("Test rice", "Too spicy");
    await pressToastAction("Noted: too spicy.", "Undo");
    expectUndoFailedToast();
    expect(focused(), "not the page body").not.toBe(document.body);
    expect(focused()).toBe(moreButton("Test rice"));
  });

  it("Try again pressed in the toast fails again; focus moves to the card's ⋯ button", async () => {
    await showPicks(chipRoutes(failing(2, (b) => ({ signalId: b.signalId }))));
    await openMenu("Test rice", "Too spicy");
    await pressToastAction("Noted: too spicy.", "Undo");
    await pressToastAction(COULDNT_UNDO, "Try again");
    expectUndoFailedToast();
    expect(focused()).toBe(moreButton("Test rice"));
  });

  it("Try again pressed in the toast succeeds; focus moves to the card's ⋯ button, not the page body", async () => {
    await showPicks(chipRoutes(failing(1, (b) => ({ signalId: b.signalId }))));
    await openMenu("Test rice", "Too spicy");
    await pressToastAction("Noted: too spicy.", "Undo");
    await pressToastAction(COULDNT_UNDO, "Try again");
    expect(within(card("Test rice")!).queryByText("Noted: too spicy")).toBeNull();
    expect(focused()).toBe(moreButton("Test rice"));
  });

  it("[safety] Not for me: Undo pressed in the toast fails; focus moves to the replacement card's ⋯ button", async () => {
    await showPicks({
      "/api/signals": () => ({ signalId: "sig-1", replacement: REPLACEMENT }),
      "/api/signals/undo": failing(1, (b) => ({ signalId: b.signalId, restored: PICKS[0] })),
    });
    await openMenu("Test noodles", "Not for me");
    await pressToastAction("show fewer", "Undo");
    expectUndoFailedToast();
    expect(focused()).toBe(moreButton("Test dumplings"));
  });

  it("the caption's Undo had focus and fails: focus stays on the caption's Undo", async () => {
    await showPicks(chipRoutes(failing(1, (b) => ({ signalId: b.signalId }))));
    await openMenu("Test rice", "Too spicy");
    const captionUndo = within(card("Test rice")!).getByRole("button", { name: "Undo" });
    captionUndo.focus();
    await act(async () => fireEvent.click(captionUndo));
    await settle();
    expectUndoFailedToast();
    expect(focused()).toBe(within(card("Test rice")!).getByRole("button", { name: "Undo" }));
  });
});
