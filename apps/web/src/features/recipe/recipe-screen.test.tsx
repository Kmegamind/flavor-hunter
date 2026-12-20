// @vitest-environment jsdom
// Issue #101: the Recipe screen (AC-02-29, AC-08-15, AC-08-16, AC-08-18, AC-08-19, AC-08-20, AC-07-15).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RecipeAnswer, RecipeView } from "../../server/ai/recipe/recipe";
import type { EatThisApi } from "../eat-this/api";

import { ALLERGEN_REMINDER, RecipeScreen, type RecipeApi } from "./recipe-screen";

const DISH = { dishId: "T-1/ref", name: "Test stew" };
const DAY = "2026-12-20";

function recipe(): RecipeView {
  return {
    totalMin: 45,
    handsOnMin: 20,
    difficulty: "Easy",
    servings: 2,
    tweaks: ["Toned to Medium · 1 chili instead of 3"],
    ingredients: [
      { part: "base", name: "onion", amount: 200, unit: "g", usAmount: 7, usUnit: "oz", checkLabel: false },
      { part: "base", name: "red curry paste", amount: 30, unit: "g", usAmount: 2, usUnit: "tbsp", checkLabel: true },
      { part: "star", name: "chickpeas", amount: 400, unit: "g", usAmount: 14, usUnit: "oz", checkLabel: false },
      { part: "finish", name: "parsley", amount: null, unit: "", usAmount: null, usUnit: "", checkLabel: false },
    ],
    steps: [
      { text: "Soften the onion.", minutes: 5, cue: "until glossy" },
      { text: "Simmer the chickpeas.", minutes: 20, cue: "sauce coats a spoon" },
    ],
    tip: "Mash a few chickpeas to thicken it.",
    serveWith: "Steamed rice",
  };
}

const OK: RecipeAnswer = { status: "ok", dish: DISH, recipe: recipe(), adjustments: [] };

let loads: { dishId: string; opened: boolean }[];
let saves: { dishId: string; day: string; servings: number; ticks: readonly string[] }[];
let answers: (RecipeAnswer | "error")[];
let saved: { servings: number; ticks: string[] } | null;

const api: RecipeApi = {
  async load(dishId, opened) {
    loads.push({ dishId, opened });
    const next = answers.length > 1 ? answers.shift()! : answers[0];
    if (next === "error") throw new Error("network");
    return next;
  },
  async readState() {
    return saved;
  },
  async saveState(dishId, day, state) {
    saves.push({ dishId, day, ...state });
  },
};

const eatApi: EatThisApi = {
  eat: vi.fn(),
  undo: vi.fn(),
  todaysMeals: async () => [],
};

async function open() {
  render(<RecipeScreen dishId={DISH.dishId} api={api} eatApi={eatApi} day={DAY} />);
  await act(async () => {});
}

beforeEach(() => {
  loads = [];
  saves = [];
  answers = [OK];
  saved = null;
});
afterEach(cleanup);

describe("loading (AC-08-15)", () => {
  it("shows placeholder rows and 'Writing your recipe…' until the recipe arrives", async () => {
    let release!: (a: RecipeAnswer) => void;
    const slow: RecipeApi = { ...api, load: () => new Promise((r) => (release = r)) };
    render(<RecipeScreen dishId={DISH.dishId} api={slow} eatApi={eatApi} day={DAY} />);
    expect(screen.getByText("Writing your recipe…")).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => {}); // the day's state is read first (issue 102), then the recipe is asked for
    expect(screen.getByText("Writing your recipe…")).toBeTruthy();
    await act(async () => release(OK));
    expect(screen.queryByText("Writing your recipe…")).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Test stew" })).toBeTruthy();
  });
});

describe("the recipe (AC-08-15, AC-02-29)", () => {
  it("shows every part in order, with the dish name as the title and Eat this in the bottom bar", async () => {
    await open();
    expect(loads).toEqual([{ dishId: DISH.dishId, opened: true }]);
    expect(screen.getByRole("heading", { level: 1, name: "Test stew" })).toBeTruthy();
    expect(screen.getByText("45 min total · 20 min hands-on · Easy")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Servings" })).toBeTruthy();
    expect(screen.getByText("Toned to Medium · 1 chili instead of 3")).toBeTruthy();
    for (const header of ["Fitted to your rules", "The base", "The star", "To finish", "Steps"]) {
      expect(screen.getByRole("heading", { name: header })).toBeTruthy();
    }
    expect(screen.getByText("200 g · 7 oz")).toBeTruthy();
    expect(screen.getByText("to taste")).toBeTruthy();
    expect(screen.getByText("5 min · until glossy")).toBeTruthy();
    expect(screen.getByText("Mash a few chickpeas to thicken it.")).toBeTruthy();
    expect(screen.getByText("Steamed rice")).toBeTruthy();
    expect(screen.getByText(ALLERGEN_REMINDER)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Eat this" })).toBeTruthy();
  });

  it("marks ingredients that commonly hide an allergen with a warning and 'Check the label' (AC-08-16) [safety]", async () => {
    await open();
    const flagged = screen.getByRole("checkbox", { name: /red curry paste/ });
    expect(within(flagged).getByText("Check the label")).toBeTruthy();
    expect(flagged.querySelector("svg")).not.toBeNull();
    expect(within(screen.getByRole("checkbox", { name: /^onion/ })).queryByText("Check the label")).toBeNull();
  });

  it("shows the exact cross-contact reminder and never claims safety (AC-07-15) [safety]", async () => {
    await open();
    expect(ALLERGEN_REMINDER).toBe("Check labels and ask the cook — we can't rule out cross-contact.");
    expect(document.body.textContent).not.toMatch(/\bsafe\b|allergen-free|guaranteed/i);
  });

  it("hides 'Fitted to your rules' when nothing was changed", async () => {
    answers = [{ ...OK, recipe: { ...recipe(), tweaks: [] } }];
    await open();
    expect(screen.queryByRole("heading", { name: "Fitted to your rules" })).toBeNull();
  });
});

describe("servings (AC-08-18)", () => {
  it("rescales quantities locally without another recipe call, and saves the choice", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "More servings" }));
    fireEvent.click(screen.getByRole("button", { name: "More servings" }));
    expect(screen.getByText("400 g · 14 oz")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fewer servings" }));
    expect(screen.getByText("300 g · 10 ½ oz")).toBeTruthy();
    expect(loads).toHaveLength(1);
    await act(async () => {});
    expect(saves.at(-1)).toMatchObject({ dishId: DISH.dishId, day: DAY, servings: 3 });
  });

  it("starts at 2", async () => {
    await open();
    expect(within(screen.getByRole("group", { name: "Servings" })).getByText("2")).toBeTruthy();
  });
});

describe("ticks (AC-08-19)", () => {
  it("ticks ingredients and steps off and saves them for the day", async () => {
    await open();
    const onion = screen.getByRole("checkbox", { name: /^onion/ });
    fireEvent.click(onion);
    expect(onion.getAttribute("aria-checked")).toBe("true");
    const step = screen.getByRole("checkbox", { name: /Simmer the chickpeas/ });
    fireEvent.click(step);
    await act(async () => {});
    expect(saves.at(-1)).toEqual({ dishId: DISH.dishId, day: DAY, servings: 2, ticks: ["i:0", "s:1"], adjustments: [] });
    fireEvent.click(onion);
    await act(async () => {});
    expect(saves.at(-1)?.ticks).toEqual(["s:1"]);
  });

  it("restores the day's ticks and servings", async () => {
    saved = { servings: 4, ticks: ["i:2", "s:0"] };
    await open();
    expect(screen.getByRole("checkbox", { name: /^chickpeas/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("checkbox", { name: /Soften the onion/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("800 g · 28 oz")).toBeTruthy();
  });
});

describe("failed and unavailable (AC-08-20)", () => {
  it("shows 'Couldn't write this recipe' with Try again, which asks again", async () => {
    answers = [{ status: "failed", dish: DISH }, OK];
    await open();
    expect(screen.getByRole("heading", { name: "Couldn't write this recipe" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Eat this" })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(loads).toEqual([
      { dishId: DISH.dishId, opened: true },
      { dishId: DISH.dishId, opened: false },
    ]);
    expect(screen.getByText(ALLERGEN_REMINDER)).toBeTruthy();
  });

  it("shows the failed state when the request itself fails", async () => {
    answers = ["error"];
    await open();
    expect(screen.getByRole("heading", { name: "Couldn't write this recipe" })).toBeTruthy();
  });

  it("shows 'Recipes aren't available right now' with Search the web", async () => {
    answers = [{ status: "unavailable", reason: "rate_limited", dish: DISH }];
    await open();
    expect(screen.getByRole("heading", { name: "Recipes aren't available right now" })).toBeTruthy();
    const link = screen.getByRole("link", { name: "Search the web" });
    expect(link.getAttribute("href")).toBe("https://www.google.com/search?q=Test%20stew%20recipe");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("shows the rules empty state for a dish that no longer fits the rules (AC-07-16) [safety]", async () => {
    answers = [{ status: "not_eligible" }];
    await open();
    expect(screen.getByRole("heading", { name: "Nothing fits all your rules right now" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review my rules" }).getAttribute("href")).toBe("/my-taste/rules");
    expect(screen.queryByRole("button", { name: "Eat this" })).toBeNull();
  });
});
