// @vitest-environment jsdom
/**
 * Issue #67: the Today empty, no-home-dish and error states (docs/features/02-today.md AC-02-12, AC-02-30, AC-02-31;
 * 07-dietary-safety.md AC-07-16), on their own and inside the Today screen.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TodayPickView, TodayPicksRequest, TodayPicksResult } from "../../../server/today/picks";
import { TodayScreen } from "../today-screen";

import { MY_RULES_HREF, TodayEmptyState, TodayErrorState, TodayHomeNote } from "./today-states";

afterEach(cleanup);

const pick = (slot: number, name: string): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: null,
  isHomePick: false,
  dietaryRules: ["peanut_free"],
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

const PLACES = [{ iso2: "JP", displayName: "Japan", flag: null }];

// A fixed weekday before 19:00, so the screen opens on Cook at home whatever the real date (AC-02-09).
const WEEKDAY_NOON = () => new Date(2026, 11, 16, 12, 0);

async function showPicks(load: (r: TodayPicksRequest) => Promise<TodayPicksResult>) {
  render(<TodayScreen places={PLACES} loadPicks={load} now={WEEKDAY_NOON} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Show my picks" }));
  });
}

describe("TodayEmptyState (AC-02-30)", () => {
  it("says nothing fits and links Review my rules to My rules", () => {
    render(<TodayEmptyState />);
    expect(screen.getByRole("heading", { name: "Nothing fits all your rules right now" })).toBeTruthy();
    const review = screen.getByRole("link", { name: "Review my rules" });
    expect(review.getAttribute("href")).toBe(MY_RULES_HREF);
    expect(MY_RULES_HREF).toBe("/my-taste/rules");
  });
});

describe("TodayErrorState (AC-02-31)", () => {
  it("shows the copy and Try again calls back", () => {
    const retry = vi.fn();
    render(<TodayErrorState onRetry={retry} />);
    expect(screen.getByRole("heading", { name: "Couldn't load picks" })).toBeTruthy();
    expect(screen.getByText("Check your connection and try again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("TodayHomeNote (AC-02-12)", () => {
  it("shows the one-line note when no home dish fits the rules", () => {
    render(
      <TodayHomeNote
        home={{ status: "no_eligible_home_dish", note: "No dishes from home fit your rules right now.", slot: null }}
      />,
    );
    expect(screen.getByText("No dishes from home fit your rules right now.")).toBeTruthy();
  });

  it.each([
    { status: "guaranteed", note: null, slot: 1 },
    { status: "no_home", note: null, slot: null },
  ] as const)("shows nothing when the status is $status", (home) => {
    const { container } = render(<TodayHomeNote home={home} />);
    expect(container.textContent).toBe("");
  });
});

describe("Today screen states", () => {
  it("empty answer: the empty state replaces the mode toggle and every card; no dish is shown (AC-07-16) [safety]", async () => {
    // Even if an answer marked empty carried a pick, the screen must not show it.
    await showPicks(async () => result([pick(1, "Peanut stew")], { empty: true }));
    expect(screen.getByRole("heading", { name: "Nothing fits all your rules right now" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review my rules" })).toBeTruthy();
    expect(screen.queryByText("Peanut stew")).toBeNull();
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(screen.queryByRole("radiogroup", { name: /cook at home|eat out/i })).toBeNull();
    expect(document.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
  });

  it("no eligible home dish: the note shows above the cards and no Taste of home tag", async () => {
    await showPicks(async () =>
      result([pick(1, "A"), pick(2, "B"), pick(3, "C")], {
        home: { status: "no_eligible_home_dish", note: "No dishes from home fit your rules right now.", slot: null },
      }),
    );
    expect(screen.getByText("No dishes from home fit your rules right now.")).toBeTruthy();
    expect(screen.queryByText("Taste of home")).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(3);
  });

  it("error: the error state shows, the hunger control stays usable and Try again asks again with the new level (AC-02-31)", async () => {
    const calls: TodayPicksRequest[] = [];
    let fail = true;
    await showPicks(async (r) => {
      calls.push(r);
      if (fail) throw new Error("offline");
      return result([pick(1, "A"), pick(2, "B"), pick(3, "C")]);
    });
    expect(screen.getByRole("heading", { name: "Couldn't load picks" })).toBeTruthy();
    expect(screen.queryAllByRole("article")).toHaveLength(0);

    const hunger = screen.getByRole("radiogroup", { name: "How hungry are you?" });
    fireEvent.click(within(hunger).getByRole("radio", { name: "Starving" }));
    expect(within(hunger).getByRole("radio", { name: "Starving" }).getAttribute("aria-checked")).toBe("true");

    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(calls.map((c) => c.hunger)).toEqual(["hungry", "starving"]);
    expect(screen.queryByRole("heading", { name: "Couldn't load picks" })).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(3);
  });
});
