/**
 * Issue #254: "My version", a saved recipe tweak (docs/features/08-ai.md AC-08-26 [safety], AC-08-25; re-checked like
 * any recipe, AC-08-16 [safety]; the revise flow of AC-08-17; 07-dietary-safety.md AC-07-16, AC-07-17, AC-07-19).
 *
 * Interfaces pinned here for the implementer (src/server/recipe/my-version.ts):
 *
 *   interface MyVersionDeps extends RecipeDeps {               // RecipeDeps: src/server/ai/recipe/recipe.ts
 *     readMyVersion(userId, versionId): Promise<StoredMyVersion | null>;
 *     writeMyVersion(userId, versionId, version: { adjustments: Adjustment[]; recipe: RecipeOutput }): Promise<void>;
 *   }
 *   type StoredMyVersion = { adjustments: unknown; recipe: unknown; savedAt: string };   // the row, untrusted jsonb
 *   type MyVersionAnswer = { status: "none" } | RecipeAnswer, where an "ok" answer that shows the saved recipe has
 *                          `myVersion: true`
 *   showMyVersion(userId, dishId, deps): Promise<MyVersionAnswer>
 *   myVersionGet(request, deps)  GET /api/recipe/my-version?dishId=   -> 200 MyVersionAnswer | 404 { status: "not_eligible" }
 *                                                                        | 400 | 401
 *   myVersionPut(request, deps)  PUT /api/recipe/my-version { dishId, adjustments, recipe }
 *                                -> 200 { ok: true } | 400 | 401 | 404 | 409 { error: "breaks_rules", rules: string[] }
 *
 * The version id is the dish id the shared eligibility entry point hands out (dish ids are version ids, AC-11-44); it
 * comes from the eligible dish, never from the request body or another user. The AI call is mocked: nothing here
 * reaches DeepSeek.
 *
 * Safety: the saved recipe is re-checked against the user's CURRENT rules every time it is shown. A dish the shared
 * eligibility path no longer hands out (a rule it breaks, or unknown composition for a new rule) shows nothing of the
 * saved recipe; a saved recipe that breaks a rule added since, or whose composition cannot be read for one, is never
 * shown: it is re-toned through the same recipe flow as the base recipe (the saved changes are asked for again and the
 * new recipe is checked), or not shown at all.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../engine/eligibility/test-fixtures";
import type { Dish, UserRules } from "../../engine/types";
import type { Adjustment } from "../../features/recipe/adjust/adjustments";
import type { RecipeDeps, RecipeOutput } from "../ai/recipe/recipe";
import type { AiResult } from "../ai/run";
import { placeIndex } from "../places/places";

import { myVersionGet, myVersionPut, showMyVersion, type MyVersionDeps, type StoredMyVersion } from "./my-version";

const USER = "00000000-0000-4000-a000-00000000000a";
const OTHER = "00000000-0000-4000-a000-00000000000b";
const PLACES = placeIndex([{ iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] }]);

const DISH: Dish = makeDish({ dishId: "T-254/ref", conceptId: "T-254", canonicalName: "Test stew", countryCode: "XT" });

const NO_RULES: UserRules = { dietary: [], heat: "medium", numbing: "bring_the_tingle", skipTerms: [], notForMe: [] };
const withRules = (over: Partial<UserRules>): UserRules => ({ ...NO_RULES, ...over });

// An ingredient the English lexicon cannot read ("doubanjiang" in Chinese script): unknown composition once the user
// has any rule (AC-07-19 fails closed).
const UNREADABLE = "\u8c46\u74e3\u9171";

function recipe(overrides: { ingredients?: string[]; steps?: string[]; tip?: string } = {}): RecipeOutput {
  const names = overrides.ingredients ?? ["olive oil", "onion", "chickpeas", "parsley"];
  const parts = ["base", "base", "star", "finish"] as const;
  return {
    totalMin: 30,
    handsOnMin: 10,
    difficulty: "Easy",
    servings: 2,
    tweaks: [],
    ingredients: names.map((name, i) => ({
      part: parts[Math.min(i, parts.length - 1)],
      name,
      amount: 200,
      unit: "g",
      usAmount: 7,
      usUnit: "oz",
    })),
    steps: (overrides.steps ?? ["Soften the onion in the oil.", "Air-fry the chickpeas until crisp."]).map((text, i) => ({
      text,
      minutes: 5 + i,
      cue: "until golden",
    })),
    tip: overrides.tip ?? "Shake the basket halfway.",
    serveWith: "Flatbread",
  };
}

const AIR_FRYER: Adjustment = { kind: "chip", chip: "air_fryer" };
const ok = (data: RecipeOutput): AiResult<RecipeOutput> => ({ ok: true, outcome: "ok", data });

let ai: ReturnType<typeof vi.fn<RecipeDeps["ai"]>>;
let rules: UserRules;
let eligible: Dish[];
let configured: boolean;
let sessionUser: string | null;
let store: Map<string, StoredMyVersion>;
let writes: { userId: string; versionId: string; version: { adjustments: Adjustment[]; recipe: RecipeOutput } }[];
let reads: [string, string][];

const key = (userId: string, versionId: string) => `${userId}|${versionId}`;

function saveRow(userId: string, versionId: string, saved: { adjustments: unknown; recipe: unknown }) {
  store.set(key(userId, versionId), { ...saved, savedAt: "2026-12-20T12:00:00Z" });
}

function deps(overrides: Partial<MyVersionDeps> = {}): MyVersionDeps {
  return {
    userId: async () => sessionUser,
    eligibleDish: async (_userId, dishId) => {
      const dish = eligible.find((d) => d.dishId === dishId);
      return dish ? { dish, rules } : null;
    },
    places: async () => PLACES,
    configured: () => configured,
    ai,
    logEvent: async () => {},
    async readMyVersion(userId, versionId) {
      reads.push([userId, versionId]);
      return store.get(key(userId, versionId)) ?? null;
    },
    async writeMyVersion(userId, versionId, version) {
      writes.push({ userId, versionId, version });
      store.set(key(userId, versionId), { ...version, savedAt: "2026-12-27T12:00:00Z" });
    },
    ...overrides,
  };
}

beforeEach(() => {
  rules = NO_RULES;
  eligible = [DISH];
  configured = true;
  sessionUser = USER;
  store = new Map();
  writes = [];
  reads = [];
  ai = vi.fn<RecipeDeps["ai"]>(async () => ok(recipe()));
});

/** Everything the answer would send to the browser, as text. */
const sent = (answer: unknown) => JSON.stringify(answer);

describe("showMyVersion: the saved recipe for this user and version (AC-08-26)", () => {
  it("answers none when the user saved nothing for this version, reading by user id and the dish's version id", async () => {
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(answer).toEqual({ status: "none" });
    expect(reads).toEqual([[USER, DISH.dishId]]);
    expect(ai).not.toHaveBeenCalled();
  });

  it("shows the saved recipe and its changes, marked as My version, without an AI call", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe() });
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer).toMatchObject({ myVersion: true, dish: { dishId: DISH.dishId, name: "Test stew" } });
    expect(answer.adjustments).toEqual([AIR_FRYER]);
    expect(answer.recipe.ingredients.map((i) => i.name)).toEqual(["olive oil", "onion", "chickpeas", "parsley"]);
    expect(answer.recipe.steps.map((s) => s.text)).toEqual(recipe().steps.map((s) => s.text));
    expect(ai).not.toHaveBeenCalled();
  });

  it("never returns another user's saved recipe for the same version", async () => {
    saveRow(OTHER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe({ ingredients: ["other user's onion"] }) });
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(answer).toEqual({ status: "none" });
    expect(sent(answer)).not.toContain("other user's onion");
  });

  it("re-marks 'Check the label' against the current rules each time it is shown (AC-08-16)", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe({ ingredients: ["onion", "curry paste"] }) });
    const before = await showMyVersion(USER, DISH.dishId, deps());
    expect(before.status).toBe("ok");
    if (before.status !== "ok") return;
    expect(before.recipe.ingredients.find((i) => i.name === "curry paste")?.checkLabel).toBe(false);

    // Shellfish added since: curry paste commonly hides shrimp, so it now carries "Check the label".
    rules = withRules({ dietary: ["shellfish_free"] });
    const after = await showMyVersion(USER, DISH.dishId, deps());
    expect(after.status).toBe("ok");
    if (after.status !== "ok") return;
    expect(after.recipe.ingredients.find((i) => i.name === "curry paste")?.checkLabel).toBe(true);
  });
});

describe("[safety] showMyVersion re-checks the saved recipe against the current rules (AC-08-26, AC-08-16)", () => {
  it("shows nothing of the saved recipe when the dish is no longer eligible (a new rule it breaks, or unknown composition for it)", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe({ ingredients: ["onion", "secret marker"] }) });
    // The shared eligibility entry point no longer hands the dish out (AC-07-16, AC-07-17).
    eligible = [];
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(answer).toEqual({ status: "not_eligible" });
    expect(sent(answer)).not.toContain("secret marker");
    expect(ai).not.toHaveBeenCalled();
  });

  it("never shows a saved recipe that breaks a rule added after saving; it is re-toned with the saved changes", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe({ ingredients: ["onion", "shrimp", "chickpeas"] }) });
    rules = withRules({ dietary: ["shellfish_free"] });
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(sent(answer)).not.toMatch(/shrimp/i);
    expect(answer).not.toMatchObject({ myVersion: true });
    // Re-toned exactly as the base recipe is: the saved changes are asked for again and the new recipe is checked.
    expect(ai).toHaveBeenCalled();
    const context = ai.mock.calls[0][0].context as { dishes: { changes?: string[] }[] };
    expect(context.dishes[0].changes?.length ?? 0).toBeGreaterThan(0);
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer.adjustments).toEqual([AIR_FRYER]);
    expect(answer.recipe.ingredients.map((i) => i.name)).toEqual(recipe().ingredients.map((i) => i.name));
  });

  it("hides the broken saved recipe when the re-toned one breaks the rule too, or recipes are off", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe({ ingredients: ["onion", "prawn"] }) });
    rules = withRules({ dietary: ["shellfish_free"] });
    ai = vi.fn<RecipeDeps["ai"]>(async () => ok(recipe({ ingredients: ["onion", "prawn"] })));
    const failed = await showMyVersion(USER, DISH.dishId, deps());
    expect(failed.status).not.toBe("ok");
    expect(sent(failed)).not.toMatch(/prawn/i);

    configured = false;
    const off = await showMyVersion(USER, DISH.dishId, deps());
    expect(off.status).not.toBe("ok");
    expect(sent(off)).not.toMatch(/prawn/i);
  });

  it("checks the steps and tip as well as the ingredients", async () => {
    saveRow(USER, DISH.dishId, {
      adjustments: [AIR_FRYER],
      recipe: recipe({ steps: ["Fry the onion.", "Scatter peanuts over the top."], tip: "Peanuts add crunch." }),
    });
    rules = withRules({ dietary: ["peanut_free"] });
    configured = false;
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(answer).not.toMatchObject({ myVersion: true });
    expect(sent(answer)).not.toMatch(/peanut/i);
  });

  it("never shows a saved recipe with an ingredient the user now skips", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe({ ingredients: ["onion", "cilantro"] }) });
    rules = withRules({ skipTerms: ["cilantro"] });
    configured = false;
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(answer).not.toMatchObject({ myVersion: true });
    expect(sent(answer)).not.toMatch(/cilantro/i);
  });

  it("hides a saved recipe whose composition cannot be read for a rule added after saving (unknown composition)", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe({ ingredients: ["onion", UNREADABLE] }) });
    // Before the rule: no limits, so nothing to check the unreadable ingredient against; it shows.
    const before = await showMyVersion(USER, DISH.dishId, deps());
    expect(before).toMatchObject({ status: "ok", myVersion: true });

    rules = withRules({ dietary: ["soy_free"] });
    configured = false;
    const after = await showMyVersion(USER, DISH.dishId, deps());
    expect(after).not.toMatchObject({ myVersion: true });
    expect(sent(after)).not.toContain(UNREADABLE);
  });

  it("never sends a saved change in the user's words that now breaks a rule", async () => {
    // The recipe itself is clean, but the applied change chip would read "with prawns" on a Shellfish user's screen.
    saveRow(USER, DISH.dishId, { adjustments: [{ kind: "text", text: "with prawns" }], recipe: recipe() });
    rules = withRules({ dietary: ["shellfish_free"] });
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(sent(answer)).not.toMatch(/prawn/i);
  });

  it("never shows a stored row it cannot read as a recipe", async () => {
    saveRow(USER, DISH.dishId, { adjustments: { less_chili: true }, recipe: { steps: ["Boil the unreadable row."] } });
    configured = false;
    const answer = await showMyVersion(USER, DISH.dishId, deps());
    expect(answer).not.toMatchObject({ myVersion: true });
    expect(sent(answer)).not.toContain("Boil the unreadable row.");
  });
});

const get = (query: string) => new Request(`http://localhost/api/recipe/my-version${query}`);
const put = (body: unknown) =>
  new Request("http://localhost/api/recipe/my-version", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
/** The recipe as the card back holds it: the shown view, with each ingredient's "Check the label" mark. */
const viewOf = (r: RecipeOutput) => ({ ...r, ingredients: r.ingredients.map((i) => ({ ...i, checkLabel: false })) });

describe("GET /api/recipe/my-version (AC-08-26)", () => {
  it("401 when signed out, 400 without a dish id, 404 when the dish is not eligible", async () => {
    sessionUser = null;
    expect((await myVersionGet(get(`?dishId=${encodeURIComponent(DISH.dishId)}`), deps())).status).toBe(401);
    sessionUser = USER;
    expect((await myVersionGet(get(""), deps())).status).toBe(400);
    eligible = [];
    const gone = await myVersionGet(get(`?dishId=${encodeURIComponent(DISH.dishId)}`), deps());
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ status: "not_eligible" });
  });

  it("200 with the checked saved recipe", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe() });
    const response = await myVersionGet(get(`?dishId=${encodeURIComponent(DISH.dishId)}`), deps());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", myVersion: true, adjustments: [AIR_FRYER] });
  });
});

describe("PUT /api/recipe/my-version: Save as My version (AC-08-26)", () => {
  it("stores the tweaked recipe for this user and the dish's version id", async () => {
    const response = await myVersionPut(put({ dishId: DISH.dishId, adjustments: [AIR_FRYER], recipe: viewOf(recipe()) }), deps());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(writes).toHaveLength(1);
    expect(writes[0].userId).toBe(USER);
    expect(writes[0].versionId).toBe(DISH.dishId);
    expect(writes[0].version.adjustments).toEqual([AIR_FRYER]);
    expect(writes[0].version.recipe.ingredients.map((i) => i.name)).toEqual(recipe().ingredients.map((i) => i.name));
    // The stored recipe is the recipe, not the view: "Check the label" is worked out again each time it is shown.
    for (const i of writes[0].version.recipe.ingredients) expect(i).not.toHaveProperty("checkLabel");
  });

  it("writes only the signed-in user's row, whatever the body says", async () => {
    await myVersionPut(
      put({ dishId: DISH.dishId, userId: OTHER, adjustments: [AIR_FRYER], recipe: viewOf(recipe()) }),
      deps(),
    );
    expect(writes.every((w) => w.userId === USER)).toBe(true);
  });

  it("401 when signed out and 404 when the dish is not eligible; nothing is written", async () => {
    sessionUser = null;
    expect((await myVersionPut(put({ dishId: DISH.dishId, adjustments: [AIR_FRYER], recipe: viewOf(recipe()) }), deps())).status).toBe(401);
    sessionUser = USER;
    eligible = [];
    expect((await myVersionPut(put({ dishId: DISH.dishId, adjustments: [AIR_FRYER], recipe: viewOf(recipe()) }), deps())).status).toBe(404);
    expect(writes).toEqual([]);
  });

  it("400 for a body it cannot read; nothing is written", async () => {
    const bad: unknown[] = [
      {},
      { dishId: DISH.dishId, adjustments: [AIR_FRYER] },
      { dishId: DISH.dishId, adjustments: [AIR_FRYER], recipe: { ...recipe(), steps: [] } },
      { dishId: DISH.dishId, adjustments: [{ kind: "chip", chip: "deep_fry_everything" }], recipe: recipe() },
      { dishId: "", adjustments: [AIR_FRYER], recipe: recipe() },
    ];
    for (const body of bad) expect((await myVersionPut(put(body), deps())).status, JSON.stringify(body)).toBe(400);
    expect(writes).toEqual([]);
  });

  it("[safety] refuses a recipe that breaks the user's current rules, or cannot be read for them; nothing is written", async () => {
    rules = withRules({ dietary: ["shellfish_free"] });
    const shrimp = await myVersionPut(
      put({ dishId: DISH.dishId, adjustments: [AIR_FRYER], recipe: viewOf(recipe({ ingredients: ["onion", "shrimp"] })) }),
      deps(),
    );
    expect(shrimp.status).toBe(409);
    expect(await shrimp.json()).toMatchObject({ error: "breaks_rules" });

    const unknown = await myVersionPut(
      put({ dishId: DISH.dishId, adjustments: [AIR_FRYER], recipe: viewOf(recipe({ ingredients: ["onion", UNREADABLE] })) }),
      deps(),
    );
    expect(unknown.status).toBe(409);
    expect(writes).toEqual([]);
  });
});

// Round 1 review minor (review-correctness): the back opening on My version is a recipe open too (02 event table).
// Every GET is one turn to the back. With `none` the browser asks POST /api/recipe with `opened`, which logs it there,
// so the GET logs nothing then; a shown or re-toned My version logs exactly one `recipe_opened`.
describe("recipe_opened when the back opens on My version (02 event table)", () => {
  let opened: Record<string, unknown>[];
  const logging = () =>
    deps({
      logEvent: async (_userId, name, props) => {
        if (name === "recipe_opened") opened.push(props);
      },
    });
  beforeEach(() => {
    opened = [];
  });

  it("logs one recipe_opened for a shown My version", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe() });
    await showMyVersion(USER, DISH.dishId, logging());
    expect(opened).toEqual([{ dish_id: DISH.dishId }]);
  });

  it("logs one recipe_opened for a re-toned My version", async () => {
    saveRow(USER, DISH.dishId, { adjustments: [AIR_FRYER], recipe: recipe({ ingredients: ["onion", "shrimp"] }) });
    rules = withRules({ dietary: ["shellfish_free"] });
    await showMyVersion(USER, DISH.dishId, logging());
    expect(opened).toEqual([{ dish_id: DISH.dishId }]);
  });

  it("logs nothing when there is no My version (the recipe request logs the open) or the dish is not eligible", async () => {
    await showMyVersion(USER, DISH.dishId, logging());
    eligible = [];
    await showMyVersion(USER, DISH.dishId, logging());
    expect(opened).toEqual([]);
  });
});
