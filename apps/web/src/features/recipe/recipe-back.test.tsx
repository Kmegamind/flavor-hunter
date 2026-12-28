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
 * Owner decision 2026-12-27: the not-shown back has no Eat this (tested at the end of this file); the back's minimum
 * height, "Back to card" in the front's Recipe spot and the Tweak it chips at 375x667 are in e2e/recipe-back.spec.ts.
 * Not tested here: the flip motion and its Reduce Motion fallback.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Activity } from "react";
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
/** Answers that wait for the test, keyed "METHOD /path" (round 1 review tests). */
let gates: Map<string, Promise<void>>;
/** The state the day's GET /api/recipe/state answers. */
let dayState: unknown;
/** What PUT /api/recipe/my-version answers. */
let saveAnswer: { status: number; body: unknown };

/** Holds every answer to "METHOD /path" until the returned function is called. */
function hold(key: string): () => void {
  let release!: () => void;
  gates.set(key, new Promise<void>((resolve) => (release = resolve)));
  return () => {
    gates.delete(key);
    release();
  };
}

function route(method: string, path: string, body: unknown): { status: number; body: unknown } {
  if (path === "/api/recipe/my-version" && method === "GET") return myVersion;
  if (path === "/api/recipe/my-version" && method === "PUT") return saveAnswer;
  if (path === "/api/recipe/state" && method === "GET") return { status: 200, body: { state: dayState } };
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
  gates = new Map();
  dayState = null;
  saveAnswer = { status: 200, body: { ok: true } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ method, path: url.pathname, search: url.searchParams, body });
      await gates.get(`${method} ${url.pathname}`);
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

// ---------------------------------------------------------------------------------------------------------------------
// Round 1 review (PR #359): .agent-handoff/254/review-safety.md, review-design.md, review-correctness.md.

/** The onion row of the base recipe, only while a screen reader can reach it (hidden faces do not count). */
const onionRow = () => screen.queryByRole("checkbox", { name: /^onion/ });
const backToCard = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^(Done|Back to card)$/ }));
  });
const myVersionGets = () => calls.filter((c) => c.method === "GET" && c.path === "/api/recipe/my-version");
const settle = async () => {
  await act(async () => {});
  await act(async () => {});
};

describe("[safety] every turn to the back asks the server again (AC-08-26, AC-08-16; DESIGN 5.7a Not shown)", () => {
  it("flip, back to card, a rule added since, flip again: loading first, then the not-shown state, never the old recipe", async () => {
    await renderCard();
    await flip();
    expect(await screen.findByRole("checkbox", { name: /^onion/ })).toBeTruthy();
    await backToCard();

    // The user adds a rule elsewhere; the server no longer hands the dish out. Its answer waits for the test.
    myVersion = { status: 404, body: { status: "not_eligible" } };
    const release = hold("GET /api/recipe/my-version");
    await flip();
    expect(onionRow()).toBeNull();
    expect(screen.getByText("Writing your recipe…")).toBeTruthy();
    expect(myVersionGets()).toHaveLength(2);

    release();
    await settle();
    expect(await screen.findByText("Nothing fits all your rules right now")).toBeTruthy();
    expect(onionRow()).toBeNull();
    expect(screen.queryByRole("button", { name: "Tweak it" })).toBeNull();
  });

  it("a saved My version is asked for again on the next turn, and is not drawn once the server stops handing it out", async () => {
    myVersion = { status: 200, body: okAnswer([{ kind: "chip", chip: "air_fryer" }], { myVersion: true }) };
    await renderCard();
    await flip();
    expect(await screen.findByRole("checkbox", { name: /^air_fryer/ })).toBeTruthy();
    await backToCard();

    myVersion = { status: 404, body: { status: "not_eligible" } };
    const release = hold("GET /api/recipe/my-version");
    await flip();
    expect(screen.queryByRole("checkbox", { name: /^air_fryer/ })).toBeNull();
    expect(screen.queryByText("My version")).toBeNull();
    release();
    await settle();
    expect(await screen.findByText("Nothing fits all your rules right now")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /^air_fryer/ })).toBeNull();
  });

  it("a same-tab return to Today (cacheComponents keeps state in an Activity) shows no old recipe before the new answer", async () => {
    const ui = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <EatThisProvider api={eatApi}>
          <Activity mode={mode}>
            <TodayCard pick={PICK} places={PLACES} />
          </Activity>
        </EatThisProvider>
      </ToastProvider>
    );
    const view = render(ui("visible"));
    await act(async () => {});
    await flip();
    expect(await screen.findByRole("checkbox", { name: /^onion/ })).toBeTruthy();

    await act(async () => view.rerender(ui("hidden")));
    myVersion = { status: 404, body: { status: "not_eligible" } };
    const release = hold("GET /api/recipe/my-version");
    await act(async () => view.rerender(ui("visible")));
    // Before any new answer: the old recipe is not on screen.
    expect(onionRow()).toBeNull();

    release();
    await settle();
    expect(onionRow()).toBeNull();
    // Either the back asked again and shows the not-shown state, or the card came back on its front.
    const notShown = screen.queryByText("Nothing fits all your rules right now");
    const front = screen.queryByRole("button", { name: "Recipe" });
    expect(notShown ?? front).not.toBeNull();
  });
});

/**
 * The classes that give `el` the inset group strip: its own, or an ancestor's Tailwind arbitrary variant such as
 * `[&_section>ul]:bg-surface-inset` whose selector matches `el`.
 */
function insetStyling(el: Element): string[] {
  const hits: string[] = [];
  const STRIP = /^(bg-surface-inset|rounded-control)$/;
  for (const c of el.classList) if (STRIP.test(c)) hits.push(c);
  for (let a = el.parentElement; a; a = a.parentElement) {
    for (const c of a.classList) {
      const m = /^\[&(.+)\]:(bg-surface-inset|rounded-control)$/.exec(c);
      if (!m) continue;
      try {
        if ([...a.querySelectorAll(`:scope${m[1].replace(/_/g, " ")}`)].includes(el)) hits.push(c);
      } catch {
        // a selector jsdom cannot parse is not ours to judge
      }
    }
  }
  return hits;
}

describe("applied change chips sit on the card, not on an inset strip (DESIGN 5.5, 5.7a; review-design blocker 1)", () => {
  it("'Your changes' gets no inset background or control radius; the recipe groups do", async () => {
    await renderCard();
    await flip();
    await screen.findByRole("checkbox", { name: /^onion/ });
    await tweak("Air fryer");
    await screen.findByRole("checkbox", { name: /^air_fryer/ });

    const chips = screen.getByRole("list", { name: "Your changes" });
    expect(insetStyling(chips)).toEqual([]);
    // The check itself works: an ingredient group is on the inset surface.
    const group = screen.getByRole("checkbox", { name: /^air_fryer/ }).closest("ul")!;
    expect(insetStyling(group)).not.toEqual([]);
  });
});

/** Every live region on the page: role status / alert or aria-live polite / assertive. */
const liveRegions = () =>
  [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]')];

/** True when `el` sits in a face a screen reader cannot reach. */
const inHiddenFace = (el: Element) => !!el.closest('[hidden], [inert], [aria-hidden="true"]');

describe("Save is announced and keeps focus on the back (WCAG 4.1.3; DESIGN 5.7a; review-design blocker 2)", () => {
  it("'Saved as My version' arrives in a live region that was already there; focus stays on the back; Escape still turns it", async () => {
    await renderCard();
    await flip();
    await screen.findByRole("checkbox", { name: /^onion/ });
    await tweak("Air fryer");
    await screen.findByRole("checkbox", { name: /^air_fryer/ });

    const regionsBefore = new Set(liveRegions());
    const save = screen.getByRole("button", { name: "Save as My version" });
    save.focus();
    await act(async () => {
      fireEvent.click(save);
    });
    await settle();
    await waitFor(() => expect(myVersionPuts()).toHaveLength(1));

    const announced = liveRegions().filter((r) => (r.textContent ?? "").includes("Saved as My version"));
    expect(announced.length).toBeGreaterThan(0);
    // A region added together with its text is not announced by most screen readers.
    expect(announced.some((r) => regionsBefore.has(r))).toBe(true);

    const focused = document.activeElement;
    expect(focused).not.toBeNull();
    expect(focused).not.toBe(document.body);
    expect(document.body.contains(focused)).toBe(true);
    expect(inHiddenFace(focused!)).toBe(false);

    await act(async () => {
      fireEvent.keyDown(focused!, { key: "Escape" });
    });
    expect(screen.getByRole("button", { name: "Recipe" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tweak it" })).toBeNull();
  });
});

describe("a save answer never lands on a later recipe (AC-08-26; DESIGN 5.7a; review-correctness blocker)", () => {
  it("Save, then Quicker resolving before the save: no 'Saved as My version' over the Quicker recipe, and Save stays", async () => {
    await renderCard();
    await flip();
    await screen.findByRole("checkbox", { name: /^onion/ });
    await tweak("Air fryer");
    await screen.findByRole("checkbox", { name: /^air_fryer/ });

    const releaseSave = hold("PUT /api/recipe/my-version");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save as My version" }));
    });
    const quicker = within(screen.getByRole("group", { name: "Quick changes" })).getByRole("button", { name: "Quicker" });
    await act(async () => {
      fireEvent.click(quicker);
    });
    await settle();
    const quickerSent = recipePosts().some((c) =>
      ((c.body as { adjustments?: Change[] }).adjustments ?? []).some((a) => a.kind === "chip" && a.chip === "quicker"),
    );

    releaseSave();
    await settle();

    if (quickerSent) {
      // The change came back first: the late save answer is about the older recipe and must be ignored.
      expect(screen.getByRole("checkbox", { name: /^air_fryer and quicker/ })).toBeTruthy();
      expect(screen.queryByText("Saved as My version")).toBeNull();
      expect(screen.queryByText("My version")).toBeNull();
      expect(screen.getByRole("button", { name: "Save as My version" })).toBeTruthy();
    } else {
      // Or the panel was busy while saving: Quicker could not be applied.
      const off = quicker.getAttribute("aria-disabled") === "true" || (quicker as HTMLButtonElement).disabled;
      expect(off).toBe(true);
      expect(screen.queryByRole("checkbox", { name: /^air_fryer and quicker/ })).toBeNull();
    }
  });
});

describe("round 1 minors (review-correctness)", () => {
  it("Try again after a failed My version re-tone asks My version again", async () => {
    myVersion = { status: 200, body: { status: "failed", dish: DISH } };
    await renderCard();
    await flip();
    expect(await screen.findByText("Couldn't write this recipe")).toBeTruthy();
    myVersion = { status: 200, body: okAnswer([{ kind: "chip", chip: "air_fryer" }], { myVersion: true }) };
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await settle();
    expect(myVersionGets()).toHaveLength(2);
    expect(await screen.findByRole("checkbox", { name: /^air_fryer/ })).toBeTruthy();
  });

  it("a tweak on the back does not wipe the day's ticks the Recipe screen saved (AC-08-19)", async () => {
    dayState = { servings: 2, ticks: ["i:0", "s:0"], adjustments: [] };
    await renderCard();
    await flip();
    await screen.findByRole("checkbox", { name: /^onion/ });
    await tweak("Air fryer");
    await screen.findByRole("checkbox", { name: /^air_fryer/ });
    const statePuts = calls.filter((c) => c.method === "PUT" && c.path === "/api/recipe/state");
    for (const put of statePuts) expect((put.body as { ticks: string[] }).ticks).toEqual(["i:0", "s:0"]);
  });

  it("Try again after 'couldn't check' writes the recipe again instead of re-sending the same one", async () => {
    saveAnswer = { status: 409, body: { error: "breaks_rules", rules: [] } };
    await renderCard();
    await flip();
    await screen.findByRole("checkbox", { name: /^onion/ });
    await tweak("Air fryer");
    await screen.findByRole("checkbox", { name: /^air_fryer/ });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save as My version" }));
    });
    await settle();
    expect(await screen.findByText(/couldn't check this recipe/i)).toBeTruthy();

    const postsBefore = recipePosts().length;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await settle();
    expect(myVersionPuts()).toHaveLength(1);
    expect(recipePosts().length).toBeGreaterThan(postsBefore);
    expect(recipePosts().at(-1)!.body).toMatchObject({ dishId: VERSION_ID, adjustments: [{ kind: "chip", chip: "air_fryer" }] });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Owner decision 2026-12-27 (#254, item 1): the not-shown back offers no Eat this.

/** The names of every button and link the back offers (the hidden front does not count). */
function backControls(): string[] {
  const back = screen.getByRole("region");
  return [...within(back).queryAllByRole("button"), ...within(back).queryAllByRole("link")].map(
    (el) => el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "",
  );
}

describe("[safety] the not-shown back has no Eat this (owner decision 2026-12-27; AC-08-26, AC-07-16; DESIGN 5.7a)", () => {
  it("a dish the server no longer hands out: no Eat this anywhere a user can reach, only Review my rules and Back to card", async () => {
    myVersion = { status: 404, body: { status: "not_eligible" } };
    await renderCard();
    await flip();
    expect(await screen.findByText("Nothing fits all your rules right now")).toBeTruthy();

    expect(screen.queryAllByRole("button", { name: /^(Eat this|Eating this|Eaten)/ })).toHaveLength(0);
    expect(screen.getByRole("link", { name: "Review my rules" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to card" })).toBeTruthy();
    expect(backControls().sort()).toEqual(["Back to card", "Review my rules"]);
  });

  it("a change on the back that the server answers not eligible also drops Eat this", async () => {
    await renderCard();
    await flip();
    await screen.findByRole("checkbox", { name: /^onion/ });
    expect(screen.getAllByRole("button", { name: /^(Eat this|Eating this)$/ })).toHaveLength(1);

    // The re-written recipe comes back not eligible (a rule added since): the back turns to the not-shown state.
    const fetchStub = globalThis.fetch as ReturnType<typeof vi.fn>;
    const inner = fetchStub.getMockImplementation() as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    fetchStub.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      if (url.pathname === "/api/recipe" && (init?.method ?? "GET").toUpperCase() === "POST") {
        return new Response(JSON.stringify({ status: "not_eligible" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return inner(input, init);
    });
    await tweak("Air fryer");
    await settle();

    expect(await screen.findByText("Nothing fits all your rules right now")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: /^(Eat this|Eating this|Eaten)/ })).toHaveLength(0);
    expect(backControls().sort()).toEqual(["Back to card", "Review my rules"]);
  });

  it("Back to card from the not-shown state brings the front's Eat this back", async () => {
    myVersion = { status: 404, body: { status: "not_eligible" } };
    await renderCard();
    await flip();
    await screen.findByText("Nothing fits all your rules right now");
    await backToCard();
    expect(screen.getAllByRole("button", { name: /^(Eat this|Eating this)$/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Recipe" })).toBeTruthy();
  });
});
