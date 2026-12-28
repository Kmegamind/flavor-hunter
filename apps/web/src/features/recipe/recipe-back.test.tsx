// @vitest-environment jsdom
/**
 * Issue #254: the Today card's recipe back with "Tweak it" and "My version".
 * - AC-08-25 / AC-02-29: "Recipe" on a dish card flips it to its back, which shows the recipe for the dish's version
 *   (AC-08-15 to AC-08-20) and a "Tweak it" control using the AC-08-17 revise flow; Eat this stays available on the
 *   back; a control on the back turns the card to its front.
 * - AC-08-26 [safety]: a saved tweak is stored as "My version" for that user and version_id and shown again when the
 *   back reopens; the server re-checks it every time (src/server/recipe/my-version.test.ts). This screen decides
 *   nothing about rules: a dish the server no longer hands out shows no recipe at all.
 *
 * HTTP interfaces pinned here (the browser side of src/server/recipe/my-version.ts):
 *   GET  /api/recipe/my-version?dishId=<version id>  -> { status: "none" } | RecipeAnswer (+ myVersion: true) | 404
 *   PUT  /api/recipe/my-version  { dishId, adjustments, recipe }  -> { ok: true }
 *   POST /api/recipe  { dishId, opened, adjustments?, change? }   (unchanged, issue 102)
 * The back asks for My version first; with none it asks POST /api/recipe for the dish's version. A shown My version
 * is labelled "My version". Every call is answered by the test; nothing leaves it.
 *
 * Not tested (DESIGN 02 open question 7, left to an owner-reviewed draft): the flip motion, its Reduce Motion
 * fallback, the size of the back and where Eat this and "Tweak it" sit.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TodayPickView } from "../../server/today/picks";
import { ToastProvider } from "../../ui";
import type { EatThisApi } from "../eat-this/api";
import { EatThisProvider } from "../eat-this/eat-this-state";
import type { TodayPlace } from "../today/card-model";
import { TodayCard } from "../today/TodayCard";

const PLACES: readonly TodayPlace[] = [{ iso2: "XT", displayName: "Testland", flag: null }];
const VERSION_ID = "EA-T-254/ref";
const DISH = { dishId: VERSION_ID, name: "Flip Noodles" };

const PICK: TodayPickView = {
  slot: 1,
  segment: "cook",
  tag: null,
  isHomePick: false,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: VERSION_ID,
    name: DISH.name,
    variantLabel: null,
    countryCode: "XT",
    region: "East Asia",
    mealRole: "main",
    makeTimeMin: 25,
    homeMakeDifficulty: 1,
    eatOutUs: null,
    hiddenIngredientRisks: null,
  },
};

type Change = { kind: "chip"; chip: string } | { kind: "text"; text: string };

/** A recipe whose first ingredient names the changes it was written with ("onion" for none). */
function recipeFor(adjustments: readonly Change[]) {
  const first = adjustments.length === 0 ? "onion" : adjustments.map((a) => (a.kind === "chip" ? a.chip : a.text)).join(" and ");
  return {
    totalMin: 30,
    handsOnMin: 10,
    difficulty: "Easy",
    servings: 2,
    tweaks: [],
    ingredients: [
      { part: "base", name: first, amount: 200, unit: "g", usAmount: 7, usUnit: "oz", checkLabel: false },
      { part: "star", name: "wheat noodles", amount: 300, unit: "g", usAmount: 11, usUnit: "oz", checkLabel: false },
    ],
    steps: [{ text: "Toss the noodles in the sauce.", minutes: 5, cue: "glossy" }],
    tip: "",
    serveWith: "",
  };
}

const okAnswer = (adjustments: readonly Change[], extra: Record<string, unknown> = {}) => ({
  status: "ok",
  dish: DISH,
  recipe: recipeFor(adjustments),
  adjustments: [...adjustments],
  ...extra,
});

type Call = { method: string; path: string; search: URLSearchParams; body: unknown };
let calls: Call[];
let myVersion: { status: number; body: unknown };

function route(method: string, path: string, body: unknown): { status: number; body: unknown } {
  if (path === "/api/recipe/my-version" && method === "GET") return myVersion;
  if (path === "/api/recipe/my-version" && method === "PUT") return { status: 200, body: { ok: true } };
  if (path === "/api/recipe" && method === "POST") {
    return { status: 200, body: okAnswer(((body as { adjustments?: Change[] }).adjustments ?? []) as Change[]) };
  }
  if (path === "/api/recipe/state") return { status: 200, body: method === "GET" ? { state: null } : { ok: true } };
  // Why this (issue #83) and anything else the card asks for.
  return { status: 200, body: { reasons: [] } };
}

beforeEach(() => {
  calls = [];
  myVersion = { status: 200, body: { status: "none" } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ method, path: url.pathname, search: url.searchParams, body });
      const answer = route(method, url.pathname, body);
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const eatApi: EatThisApi = { eat: vi.fn(), undo: vi.fn(), todaysMeals: async () => [] };

async function renderCard() {
  render(
    <ToastProvider>
      <EatThisProvider api={eatApi}>
        <TodayCard pick={PICK} places={PLACES} />
      </EatThisProvider>
    </ToastProvider>,
  );
  await act(async () => {});
}

const recipePosts = () => calls.filter((c) => c.method === "POST" && c.path === "/api/recipe");
const myVersionPuts = () => calls.filter((c) => c.method === "PUT" && c.path === "/api/recipe/my-version");

/** Taps the card's Recipe control: a button that flips the card, not a link to the Recipe screen. */
async function flip() {
  const control = screen.getByRole("button", { name: "Recipe" });
  await act(async () => {
    fireEvent.click(control);
  });
  await act(async () => {});
}

async function tweak(chip: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Tweak it" }));
  });
  const quick = await screen.findByRole("group", { name: "Quick changes" });
  await act(async () => {
    fireEvent.click(within(quick).getByRole("button", { name: chip }));
  });
  await act(async () => {});
}

describe("the card's Recipe control flips it to the recipe back (AC-08-25, AC-02-29)", () => {
  it("Recipe is a button on the card, not a link that leaves Today", async () => {
    await renderCard();
    const card = screen.getByRole("article");
    expect(within(card).getByRole("button", { name: "Recipe" })).toBeTruthy();
    expect(within(card).queryByRole("link", { name: "Recipe" })).toBeNull();
  });

  it("shows the recipe for the dish's version on the back, with Tweak it", async () => {
    await renderCard();
    await flip();
    expect(await screen.findByText("onion")).toBeTruthy();
    expect(screen.getByText("Toss the noodles in the sauce.")).toBeTruthy();
    // The recipe asked for is the card's own version.
    const asked = calls.filter((c) => c.path === "/api/recipe/my-version" || c.path === "/api/recipe");
    expect(asked.length).toBeGreaterThan(0);
    for (const c of asked) {
      const id = c.method === "GET" ? c.search.get("dishId") : (c.body as { dishId: string }).dishId;
      expect(id).toBe(VERSION_ID);
    }
    expect(screen.getByRole("button", { name: "Tweak it" })).toBeTruthy();
  });

  it("keeps exactly one Eat this available on the back, and a control turns the card to its front", async () => {
    await renderCard();
    await flip();
    await screen.findByText("onion");
    expect(screen.getAllByRole("button", { name: /^(Eat this|Eating this)$/ })).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^(Done|Back to card)$/ }));
    });
    expect(screen.getByRole("button", { name: "Recipe" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tweak it" })).toBeNull();
  });
});

describe("Tweak it uses the AC-08-17 revise flow (AC-08-25)", () => {
  it("offers the Change anything field and the quick chips, and a chip asks for the recipe again with the change", async () => {
    await renderCard();
    await flip();
    await screen.findByText("onion");
    await tweak("Air fryer");
    expect(screen.getByRole("textbox", { name: "Change anything…" })).toBeTruthy();
    const last = recipePosts().at(-1)!;
    expect(last.body).toMatchObject({
      dishId: VERSION_ID,
      adjustments: [{ kind: "chip", chip: "air_fryer" }],
      change: { kind: "chip", chip: "air_fryer" },
    });
    expect(await screen.findByText("air_fryer")).toBeTruthy();
  });
});

describe("Save as My version (AC-08-26)", () => {
  it("saves the tweaked recipe with its changes for the card's version", async () => {
    await renderCard();
    await flip();
    await screen.findByText("onion");
    await tweak("Air fryer");
    await screen.findByText("air_fryer");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save as My version" }));
    });
    await waitFor(() => expect(myVersionPuts()).toHaveLength(1));
    const body = myVersionPuts()[0].body as { dishId: string; adjustments: Change[]; recipe: ReturnType<typeof recipeFor> };
    expect(body.dishId).toBe(VERSION_ID);
    expect(body.adjustments).toEqual([{ kind: "chip", chip: "air_fryer" }]);
    expect(body.recipe.ingredients.map((i) => i.name)).toEqual(["air_fryer", "wheat noodles"]);
  });

  it("reopens on the saved My version, labelled as such, without writing a new recipe", async () => {
    myVersion = { status: 200, body: okAnswer([{ kind: "chip", chip: "air_fryer" }], { myVersion: true }) };
    await renderCard();
    await flip();
    expect(await screen.findByText("air_fryer")).toBeTruthy();
    expect(screen.getByText("My version")).toBeTruthy();
    expect(recipePosts()).toEqual([]);
    const read = calls.find((c) => c.method === "GET" && c.path === "/api/recipe/my-version");
    expect(read?.search.get("dishId")).toBe(VERSION_ID);
  });

  it("[safety] shows no recipe when the server no longer hands the dish out (a rule added since)", async () => {
    myVersion = { status: 404, body: { status: "not_eligible" } };
    await renderCard();
    await flip();
    expect(await screen.findByText("Nothing fits all your rules right now")).toBeTruthy();
    expect(screen.queryByText("onion")).toBeNull();
    expect(screen.queryByText("air_fryer")).toBeNull();
    expect(screen.queryByText("My version")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as My version" })).toBeNull();
  });
});
