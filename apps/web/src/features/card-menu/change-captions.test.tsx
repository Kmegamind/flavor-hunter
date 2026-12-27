// @vitest-environment jsdom
/**
 * Issue #227: in-card change captions after Not for me and the shared reason chips, on the real Today screen with
 * the HTTP routes stubbed.
 *
 * Specs: docs/features/02-today.md AC-02-26, AC-02-27, AC-02-36 (rewritten 2026-12-25); 04-feedback.md AC-04-10,
 * AC-04-11; 12-taste-model.md AC-12-05, AC-12-08; PRD rule 4.
 *
 * Pinned interface (see .agent-handoff/swipe/tests.md):
 *   - The menu items this batch needs: "Not for me", "Too spicy", "Too sweet". "Has something I don't eat" and "Not
 *     the version I know" are not in the Today menu in this batch (coordinator 2026-12-27; #251 builds them with their
 *     AC-02-36 confirm paths). POST /api/signals takes `signal` `not_for_me`, `too_spicy`, `too_sweet` and answers
 *     `{ signalId, replacement? }`; `replacement: null` when no eligible dish is left (AC-02-43).
 *   - POST /api/signals/undo takes `{ signalId, slot?, sessionId? }`. For a Not for me it answers
 *     `{ signalId, restored }`: the old dish as a pick re-checked against the user's current rules now, or null when
 *     it no longer passes them [safety]. The card shows `restored`, never the remembered copy (as swap Back does).
 *   - The caption line sits in the card (the `article`), with its own "Undo" button.
 * Synthetic dishes only.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

const pick = (slot: number, name: string, over: Partial<TodayPickView> = {}): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: `d${slot}-${name.toLowerCase().replace(/\W+/g, "-")}`,
    name,
    variantLabel: null,
    countryCode: "JP",
    region: "East Asia",
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    hiddenIngredientRisks: null,
  },
  ...over,
});

const PICKS = [
  pick(1, "Test noodles", { swaps: [{ kind: "milder", label: "Milder" }] }),
  pick(2, "Test rice"),
  pick(3, "Test soup"),
  pick(4, "Test grill"),
  pick(5, "Test bun"),
  pick(6, "Test stew"),
];
const REPLACEMENT = pick(1, "Test dumplings");

const result = (picks: TodayPickView[]): TodayPicksResult => ({
  sessionId: "s1",
  hunger: "hungry",
  mode: "cook",
  isRefresh: false,
  picks,
  home: { status: "no_home", note: null, slot: null },
  complete: true,
  partial: false,
  empty: false,
  engineVersion: "test",
  latencyMs: 5,
});

type Route = (body: Record<string, unknown>) => unknown;

/** fetch stubbed by path; every call is recorded with its JSON body. */
function stubFetch(routes: Record<string, Route>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0]!;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ path, body });
    if (path.startsWith("/api/eat-this")) return new Response(JSON.stringify({ meals: [] }), { status: 200 });
    const route = routes[path];
    if (!route) return new Response(JSON.stringify({}), { status: 200 });
    return new Response(JSON.stringify(route(body)), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

let calls: ReturnType<typeof stubFetch>;
beforeEach(() => {
  calls = stubFetch({});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// A weekday before 19:00, so Cook at home (slots 1-3) is the default segment.
const FRIDAY_EVENING = () => new Date(2026, 11, 18, 18, 30);

async function showPicks(routes: Record<string, Route>) {
  calls = stubFetch(routes);
  render(<TodayScreen places={PLACES} loadPicks={async () => result(PICKS)} now={FRIDAY_EVENING} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show my picks" })));
  await act(async () => {});
}

const card = (name: string) =>
  screen.getAllByRole("article").find((a) => within(a).queryByRole("heading", { name }) !== null) ?? null;
const cardNames = () => screen.getAllByRole("article").map((a) => within(a).getAllByRole("heading")[0]!.textContent);
async function choose(dish: string, action: string) {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: `More for ${dish}` })));
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: action })));
  await act(async () => {});
}
const signalCalls = () => calls.filter((c) => c.path === "/api/signals");
const undoCalls = () => calls.filter((c) => c.path === "/api/signals/undo");
const toastText = () => screen.queryAllByRole("status").map((s) => s.textContent ?? "").join(" ");

const notForMeRoutes = (restored: TodayPickView | null = PICKS[0]!): Record<string, Route> => ({
  "/api/signals": () => ({ signalId: "sig-1", replacement: REPLACEMENT }),
  "/api/signals/undo": (body) => ({ signalId: body.signalId, restored }),
});

describe("Not for me: the replacement card says \"Replaced {old dish} · Undo\" (AC-02-36, AC-02-27, AC-04-11)", () => {
  it("the replacement card shows the caption naming the old dish, and the toast stays as it is", async () => {
    await showPicks(notForMeRoutes());
    await choose("Test noodles", "Not for me");
    expect(cardNames()).toEqual(["Test dumplings", "Test rice", "Test soup"]);
    const replaced = card("Test dumplings")!;
    expect(within(replaced).getByText("Replaced Test noodles")).toBeTruthy();
    expect(within(replaced).getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(toastText()).toContain("Got it. We'll show fewer dishes like this.");
    // Captions name the dish or the chip only: no other sentence on the card.
    expect(within(replaced).queryByText(/show fewer/i)).toBeNull();
  });

  it("Undo on the caption calls the undo API once and puts the old dish back, with no caption", async () => {
    await showPicks(notForMeRoutes());
    await choose("Test noodles", "Not for me");
    await act(async () => fireEvent.click(within(card("Test dumplings")!).getByRole("button", { name: "Undo" })));
    await act(async () => {});
    expect(undoCalls()).toHaveLength(1);
    expect(undoCalls()[0]!.body).toMatchObject({ signalId: "sig-1" });
    expect(cardNames()).toEqual(["Test noodles", "Test rice", "Test soup"]);
    expect(screen.queryByText(/^Replaced /)).toBeNull();
  });

  it("[safety] Undo shows the dish the server re-checked, never the remembered copy: a dish that now breaks a rule stays hidden", async () => {
    // The user added a rule since Not for me; the undo answer's re-check refuses the old dish (restored: null).
    await showPicks(notForMeRoutes(null));
    await choose("Test noodles", "Not for me");
    await act(async () => fireEvent.click(within(card("Test dumplings")!).getByRole("button", { name: "Undo" })));
    await act(async () => {});
    expect(undoCalls()).toHaveLength(1);
    expect(card("Test noodles")).toBeNull();
    expect(screen.queryByText(/^Replaced /)).toBeNull();
  });

  // Coordinator-confirmed default (2026-12-27, tests.md open question 2): when the old dish now breaks a rule, the
  // replacement stays in its slot, the caption goes, and the old dish never shows.
  it("[safety] caption Undo with restored: null keeps the replacement, removes the caption, and asks the server with the slot", async () => {
    await showPicks(notForMeRoutes(null));
    await choose("Test noodles", "Not for me");
    await act(async () => fireEvent.click(within(card("Test dumplings")!).getByRole("button", { name: "Undo" })));
    await act(async () => {});
    expect(undoCalls()[0]!.body).toMatchObject({ signalId: "sig-1", slot: 1, sessionId: "s1" });
    expect(cardNames()).toEqual(["Test dumplings", "Test rice", "Test soup"]);
    const kept = card("Test dumplings")!;
    expect(within(kept).queryByText(/^Replaced /)).toBeNull();
    expect(within(kept).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByText(/Test noodles/)).toBeNull();
  });

  it("[safety] the toast's Undo follows the same rule: the remembered dish never comes back unchecked", async () => {
    await showPicks(notForMeRoutes(null));
    await choose("Test noodles", "Not for me");
    const toast = screen.getAllByRole("status").find((s) => /show fewer/.test(s.textContent ?? ""))!;
    await act(async () => fireEvent.click(within(toast).getByRole("button", { name: "Undo" })));
    await act(async () => {});
    expect(undoCalls()).toHaveLength(1);
    expect(card("Test noodles")).toBeNull();
    // Default 2026-12-27: the replacement stays and its caption goes.
    expect(cardNames()).toEqual(["Test dumplings", "Test rice", "Test soup"]);
    expect(screen.queryByText(/^Replaced /)).toBeNull();
  });
});

describe("Too spicy and Too sweet: the card stays and says \"Noted: {chip} · Undo\" (AC-02-36, AC-04-10)", () => {
  const chipRoutes: Record<string, Route> = {
    "/api/signals": (body) => ({ signalId: `sig-${String(body.signal)}` }),
    "/api/signals/undo": (body) => ({ signalId: body.signalId }),
  };

  it.each([
    ["Too spicy", "too_spicy", "Noted: too spicy"],
    ["Too sweet", "too_sweet", "Noted: too sweet"],
  ])("%s records %s, keeps the card, shows the caption and the toast \"%s.\"", async (action, signal, caption) => {
    await showPicks(chipRoutes);
    await choose("Test rice", action);
    expect(signalCalls()).toHaveLength(1);
    expect(signalCalls()[0]!.body).toMatchObject({ signal, dishId: PICKS[1]!.dish.dishId });
    expect(cardNames()).toEqual(["Test noodles", "Test rice", "Test soup"]);
    const rice = card("Test rice")!;
    expect(within(rice).getByText(caption)).toBeTruthy();
    expect(within(rice).getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(toastText()).toContain(`${caption}.`);
  });

  it("Undo on the caption undoes the answer once and removes the caption", async () => {
    await showPicks(chipRoutes);
    await choose("Test rice", "Too spicy");
    await act(async () => fireEvent.click(within(card("Test rice")!).getByRole("button", { name: "Undo" })));
    await act(async () => {});
    expect(undoCalls()).toHaveLength(1);
    expect(undoCalls()[0]!.body).toMatchObject({ signalId: "sig-too_spicy" });
    expect(within(card("Test rice")!).queryByText("Noted: too spicy")).toBeNull();
  });

  it("a later signal on the same card replaces the caption", async () => {
    await showPicks(chipRoutes);
    await choose("Test rice", "Too spicy");
    await choose("Test rice", "Too sweet");
    const rice = card("Test rice")!;
    expect(within(rice).queryByText("Noted: too spicy")).toBeNull();
    expect(within(rice).getByText("Noted: too sweet")).toBeTruthy();
    expect(within(rice).getAllByRole("button", { name: "Undo" })).toHaveLength(1);
  });

  // Round 2 (coordinator 2026-12-27): one caption system, #251's MenuCaptionProvider; the caption takes the swap
  // line's place (DESIGN 5.7 item 10), so the swap chips are back once the caption goes. Intent kept: the caption and
  // the swap line never show together, and after a swap the card shows the swap line, not the caption.
  it("the caption takes the swap line's place; once it goes, a swap shows the swap line and no caption", async () => {
    await showPicks({
      ...chipRoutes,
      "/api/swaps": () => ({ swapId: "swap-1", kind: "milder", pick: pick(1, "Test mild noodles"), toast: null }),
    });
    await choose("Test noodles", "Too spicy");
    expect(within(card("Test noodles")!).getByText("Noted: too spicy")).toBeTruthy();
    expect(within(card("Test noodles")!).queryByRole("button", { name: "Milder" })).toBeNull();
    await act(async () => fireEvent.click(within(card("Test noodles")!).getByRole("button", { name: "Undo" })));
    await act(async () => {});
    await act(async () => fireEvent.click(within(card("Test noodles")!).getByRole("button", { name: "Milder" })));
    await act(async () => {});
    const swapped = card("Test mild noodles")!;
    expect(within(swapped).getByText(/^Swapped: /)).toBeTruthy();
    expect(within(swapped).queryByText(/^Noted: /)).toBeNull();
  });

  it("the caption stays until picks refresh: Refresh picks clears it", async () => {
    await showPicks(chipRoutes);
    await choose("Test rice", "Too spicy");
    expect(within(card("Test rice")!).getByText("Noted: too spicy")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh picks" })));
    await act(async () => {});
    expect(screen.queryByText("Noted: too spicy")).toBeNull();
  });
});

// Today batch round 2 (coordinator 2026-12-27): #251 fills the #249 stop-gap, so the Today menu offers both picker
// chips with their AC-02-36 confirm paths (known-issues row points to #251). Intent kept: opening the menu alone calls
// no picker route.
describe("the Today menu offers both picker chips (AC-02-26, AC-02-36; #251)", () => {
  it("\"Has something I don't eat\" and \"Not the version I know\" are in the menu, and opening it calls no picker route", async () => {
    await showPicks({});
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "More for Test rice" })));
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Has something I don't eat" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Not the version I know" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Too spicy" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Too sweet" })).toBeTruthy();
    expect(calls.filter((c) => c.path.startsWith("/api/picker"))).toEqual([]);
  });
});

// Round 2, review-correctness finding 3: AC-02-43 [safety] (coordinator default 2026-12-27). Not for me with no
// eligible replacement left: the card leaves, no "Replaced" caption, the toast of AC-04-11 offers Undo, and Undo brings
// back only what the server re-checked (`restored`), never the remembered copy.
describe("Not for me with no eligible replacement left (AC-02-43, AC-02-04, AC-04-11)", () => {
  const noReplacementRoutes = (restored: TodayPickView | null): Record<string, Route> => ({
    "/api/signals": () => ({ signalId: "sig-1", replacement: null }),
    "/api/signals/undo": (body) => ({ signalId: body.signalId, restored }),
  });
  const notForMeToast = () => screen.getAllByRole("status").find((s) => /show fewer/.test(s.textContent ?? ""));

  it("the card leaves Today, no \"Replaced\" caption shows anywhere, and the toast offers Undo", async () => {
    await showPicks(noReplacementRoutes(PICKS[0]!));
    await choose("Test noodles", "Not for me");
    expect(cardNames()).toEqual(["Test rice", "Test soup"]);
    expect(screen.queryByText(/^Replaced /)).toBeNull();
    for (const article of screen.getAllByRole("article")) expect(within(article).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(within(notForMeToast()!).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("toast Undo brings back the server's re-checked dish in its place, with no caption", async () => {
    // The re-checked copy differs from the card Today remembers (a new safety note), so the test can tell them apart.
    const restored = pick(1, "Test noodles", { notes: [{ rule: "pork_free", text: "Ask for it without the pork." }] as TodayPickView["notes"] });
    await showPicks(noReplacementRoutes(restored));
    await choose("Test noodles", "Not for me");
    await act(async () => fireEvent.click(within(notForMeToast()!).getByRole("button", { name: "Undo" })));
    await act(async () => {});
    expect(undoCalls()).toHaveLength(1);
    expect(undoCalls()[0]!.body).toMatchObject({ signalId: "sig-1", slot: 1, sessionId: "s1" });
    expect(cardNames()).toEqual(["Test noodles", "Test rice", "Test soup"]);
    expect(within(card("Test noodles")!).getByText("Ask for it without the pork.")).toBeTruthy();
    expect(screen.queryByText(/^Replaced /)).toBeNull();
  });

  it("[safety] toast Undo with restored: null brings nothing back: the answer is undone, the old dish never shows", async () => {
    await showPicks(noReplacementRoutes(null));
    await choose("Test noodles", "Not for me");
    await act(async () => fireEvent.click(within(notForMeToast()!).getByRole("button", { name: "Undo" })));
    await act(async () => {});
    expect(undoCalls()).toHaveLength(1);
    expect(cardNames()).toEqual(["Test rice", "Test soup"]);
    expect(screen.queryByText(/Test noodles/)).toBeNull();
    expect(screen.queryByText(/^Replaced /)).toBeNull();
  });
});
