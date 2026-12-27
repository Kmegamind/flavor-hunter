// @vitest-environment jsdom
/**
 * Today batch round 2 (#251 + #300): the card menu on the real Today screen, with the HTTP routes stubbed. Each test
 * here answers a blocking round-1 finding (.agent-handoff/today/review-safety.md, review-design.md,
 * review-correctness.md) as decided by the coordinator chat on 2026-12-27.
 *
 * Specs: docs/features/02-today.md AC-02-27, AC-02-36, AC-02-43; 07-dietary-safety.md AC-07-04, AC-07-12, AC-07-14,
 * AC-07-15, AC-07-17, AC-07-18; DESIGN 5.7 item 10, 5.9a, 8 (focus and live regions); WCAG 2.4.3.
 *
 * Interface pinned (proposed by the test writer; a rename goes through a test change request):
 *   - POST /api/picker/version takes the card's `slot`, `segment` and `sessionId` with `versionId` and
 *     `pickedVersionId`; its `result.pick` is the picked version's card built on the server (TodayPickView). The card
 *     shows exactly that pick (see src/server/picker/picker.test.ts, round 2).
 *   - POST /api/signals takes `shown: { slot, dishId }[]`: every card as the screen shows it now (both segments,
 *     after swaps and version switches); see src/server/signals/card-signals.test.ts, round 2.
 *   - When "Has something I don't eat" stored the skip term but POST /api/signals then fails, Today loads its picks
 *     again (the `loadPicks` the screen uses for Refresh picks), so no card that breaks the new term stays.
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
  pick(1, "Test noodles", { swaps: [{ kind: "milder", label: "Milder" }] }),
  pick(2, "Test rice", {}, { hiddenIngredientRisks: "Peanut oil" }),
  pick(3, "Test soup"),
  pick(4, "Test grill"),
  pick(5, "Test bun"),
  pick(6, "Test stew"),
];
const REPLACEMENT = pick(1, "Test dumplings");
const SWAPPED = pick(1, "Test mild noodles");
const PORK_VERSION_ID = "d2-test-rice/pork";
/** The picked version as the server builds it: its own note, risk and the user's rules (AC-07-04, AC-07-15). */
const SERVER_VERSION_PICK = pick(
  2,
  "Test rice",
  {
    dietaryRules: ["pork_free"],
    notes: [{ rule: "pork_free", text: "Ask for it without the pork." }] as unknown as TodayPickView["notes"],
  },
  { dishId: PORK_VERSION_ID, variantLabel: "With pork", hiddenIngredientRisks: "Fish sauce in the broth" },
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

/** A route answer; `{ status }` other than 200 answers that status with `{ error }`. */
type Route = (body: Record<string, unknown>) => unknown;
const FAIL = (status: number) => ({ __status: status });

interface Call {
  path: string;
  method: string;
  body: Record<string, unknown>;
}

function stubFetch(routes: Record<string, Route>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split("?")[0]!;
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ path, method, body });
      if (path === "/api/eat-this" && method === "POST") {
        const json = {
          result: { mealLogId: "m-1", dishId: body.dishId, newStamp: false, firstStamp: false, firstForPlace: false, place: null, levelUp: null },
        };
        return new Response(JSON.stringify(json), { status: 200 });
      }
      if (path.startsWith("/api/eat-this")) return new Response(JSON.stringify({ meals: [] }), { status: 200 });
      const route = routes[path];
      const answer = route ? route(body) : {};
      const status = (answer as { __status?: number } | null)?.__status;
      if (status) return new Response(JSON.stringify({ error: "unavailable" }), { status });
      return new Response(JSON.stringify(answer), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// A weekday before 19:00, so Cook at home (slots 1-3) is the default segment.
const FRIDAY_EVENING = () => new Date(2026, 11, 18, 18, 30);

let calls: Call[] = [];
async function showPicks(routes: Record<string, Route>, loads: readonly (readonly TodayPickView[])[] = [PICKS]) {
  calls = stubFetch(routes);
  let n = 0;
  const loadPicks = vi.fn(async () => result(loads[Math.min(n++, loads.length - 1)]!));
  render(<TodayScreen places={PLACES} loadPicks={loadPicks} now={FRIDAY_EVENING} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show my picks" })));
  await act(async () => {});
  return loadPicks;
}

const card = (name: string) =>
  screen.queryAllByRole("article").find((a) => within(a).queryByRole("heading", { name }) !== null) ?? null;
const cardNames = () => screen.getAllByRole("article").map((a) => within(a).getAllByRole("heading")[0]!.textContent);
const settle = () => act(async () => {});
async function openMenu(dish: string, action: string) {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: `More for ${dish}` })));
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: action })));
  await settle();
}
const callsTo = (path: string) => calls.filter((c) => c.path === path);
/** Text of every polite live region on the page (toasts are `role="status"`). */
const announced = () =>
  Array.from(document.querySelectorAll('[aria-live="polite"], [role="status"]'))
    .map((el) => el.textContent ?? "")
    .join(" | ");

const pickerRoutes: Record<string, Route> = {
  "/api/picker/versions": () => ({
    result: { options: [{ versionId: PORK_VERSION_ID, name: "Test rice", variantLabel: "With pork", versionNote: null }] },
  }),
  "/api/picker/version": (body) => ({
    result: { choiceId: "c-1", conceptId: "d2-test-rice", versionId: body.pickedVersionId, pick: SERVER_VERSION_PICK },
  }),
  "/api/picker/undo-version": (body) => ({ result: { choiceId: body.choiceId } }),
  "/api/picker/ingredients": () => ({
    result: { options: [{ ingredient: "Pork belly", term: "pork", terms: ["pork"], optional: false }] },
  }),
  "/api/picker/ingredient": (body) => ({ result: { term: body.term, terms: [body.term] } }),
};

async function pickVersion(dish: string) {
  await openMenu(dish, "Not the version I know");
  const dialog = await screen.findByRole("dialog", { name: "Which version do you know?" });
  const row = await within(dialog).findByRole("button", { name: /With pork/ });
  row.focus();
  await act(async () => fireEvent.click(row));
  await settle();
}

async function pickIngredient(dish: string) {
  await openMenu(dish, "Has something I don't eat");
  const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
  await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Pork belly/ })));
  await settle();
}

describe("[safety] Not the version I know: the switched card is the server's card for the picked version (AC-02-36, AC-07-04, AC-07-12, AC-07-15)", () => {
  it("sends the card's slot with the pick and shows the picked version's notes, risks and diet tags at once, not the old card's", async () => {
    await showPicks({ ...pickerRoutes });
    expect(within(card("Test rice")!).getByText("Check with the cook: peanut oil.")).toBeTruthy();
    await pickVersion("Test rice");
    expect(callsTo("/api/picker/version")[0]?.body).toMatchObject({
      versionId: PICKS[1]!.dish.dishId,
      pickedVersionId: PORK_VERSION_ID,
      slot: 2,
      segment: "cook",
      sessionId: "s1",
    });
    const switched = card("Test rice")!;
    expect(within(switched).getByText("Ask for it without the pork.")).toBeTruthy();
    expect(within(switched).getByText("Check with the cook: fish sauce in the broth.")).toBeTruthy();
    expect(within(switched).queryByText("Check with the cook: peanut oil.")).toBeNull();
    expect(callsTo("/api/signals")).toEqual([]);
  });

  it("Eat this on the switched card logs the picked version", async () => {
    await showPicks({ ...pickerRoutes });
    await pickVersion("Test rice");
    await act(async () => fireEvent.click(within(card("Test rice")!).getByRole("button", { name: "Eat this" })));
    await settle();
    const eaten = calls.filter((c) => c.path === "/api/eat-this" && c.method === "POST");
    expect(eaten).toHaveLength(1);
    expect(eaten[0]!.body.dishId).toBe(PORK_VERSION_ID);
  });
});

describe("[safety] the menu tells the server which dish each slot shows (AC-02-27, AC-02-36, AC-07-18)", () => {
  const signalRoutes: Record<string, Route> = {
    ...pickerRoutes,
    "/api/swaps": () => ({ swapId: "swap-1", kind: "milder", pick: SWAPPED, toast: null }),
    "/api/signals": () => ({ signalId: "sig-1", replacement: REPLACEMENT, replacements: [] }),
    "/api/signals/undo": (body) => ({ signalId: body.signalId, restored: null }),
  };
  const shownIn = (body: Record<string, unknown>) =>
    Object.fromEntries(((body.shown as { slot: number; dishId: string }[] | undefined) ?? []).map((s) => [s.slot, s.dishId]));

  it("Not for me on a swapped card acts on the swapped-in dish and sends the board as shown", async () => {
    await showPicks(signalRoutes);
    await act(async () => fireEvent.click(within(card("Test noodles")!).getByRole("button", { name: "Milder" })));
    await settle();
    await openMenu("Test mild noodles", "Not for me");
    const sent = callsTo("/api/signals")[0]?.body ?? {};
    expect(sent).toMatchObject({ signal: "not_for_me", dishId: SWAPPED.dish.dishId, slot: 1, sessionId: "s1" });
    expect(shownIn(sent)).toEqual({
      1: SWAPPED.dish.dishId,
      2: PICKS[1]!.dish.dishId,
      3: PICKS[2]!.dish.dishId,
      4: PICKS[3]!.dish.dishId,
      5: PICKS[4]!.dish.dishId,
      6: PICKS[5]!.dish.dishId,
    });
  });

  it("Has something I don't eat on another card sends the version-switched and swapped cards as shown", async () => {
    await showPicks(signalRoutes);
    await pickVersion("Test rice");
    await act(async () => fireEvent.click(within(card("Test noodles")!).getByRole("button", { name: "Milder" })));
    await settle();
    await pickIngredient("Test soup");
    const sent = callsTo("/api/signals")[0]?.body ?? {};
    expect(sent).toMatchObject({ signal: "has_avoided", dishId: PICKS[2]!.dish.dishId, slot: 3 });
    expect(shownIn(sent)).toMatchObject({ 1: SWAPPED.dish.dishId, 2: PORK_VERSION_ID, 3: PICKS[2]!.dish.dishId });
  });
});

describe("[safety] Has something I don't eat: a failure after the skip term was stored never leaves a card that breaks it (AC-02-36, AC-02-43, AC-07-18)", () => {
  it("when POST /api/signals fails after the term is stored, Today loads its picks again and shows only the server's board", async () => {
    // The second load is what the server answers with the new term: Test rice (pork) is gone.
    const after = [PICKS[0]!, pick(2, "Test congee"), ...PICKS.slice(2)];
    const loadPicks = await showPicks({ ...pickerRoutes, "/api/signals": () => FAIL(503) }, [PICKS, after]);
    await pickIngredient("Test rice");
    await settle();
    expect(callsTo("/api/picker/ingredient")).toHaveLength(1);
    expect(loadPicks).toHaveBeenCalledTimes(2);
    expect(card("Test rice")).toBeNull();
    expect(cardNames()).toEqual(["Test noodles", "Test congee", "Test soup"]);
  });
});

describe("focus and announcements after a card changes (DESIGN 5.9a, 8; WCAG 2.4.3; review-design finding 1)", () => {
  const notForMeRoutes: Record<string, Route> = {
    ...pickerRoutes,
    "/api/signals": () => ({ signalId: "sig-1", replacement: REPLACEMENT }),
    "/api/signals/undo": (body) => ({ signalId: body.signalId, restored: PICKS[0] }),
  };
  /** A keyboard user's activation: the control has focus when it is pressed (fireEvent.click alone moves no focus). */
  const press = async (button: HTMLElement) => {
    button.focus();
    await act(async () => fireEvent.click(button));
  };
  /** Focus is on an element inside the card that now shows `name`, never on the page body. */
  const focusIsIn = (name: string) => {
    const active = document.activeElement;
    expect(active, "focus is not lost to the page").not.toBe(document.body);
    expect(card(name)?.contains(active) ?? false, `focus is inside the ${name} card`).toBe(true);
  };

  it("after a version pick, focus stays on the switched card and a polite live region says what changed", async () => {
    await showPicks({ ...pickerRoutes });
    await pickVersion("Test rice");
    focusIsIn("Test rice");
    expect(announced()).toMatch(/not the version I know|With pork/i);
  });

  it("after Not for me, focus moves to the replacement card (the toast announces it)", async () => {
    await showPicks(notForMeRoutes);
    await openMenu("Test noodles", "Not for me");
    focusIsIn("Test dumplings");
    expect(announced()).toMatch(/show fewer dishes like this/);
  });

  it("after the caption's Undo of Not for me, focus moves to the restored card and a polite live region names it", async () => {
    await showPicks(notForMeRoutes);
    await openMenu("Test noodles", "Not for me");
    await press(within(card("Test dumplings")!).getByRole("button", { name: "Undo" }));
    await settle();
    expect(cardNames()[0]).toBe("Test noodles");
    focusIsIn("Test noodles");
    expect(announced()).toMatch(/Test noodles/);
  });

  it("after the caption's Undo of Too spicy, focus stays on that card", async () => {
    await showPicks({ "/api/signals": () => ({ signalId: "sig-2" }), "/api/signals/undo": (b) => ({ signalId: b.signalId }) });
    await openMenu("Test rice", "Too spicy");
    await press(within(card("Test rice")!).getByRole("button", { name: "Undo" }));
    await settle();
    focusIsIn("Test rice");
  });
});

// Round 2 [safety] (review-safety-r2 finding 1, coordinator 2026-12-27). Interface pinned (proposed by the safety
// reviewer; a rename goes through a test change request): the caption's Undo of a version pick sends POST
// /api/picker/undo-version `{ choiceId, versionId, slot, segment, sessionId }`, `versionId` being the version the card
// showed before the pick. Its `result.pick` is the old version re-checked by the server through the shared eligibility
// function (src/server/picker/picker.test.ts, "Undo of a version pick on a Today card"), or null. The card shows only
// that pick; on null it keeps the switched version and the caption goes. Never the remembered old card.
describe("[safety] Undo of Not the version I know shows only the server's re-checked old card (AC-02-36, AC-07-17, AC-07-18, AC-07-26)", () => {
  const OLD = PICKS[1]!; // "Test rice", hidden-ingredient risk "Peanut oil": the version that holds peanut.
  const peanutRoutes = (undoPick: TodayPickView | null): Record<string, Route> => ({
    ...pickerRoutes,
    "/api/picker/ingredients": () => ({
      result: { options: [{ ingredient: "Peanuts", term: "peanut", terms: ["peanut"], optional: false }] },
    }),
    // The skip term is stored; no card on the board holds peanut any more (the switched version does not), so
    // nothing is replaced.
    "/api/signals": () => ({ signalId: "sig-1", replacement: null, replacements: [] }),
    "/api/picker/undo-version": (body) => ({ result: { choiceId: body.choiceId, pick: undoPick } }),
  });

  async function switchThenSkipPeanutElsewhere(undoPick: TodayPickView | null) {
    await showPicks(peanutRoutes(undoPick));
    await pickVersion("Test rice");
    // "Has something I don't eat" > Peanuts on another card, after the switch.
    await openMenu("Test soup", "Has something I don't eat");
    const dialog = await screen.findByRole("dialog", { name: "What don't you eat?" });
    await act(async () => fireEvent.click(await within(dialog).findByRole("button", { name: /Peanuts/ })));
    await settle();
    expect(callsTo("/api/picker/ingredient")).toHaveLength(1);
    const switched = card("Test rice")!;
    expect(within(switched).getByText("Ask for it without the pork.")).toBeTruthy();
    await act(async () => fireEvent.click(within(switched).getByRole("button", { name: "Undo" })));
    await settle();
  }

  it("when the server answers no card (the old version now breaks a rule), the switched version stays, the old card never comes back and the caption goes", async () => {
    await switchThenSkipPeanutElsewhere(null);
    const slot2 = card("Test rice");
    expect(slot2, "slot 2 still shows a card").not.toBeNull();
    expect(within(slot2!).queryByText("Check with the cook: peanut oil."), "the remembered peanut card is not put back").toBeNull();
    expect(within(slot2!).getByText("Ask for it without the pork.")).toBeTruthy();
    expect(within(slot2!).queryByText(/Noted: not the version I know/)).toBeNull();
    expect(within(slot2!).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(callsTo("/api/picker/undo-version")[0]?.body).toMatchObject({
      choiceId: "c-1",
      versionId: OLD.dish.dishId,
      slot: 2,
      segment: "cook",
      sessionId: "s1",
    });
  });

  it("when the server answers the old version's card, the card shows exactly that card, not the remembered copy", async () => {
    // The server's re-checked card for the old version carries a note the remembered copy does not have.
    const rechecked = pick(2, "Test rice", {
      notes: [{ limit: "skip", ingredient: "Sesame", text: "Skip the sesame." }],
    });
    await switchThenSkipPeanutElsewhere(rechecked);
    const slot2 = card("Test rice")!;
    expect(within(slot2).getByText("Skip the sesame.")).toBeTruthy();
    expect(within(slot2).queryByText("Ask for it without the pork.")).toBeNull();
    expect(callsTo("/api/picker/undo-version")[0]?.body).toMatchObject({ versionId: OLD.dish.dishId, slot: 2, segment: "cook", sessionId: "s1" });
  });
});
