// @vitest-environment jsdom
// Issue #102: "Change anything…", quick chips and applied changes on the Recipe screen (AC-08-17, AC-07-21; DESIGN 6.4
// item 4). The recipe calls are mocked; the server's rule check is covered by src/server/ai/recipe/adjust.test.ts.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RecipeAnswer, RecipeView } from "../../../server/ai/recipe/recipe";
import type { EatThisApi } from "../../eat-this/api";
import type { RecipeChanges, RecipeState } from "../api";
import { RecipeScreen, type RecipeApi } from "../recipe-screen";

import type { Adjustment } from "./adjustments";

const DISH = { dishId: "T-1/ref", name: "Test stew" };
const DAY = "2026-12-20";

function recipe(first: string, servings = 2): RecipeView {
  return {
    totalMin: 45,
    handsOnMin: 20,
    difficulty: "Easy",
    servings,
    tweaks: [],
    ingredients: [
      { part: "star", name: first, amount: 200, unit: "g", usAmount: 7, usUnit: "oz", checkLabel: false },
      { part: "star", name: "chickpeas", amount: 400, unit: "g", usAmount: 14, usUnit: "oz", checkLabel: false },
    ],
    steps: [{ text: `Cook the ${first}.`, minutes: 5, cue: "until glossy" }],
    tip: "",
    serveWith: "",
  };
}

const answer = (first: string, adjustments: readonly Adjustment[], servings = 2): RecipeAnswer => ({
  status: "ok",
  dish: DISH,
  recipe: recipe(first, servings),
  adjustments: [...adjustments],
});

const QUICKER: Adjustment = { kind: "chip", chip: "quicker" };
const TOFU: Adjustment = { kind: "text", text: "with tofu" };

let loads: { opened: boolean; changes?: RecipeChanges }[];
let saves: RecipeState[];
let respond: (changes: RecipeChanges | undefined) => Promise<RecipeAnswer>;
let saved: RecipeState | null;

const api: RecipeApi = {
  async load(_dishId, opened, changes) {
    loads.push(changes ? { opened, changes } : { opened });
    return respond(changes);
  },
  async readState() {
    return saved;
  },
  async saveState(_dishId, _day, state) {
    saves.push(state);
  },
};

const eatApi: EatThisApi = { eat: vi.fn(), undo: vi.fn(), todaysMeals: async () => [] };

async function open() {
  render(<RecipeScreen dishId={DISH.dishId} api={api} eatApi={eatApi} day={DAY} />);
  await act(async () => {});
}

beforeEach(() => {
  loads = [];
  saves = [];
  saved = null;
  respond = async (changes) => {
    const list = changes?.adjustments ?? [];
    return answer(list.length === 0 ? "onion" : list.map((a) => (a.kind === "chip" ? a.chip : a.text)).join("+"), list);
  };
});
afterEach(cleanup);

const field = () => screen.getByRole("textbox", { name: "Change anything…" });
const chips = () => screen.getByRole("group", { name: "Quick changes" });

describe("the change controls (DESIGN 6.4 item 4)", () => {
  it("shows the text field with a send button and the six quick chips", async () => {
    await open();
    expect(field()).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(within(chips()).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Original way",
      "Quicker",
      "Vegetarian",
      "Less oil",
      "Air fryer",
      "For 4 people",
    ]);
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });
});

describe("a chip regenerates the recipe; applied changes are removable chips (AC-08-17)", () => {
  it("applies a quick chip, shows it as a removable chip and removing it regenerates without it", async () => {
    await open();
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Quicker" })));
    expect(loads.at(-1)).toEqual({ opened: false, changes: { adjustments: [QUICKER], change: QUICKER } });
    expect(screen.getByRole("checkbox", { name: /^quicker/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Quicker" })).toBeTruthy();
    expect(within(chips()).getByRole("button", { name: "Quicker" }).getAttribute("aria-disabled")).toBe("true");
    expect(saves.at(-1)).toMatchObject({ adjustments: [QUICKER], ticks: [] });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove Quicker" })));
    expect(loads.at(-1)).toEqual({ opened: false, changes: { adjustments: [] } });
    expect(screen.getByRole("checkbox", { name: /^onion/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Quicker" })).toBeNull();
    expect(saves.at(-1)).toMatchObject({ adjustments: [] });
  });

  it("applies free text from Change anything… with Send or Enter, and clears the field", async () => {
    await open();
    fireEvent.change(field(), { target: { value: "  with   tofu " } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(loads.at(-1)).toEqual({ opened: false, changes: { adjustments: [TOFU], change: TOFU } });
    expect(screen.getByRole("button", { name: "Remove with tofu" })).toBeTruthy();
    expect((field() as HTMLInputElement).value).toBe("");

    fireEvent.change(field(), { target: { value: "less salt" } });
    await act(async () => fireEvent.keyDown(field(), { key: "Enter" }));
    const salt: Adjustment = { kind: "text", text: "less salt" };
    expect(loads.at(-1)).toEqual({ opened: false, changes: { adjustments: [TOFU, salt], change: salt } });
    expect(screen.getByRole("checkbox", { name: /^with tofu\+less salt/ })).toBeTruthy();
  });

  it("Original way removes every change", async () => {
    await open();
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Quicker" })));
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Less oil" })));
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Original way" })));
    expect(loads.at(-1)).toEqual({ opened: false, changes: { adjustments: [] } });
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });

  it("For 4 people sets the servings to the recipe's", async () => {
    respond = async (changes) => answer("onion", changes?.adjustments ?? [], changes?.adjustments?.length ? 4 : 2);
    await open();
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "For 4 people" })));
    expect(within(screen.getByRole("group", { name: "Servings" })).getByText("4")).toBeTruthy();
    expect(screen.getByText("200 g · 7 oz")).toBeTruthy();
  });

  it("shows placeholders over ingredients and steps while the change is written, and locks the controls", async () => {
    await open();
    let release!: (a: RecipeAnswer) => void;
    respond = () => new Promise((r) => (release = r));
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Quicker" })));
    expect(screen.queryByRole("checkbox", { name: /^onion/ })).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.getByText("45 min total · 20 min hands-on · Easy")).toBeTruthy();
    expect(within(chips()).getByRole("button", { name: "Less oil" }).getAttribute("aria-disabled")).toBe("true");
    await act(async () => release(answer("quicker", [QUICKER])));
    expect(screen.getByRole("checkbox", { name: /^quicker/ })).toBeTruthy();
  });

  it("restores the day's changes and asks for the recipe with them", async () => {
    saved = { servings: 2, ticks: ["i:0"], adjustments: [QUICKER] };
    await open();
    expect(loads).toEqual([{ opened: true, changes: { adjustments: [QUICKER] } }]);
    expect(screen.getByRole("button", { name: "Remove Quicker" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /^quicker/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("a change starts the ticks afresh (the steps are new)", async () => {
    saved = { servings: 2, ticks: ["i:0"], adjustments: [] };
    await open();
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Quicker" })));
    expect(screen.getByRole("checkbox", { name: /^quicker/ }).getAttribute("aria-checked")).toBe("false");
  });
});

describe("a change that would break a rule (AC-07-21) [safety]", () => {
  it("is refused with the rule's name; the recipe and the changes stay as they were", async () => {
    await open();
    respond = async () => ({ status: "refused", dish: DISH, rules: ["Shellfish"] });
    fireEvent.change(field(), { target: { value: "make it with prawns" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(screen.getByText("That would break your rules (Shellfish).")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /^onion/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(document.body.textContent).not.toContain("prawns");
    expect(saves).toEqual([]);
  });

  it("names every rule broken", async () => {
    await open();
    respond = async () => ({ status: "refused", dish: DISH, rules: ["Shellfish", "No pork"] });
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Quicker" })));
    expect(screen.getByText("That would break your rules (Shellfish, No pork).")).toBeTruthy();
  });

  it("a change that fails keeps the recipe and says so", async () => {
    await open();
    respond = async () => ({ status: "failed", dish: DISH });
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Quicker" })));
    expect(screen.getByText("Couldn't make that change. Try again.")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /^onion/ })).toBeTruthy();
  });

  it("a dish that no longer fits the rules is hidden, not kept (AC-07-16)", async () => {
    await open();
    respond = async () => ({ status: "not_eligible" });
    await act(async () => fireEvent.click(within(chips()).getByRole("button", { name: "Quicker" })));
    expect(screen.getByRole("heading", { name: "Nothing fits all your rules right now" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /^onion/ })).toBeNull();
  });
});
