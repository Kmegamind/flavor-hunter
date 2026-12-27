// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TodayPickView, TodayPicksRequest, TodayPicksResult } from "../../server/today/picks";

import type { TodayPlace } from "./card-model";
import { TodayScreen } from "./today-screen";

afterEach(cleanup);

const PLACES: readonly TodayPlace[] = [{ iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" }];

const pick = (slot: number, name: string): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: `d${slot}`,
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
});

const result = (picks: TodayPickView[], over: Partial<TodayPicksResult> = {}): TodayPicksResult => ({
  sessionId: "s1",
  hunger: "hungry",
  mode: "cook",
  isRefresh: false,
  picks,
  home: { status: "no_home", note: null, slot: null },
  complete: picks.length === 6,
  partial: picks.length < 6,
  empty: picks.length === 0,
  engineVersion: "test",
  latencyMs: 5,
  ...over,
});

/** A loadPicks stand-in whose answers the test releases one at a time. */
function deferredLoader() {
  const calls: { request: TodayPicksRequest; resolve: (r: TodayPicksResult) => void }[] = [];
  const load = vi.fn(
    (request: TodayPicksRequest) =>
      new Promise<TodayPicksResult>((resolve) => {
        calls.push({ request, resolve });
      }),
  );
  return { load, calls };
}

// Before 19:00 on a weekday, so the Cook at home segment is the default (AC-02-09).
const FRIDAY_EVENING = () => new Date(2026, 11, 18, 18, 30);
const SATURDAY_NOON = () => new Date(2026, 11, 19, 12, 0);

// A tap on the mode toggle is remembered through PUT /api/today/mode; no request leaves the test. The screen's
// Eat this state also reads today's meals (GET /api/eat-this, issue #70): answered with none, and left out of
// the mode assertions below.
const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async (input) =>
  String(input).startsWith("/api/eat-this")
    ? new Response(JSON.stringify({ meals: [] }), { status: 200 })
    : new Response(JSON.stringify({ mode: "eat_out" }), { status: 200 }),
);
/** The calls to anything but the Eat this and Why this (issue #83) routes. */
const modeCalls = () =>
  fetchMock.mock.calls.filter(([input]) => !/^\/api\/(eat-this|reasons)/.test(String(input)));
beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const cardNames = () => screen.queryAllByRole("article").map((a) => within(a).getByRole("heading").textContent);

describe("Today screen", () => {
  it("first open: title, day/time line, hunger control on Hungry, helper line, Show my picks and the hint (AC-02-01)", () => {
    render(<TodayScreen places={PLACES} loadPicks={deferredLoader().load} now={FRIDAY_EVENING} />);
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeTruthy();
    expect(screen.getByText("Friday evening")).toBeTruthy();
    const hunger = screen.getByRole("radiogroup", { name: "How hungry are you?" });
    expect(within(hunger).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Peckish", "Hungry", "Starving"]);
    expect(within(hunger).getByRole("radio", { name: "Hungry" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("A proper meal, nothing too heavy")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show my picks" })).toBeTruthy();
    expect(screen.getByText("Tell us how hungry you are and we'll pick 6 dishes.")).toBeTruthy();
    expect(screen.queryByText("Your picks")).toBeNull();
  });

  it("hunger is the only question before picks: no Cook or eat out? and no time question (AC-02-41; #251)", () => {
    render(<TodayScreen places={PLACES} loadPicks={deferredLoader().load} now={FRIDAY_EVENING} />);
    const groups = screen.queryAllByRole("radiogroup");
    expect(groups.map((g) => g.getAttribute("aria-label") ?? g.getAttribute("aria-labelledby"))).toHaveLength(1);
    expect(screen.getByRole("radiogroup", { name: "How hungry are you?" })).toBeTruthy();
    for (const role of ["textbox", "combobox", "checkbox", "slider", "spinbutton", "switch"] as const) {
      expect(screen.queryAllByRole(role), role).toHaveLength(0);
    }
    expect(document.body.textContent).not.toMatch(/cook or eat out|how much time/i);
  });

  it("changes the helper line with the hunger level (AC-02-02)", () => {
    render(<TodayScreen places={PLACES} loadPicks={deferredLoader().load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("radio", { name: "Peckish" }));
    expect(screen.getByText("Something small to tide you over")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Starving" }));
    expect(screen.getByText("Big, filling and fast")).toBeTruthy();
  });

  it("shows placeholders at once, then the picks; the button becomes Refresh picks (AC-02-03)", async () => {
    const { load, calls } = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));

    expect(load).toHaveBeenCalledTimes(1);
    expect(calls[0].request).toMatchObject({ hunger: "hungry", mode: "cook", isRefresh: false });
    expect(Number.isInteger(calls[0].request.utcOffsetMinutes)).toBe(true);
    expect(screen.getByText("Your picks")).toBeTruthy();
    expect(screen.getAllByText("Loading")).toHaveLength(3);
    expect(screen.queryByText("Tell us how hungry you are and we'll pick 6 dishes.")).toBeNull();
    const refresh = screen.getByRole("button", { name: "Refresh picks" });
    expect(refresh.className).toContain("bg-tint-soft");

    await act(async () => calls[0].resolve(result([1, 2, 3, 4, 5, 6].map((s) => pick(s, `Dish ${s}`)))));
    expect(screen.queryAllByText("Loading")).toHaveLength(0);
    expect(cardNames()).toEqual(["Dish 1", "Dish 2", "Dish 3"]);
  });

  it("keeps a placeholder for each slot the answer leaves empty (AC-02-03 partial)", async () => {
    const { load, calls } = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    await act(async () => calls[0].resolve(result([pick(1, "Dish 1"), pick(3, "Dish 3")])));
    expect(cardNames()).toEqual(["Dish 1", "Dish 3"]);
    expect(screen.getAllByText("Loading")).toHaveLength(1);
  });

  it("does not change the picks when the hunger level changes, only on Refresh picks (AC-02-08)", async () => {
    const { load, calls } = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    await act(async () => calls[0].resolve(result([1, 2, 3, 4, 5, 6].map((s) => pick(s, `Dish ${s}`)))));

    fireEvent.click(screen.getByRole("radio", { name: "Starving" }));
    expect(load).toHaveBeenCalledTimes(1);
    expect(cardNames()).toEqual(["Dish 1", "Dish 2", "Dish 3"]);

    fireEvent.click(screen.getByRole("button", { name: "Refresh picks" }));
    expect(load).toHaveBeenCalledTimes(2);
    expect(calls[1].request).toMatchObject({ hunger: "starving", isRefresh: true });
    await act(async () => calls[1].resolve(result([1, 2, 3, 4, 5, 6].map((s) => pick(s, `Big ${s}`)), { hunger: "starving" })));
    expect(cardNames()).toEqual(["Big 1", "Big 2", "Big 3"]);
  });

  it("shows the Eat out cards when that segment is selected", async () => {
    const { load, calls } = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    await act(async () => calls[0].resolve(result([1, 2, 3, 4, 5, 6].map((s) => pick(s, `Dish ${s}`)))));
    fireEvent.click(screen.getByRole("radio", { name: "Eat out" }));
    expect(cardNames()).toEqual(["Dish 4", "Dish 5", "Dish 6"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("starts on Eat out on a Saturday when the user never chose, and on the remembered choice otherwise (AC-02-09)", async () => {
    const six = () => result([1, 2, 3, 4, 5, 6].map((s) => pick(s, `Dish ${s}`)));
    const first = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={first.load} now={SATURDAY_NOON} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    expect(first.calls[0].request).toMatchObject({ mode: "eat_out" });
    await act(async () => first.calls[0].resolve(six()));
    expect(screen.getByRole("radio", { name: "Eat out" }).getAttribute("aria-checked")).toBe("true");
    expect(cardNames()).toEqual(["Dish 4", "Dish 5", "Dish 6"]);
    cleanup();

    const second = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={second.load} now={SATURDAY_NOON} storedMode="cook" />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    expect(second.calls[0].request).toMatchObject({ mode: "cook" });
    await act(async () => second.calls[0].resolve(six()));
    expect(cardNames()).toEqual(["Dish 1", "Dish 2", "Dish 3"]);
    expect(modeCalls()).toEqual([]);
  });

  it("remembers a tapped segment through PUT /api/today/mode", async () => {
    const { load, calls } = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    await act(async () => calls[0].resolve(result([1, 2, 3, 4, 5, 6].map((s) => pick(s, `Dish ${s}`)))));
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Eat out" })));
    expect(modeCalls()).toEqual([
      ["/api/today/mode", expect.objectContaining({ method: "PUT", body: JSON.stringify({ mode: "eat_out" }) })],
    ]);
  });

  it("marks the other segment when it holds the Taste of home pick, and never without a home (AC-02-10, AC-02-13)", async () => {
    const homeIn5 = [1, 2, 3, 4, 5, 6].map((s) =>
      s === 5 ? { ...pick(s, `Dish ${s}`), isHomePick: true, tag: "taste_of_home" as const } : pick(s, `Dish ${s}`),
    );
    const withHome = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={withHome.load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    await act(async () => withHome.calls[0].resolve(result(homeIn5, { home: { status: "guaranteed", note: null, slot: 5 } })));
    expect(screen.getByRole("radio", { name: "Eat out, has your taste of home pick" })).toBeTruthy();
    // Once Eat out is selected, the marker goes: the pick is on screen with its tag.
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: /^Eat out/ })));
    expect(screen.queryByTestId("segment-marker")).toBeNull();
    expect(screen.getByText("Taste of home")).toBeTruthy();
    cleanup();

    const noHome = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={noHome.load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    await act(async () => noHome.calls[0].resolve(result([1, 2, 3, 4, 5, 6].map((s) => pick(s, `Dish ${s}`)))));
    for (const segment of ["Cook at home", "Eat out"]) {
      await act(async () => fireEvent.click(screen.getByRole("radio", { name: segment })));
      expect(screen.queryByTestId("segment-marker")).toBeNull();
      expect(screen.queryByText("Taste of home")).toBeNull();
    }
  });

  it("an answer that arrives after a newer request is ignored", async () => {
    const { load, calls } = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh picks" }));
    await act(async () => calls[1].resolve(result([1, 2, 3].map((s) => pick(s, `New ${s}`)))));
    await act(async () => calls[0].resolve(result([1, 2, 3].map((s) => pick(s, `Old ${s}`)))));
    expect(cardNames()).toEqual(["New 1", "New 2", "New 3"]);
  });

  it("arriving from the onboarding reveal: starts loading at once with Hungry, then shows the picks (AC-01-23, AC-02-03)", async () => {
    const { load, calls } = deferredLoader();
    window.history.replaceState(null, "", "/today?start=1");
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} start="1" />);

    expect(load).toHaveBeenCalledTimes(1);
    // The flag is read once: a reload opens Today as usual.
    expect(window.location.pathname + window.location.search).toBe("/today");
    expect(calls[0].request).toMatchObject({ hunger: "hungry", mode: "cook", isRefresh: false });
    expect(screen.getByRole("radio", { name: "Hungry" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getAllByText("Loading")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Show my picks" })).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh picks" })).toBeTruthy();

    await act(async () => calls[0].resolve(result([1, 2, 3, 4, 5, 6].map((s) => pick(s, `Dish ${s}`)))));
    expect(cardNames()).toEqual(["Dish 1", "Dish 2", "Dish 3"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("asks for picks only once when React runs the start effect twice (Strict Mode)", () => {
    const { load } = deferredLoader();
    render(
      <StrictMode>
        <TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} start="1" />
      </StrictMode>,
    );
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("loads fresh picks when a kept Today screen is asked to start again with a new token (AC-03-18)", async () => {
    // "See new picks" opens Today with a fresh start token; the router may reuse the Today screen it kept from the
    // onboarding reveal's /today?start=1, so the new token alone has to start the request (issue 206).
    const { load, calls } = deferredLoader();
    const { rerender } = render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} start="1" />);
    await act(async () => calls[0].resolve(result([1, 2, 3].map((s) => pick(s, `Old ${s}`)))));
    expect(load).toHaveBeenCalledTimes(1);

    rerender(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} start="1" />);
    expect(load).toHaveBeenCalledTimes(1);

    window.history.replaceState(null, "", "/today?start=k2");
    rerender(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} start="k2" />);
    expect(load).toHaveBeenCalledTimes(2);
    expect(calls[1].request).toMatchObject({ isRefresh: true });
    expect(window.location.pathname + window.location.search).toBe("/today");
    await act(async () => calls[1].resolve(result([1, 2, 3].map((s) => pick(s, `New ${s}`)))));
    expect(cardNames()).toEqual(["New 1", "New 2", "New 3"]);
  });

  it("does not load anything on a plain open", () => {
    const { load } = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
    expect(load).not.toHaveBeenCalled();
  });

  it("shows each card's diet tags and safety notes from the pick (AC-07-14, AC-07-15)", async () => {
    const { load, calls } = deferredLoader();
    render(<TodayScreen places={PLACES} loadPicks={load} now={FRIDAY_EVENING} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
    const ask: TodayPickView = {
      ...pick(1, "Ask dish"),
      dietaryRules: ["pork_free", "dairy_free"],
      notes: [{ rule: "pork_free", text: "Ask for it without the pork." }],
      dish: { ...pick(1, "Ask dish").dish, hiddenIngredientRisks: "Broth may be made with pork bones" },
    };
    await act(async () => calls[0].resolve(result([ask, pick(2, "Dish 2"), pick(3, "Dish 3")])));

    const [first, second] = screen.getAllByRole("article");
    const tags = within(first).getByRole("list", { name: "Diet" });
    expect(within(tags).getAllByRole("listitem").map((t) => t.textContent)).toEqual(["Ask without the pork", "No dairy"]);
    const notes = within(first).getByRole("list", { name: "Notes" });
    expect(within(notes).getAllByRole("listitem").map((n) => n.textContent)).toEqual([
      "Ask for it without the pork.",
      "Check with the cook: broth may be made with pork bones.",
    ]);
    // A pick with no rules, notes or risks shows neither part.
    expect(within(second).queryByRole("list", { name: "Diet" })).toBeNull();
    expect(within(second).queryByRole("list", { name: "Notes" })).toBeNull();
  });
});
