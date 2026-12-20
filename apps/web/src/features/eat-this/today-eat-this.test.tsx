// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { TodayPickView } from "../../server/today/picks";
import { ToastProvider } from "../../ui";
import { hideTabBadge } from "../../lib/tab-badge";

import type { EatThisApi, EatThisRequest } from "./api";
import { EatThisProvider } from "./eat-this-state";
import { TodayEatThis } from "./today-eat-this";

afterEach(() => {
  cleanup();
  hideTabBadge("my-taste");
});

const PICK: TodayPickView = {
  slot: 4,
  segment: "eat",
  tag: "taste_of_home",
  isHomePick: true,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: "EA-JP-001/ref",
    name: "Test Noodles",
    variantLabel: null,
    countryCode: "JP",
    region: "East Asia",
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: 3,
    hiddenIngredientRisks: null,
  },
};

describe("TodayEatThis (AC-02-14, AC-02-23)", () => {
  it("shows Eat this, Recipe and the menu, and eats the pick with its Today context", async () => {
    const sent: EatThisRequest[] = [];
    const api: EatThisApi = {
      async eat(request) {
        sent.push(request);
        return {
          mealLogId: "00000000-0000-4000-b000-000000000001",
          dishId: request.dishId,
          newStamp: false,
          firstStamp: false,
          firstForPlace: false,
          place: null,
          levelUp: null,
        };
      },
      async undo() {},
      async todaysMeals() {
        return [];
      },
    };
    render(
      <ToastProvider>
        <EatThisProvider api={api}>
          <TodayEatThis pick={PICK} menu={<button type="button">More</button>} />
        </EatThisProvider>
      </ToastProvider>,
    );
    await act(async () => {});
    // Recipe pushes the Recipe screen for this dish (issue #101, AC-02-29).
    expect(screen.getByRole("link", { name: "Recipe" }).getAttribute("href")).toBe("/recipe/EA-JP-001%2Fref");
    expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Eat this" })));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      dishId: "EA-JP-001/ref",
      source: "today",
      today: { segment: "eat", slot: 4, isHomePick: true, tag: "taste_of_home", swapped: false },
    });
    expect(screen.getByRole("button", { name: "Eating this" })).toBeTruthy();
    expect(screen.getByText("Stamped! Test Noodles added to your Passport.")).toBeTruthy();
  });
});
