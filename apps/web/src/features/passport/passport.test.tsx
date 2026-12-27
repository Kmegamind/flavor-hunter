// @vitest-environment jsdom
/**
 * Issue #91 (docs/features/06-passport.md AC-06-07 to AC-06-10; DESIGN 5.14, 6.8, 6.9): the Food passport section on
 * My Taste and the full Passport screen.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

import { ToastProvider } from "../../ui";
import type { EatThisApi, EatThisResponse } from "../eat-this/api";
import { MyTasteScreen } from "../my-taste/my-taste-screen";
import type { SwipeDeckCard } from "../swipe/stack/types";

import { FoodPassportSection } from "./food-passport-section";
import { EMPTY_PASSPORT_LINE, emptySlots, type PassportView, type StampView } from "./model";
import { PassportScreen } from "./passport-screen";

// Neutral examples only (PLACE DATA RULE).
const JP = { name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" };
const XT = { name: "Testland", flag: null };

const stamp = (i: number, count = 1, place: StampView["place"] = JP): StampView => ({
  dishId: `D${i}/ref`,
  name: `Dish ${i}`,
  place,
  count,
});

const stampsView = (n: number) => ({
  nDishes: n,
  nPlaces: n > 0 ? 1 : 0,
  recent: Array.from({ length: Math.min(n, 8) }, (_, i) => stamp(i, i === 0 ? 3 : 1)),
  groups: [],
});

afterEach(cleanup);

describe("emptySlots", () => {
  it.each([
    [0, 4],
    [1, 3],
    [3, 1],
    [4, 0],
    [5, 3],
    [8, 0],
  ])("%i stamps leave %i faint slots", (n, slots) => expect(emptySlots(n)).toBe(slots));
});

describe("Food passport on My Taste (AC-06-07, AC-06-08)", () => {
  const grid = () => screen.getByRole("list", { name: "Recent stamps" });

  it("shows the recent stamps in a grid with flag, name and the ×n badge from 2 meals", () => {
    render(<FoodPassportSection view={stampsView(3)} />);
    expect(screen.getByRole("heading", { name: "Food passport" })).toBeTruthy();
    const items = within(grid()).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(within(grid()).getByRole("img", { name: "Dish 0, Japan, eaten 3 times" })).toBeTruthy();
    expect(within(items[0]).getByText("×3")).toBeTruthy();
    expect(within(items[1]).queryByText(/×/)).toBeNull();
    expect(within(items[1]).getByText("Dish 1")).toBeTruthy();
    expect(document.querySelectorAll("[data-part=empty-slot]")).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "See all" })).toBeNull();
    expect(screen.queryByText(EMPTY_PASSPORT_LINE)).toBeNull();
  });

  it("a new stamp fades in (--duration-base, --ease-standard) with a 10 ms haptic once; older stamps do not (AC-06-05, A16)", () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true });
    const view = stampsView(3);
    render(<FoodPassportSection view={{ ...view, recent: view.recent.map((s, i) => (i === 0 ? { ...s, isNew: true } : s)) }} />);
    const items = within(grid()).getAllByRole("listitem");
    expect(items[0].getAttribute("data-new")).toBe("true");
    expect(items[0].className).toContain("starting:opacity-0");
    expect(items[0].className).toContain("duration-(--duration-base)");
    expect(items[0].className).toContain("ease-(--ease-standard)");
    expect(items[1].hasAttribute("data-new")).toBe(false);
    expect(items[1].className).not.toContain("starting:");
    expect(vibrate.mock.calls).toEqual([[10]]);
  });

  it("no new stamp: no fade, no haptic", () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true });
    render(<FoodPassportSection view={stampsView(3)} />);
    expect(document.querySelector("[data-new]")).toBeNull();
    expect(vibrate).not.toHaveBeenCalled();
  });

  it("shows at most 8 stamps and See all when there are more than 8 stamps", () => {
    render(<FoodPassportSection view={stampsView(9)} />);
    expect(within(grid()).getAllByRole("listitem")).toHaveLength(8);
    expect(document.querySelectorAll("[data-part=empty-slot]")).toHaveLength(0);
    expect(screen.getByRole("link", { name: "See all" }).getAttribute("href")).toBe("/my-taste/passport");
  });

  it("has no See all at exactly 8 stamps", () => {
    render(<FoodPassportSection view={stampsView(8)} />);
    expect(screen.queryByRole("link", { name: "See all" })).toBeNull();
  });

  it("with no stamps, shows one line and one row of empty slots", () => {
    render(<FoodPassportSection view={stampsView(0)} />);
    expect(screen.getByText(EMPTY_PASSPORT_LINE)).toBeTruthy();
    expect(document.querySelectorAll("[data-part=empty-slot]")).toHaveLength(4);
    expect(screen.queryByRole("list", { name: "Recent stamps" })).toBeNull();
  });

  it("keeps what it is given below the grid (Recently eaten)", () => {
    render(
      <FoodPassportSection view={stampsView(1)}>
        <p>Recently eaten here</p>
      </FoodPassportSection>,
    );
    expect(screen.getByText("Recently eaten here")).toBeTruthy();
  });

  it("shows a place without a flag with the PlaceMark fallback, never a made-up flag", () => {
    render(<FoodPassportSection view={{ ...stampsView(0), nDishes: 1, recent: [stamp(1, 1, XT)] }} />);
    expect(within(grid()).getByRole("img", { name: "Dish 1, Testland, eaten once" })).toBeTruthy();
  });
});

function deckCard(dishId: string, name: string): SwipeDeckCard {
  return {
    position: 1,
    dishId,
    action: null,
    card: {
      name,
      nativeName: null,
      description: "A main dish from Japan.",
      emoji: null,
      tileHue: 10,
      place: JP,
      tag: null,
      meta: null,
      reason: "",
      flavourRows: [],
    },
    diet: { rules: [], notes: [], hiddenIngredientRisks: null },
    whatGoesIn: { base: [], main: [], finish: [] },
  };
}

const VIEW: PassportView = {
  nDishes: 3,
  nPlaces: 1,
  recent: [],
  groups: [
    { key: "place:JP", title: "Japan", flag: JP.flag, stamps: [stamp(1, 2), stamp(2)] },
    {
      key: "region:West Africa",
      title: "West Africa",
      flag: null,
      stamps: [stamp(3, 1, { name: "West Africa", flag: null })],
    },
  ],
  wantToTry: [deckCard("W1/ref", "Want Dish")],
};

function fakeEatApi() {
  const eaten: unknown[] = [];
  const api: EatThisApi = {
    async eat(request) {
      eaten.push(request);
      return {
        mealLogId: "00000000-0000-4000-b000-000000000001",
        dishId: request.dishId,
        newStamp: true,
        firstStamp: false,
        firstForPlace: false,
        place: null,
        levelUp: null,
      } satisfies EatThisResponse;
    },
    async undo() {},
    async todaysMeals() {
      return [];
    },
  };
  return { api, eaten };
}

describe("the full Passport (AC-06-09, AC-06-10, AC-06-11)", () => {
  async function renderScreen(view: PassportView = VIEW) {
    const fake = fakeEatApi();
    render(
      <ToastProvider>
        <PassportScreen view={view} eatApi={fake.api} />
      </ToastProvider>,
    );
    await act(async () => {});
    return fake;
  }

  it("shows the subtitle and one section per place or region, in the server's order, with counts", async () => {
    await renderScreen();
    expect(screen.getByRole("heading", { level: 1, name: "Passport" })).toBeTruthy();
    expect(screen.getByText("3 dishes from 1 place")).toBeTruthy();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent?.replace(JP.flag, ""));
    // Issue #253: AC-06-10 revised 2026-12-23, the last section is "Want to eat" (the My dishes list name, AC-05-17).
    expect(headings).toEqual(["Japan (2)", "West Africa (1)", "Want to eat"]);
    expect(screen.getByRole("heading", { name: "Japan (2)" }).textContent).toContain(JP.flag);
    const japan = screen.getByRole("list", { name: "Japan" });
    expect(within(japan).getAllByRole("listitem")).toHaveLength(2);
    expect(within(japan).getByRole("img", { name: "Dish 1, Japan, eaten 2 times" })).toBeTruthy();
  });

  it("shows Want to eat dishes as outline stamps; tapping one opens the dish with Eat this (AC-06-10)", async () => {
    const fake = await renderScreen();
    const outline = screen.getByRole("button", { name: "Want Dish, Japan, want to eat" });
    expect(outline.getAttribute("data-variant")).toBe("outline");
    fireEvent.click(outline);
    const sheet = screen.getByRole("dialog", { name: "Want Dish" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Eat this" }));
    await act(async () => {});
    expect(fake.eaten).toEqual([{ dishId: "W1/ref", source: "want_to_try", idempotencyKey: expect.any(String) }]);
  });

  it("has no Want to eat section when there are none", async () => {
    await renderScreen({ ...VIEW, wantToTry: [] });
    expect(screen.queryByRole("heading", { name: "Want to eat" })).toBeNull();
  });

  it("with no stamps, shows the empty line", async () => {
    await renderScreen({ nDishes: 0, nPlaces: 0, recent: [], groups: [], wantToTry: [] });
    expect(screen.getByText(EMPTY_PASSPORT_LINE)).toBeTruthy();
  });

  it("says so when the Passport could not load", async () => {
    render(
      <ToastProvider>
        <PassportScreen view={null} />
      </ToastProvider>,
    );
    expect(screen.getByText("Couldn't load your passport. Go back and try again.")).toBeTruthy();
  });
});

describe("My Taste places the stamp grid in its Food passport section, with Recently eaten", () => {
  it("renders the grid and keeps the Recently eaten slot in the same section", () => {
    render(
      <MyTasteScreen
        result={{
          ok: true,
          data: {
            displayName: null,
            level: { level: 1, name: "Homebody" },
            next: { name: "Taster", placesMissing: 1 },
            progress: 0.5,
            tags: [],
            nDishes: 2,
            nPlaces: 1,
            homes: [],
            onboarded: false,
          },
        }}
        cacheOwner={null}
        passport={stampsView(2)}
        recentlyEaten={<p>Recently eaten here</p>}
      />,
    );
    const section = screen.getByRole("region", { name: "Food passport" });
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(within(section).getByText("Recently eaten here")).toBeTruthy();
  });
});
