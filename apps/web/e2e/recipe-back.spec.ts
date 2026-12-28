/**
 * Issue #254: the Today card's recipe back, "Tweak it" and "My version" (docs/features/08-ai.md AC-08-25, AC-08-26,
 * with the AC-08-17 revise flow; 02-today.md AC-02-29).
 *
 * Flow: Recipe flips the card to its back (no navigation), Tweak it applies a quick change, Save as My version stores
 * it, and after a reload the back reopens on My version.
 *
 * POST /api/today/picks, POST /api/recipe and /api/recipe/my-version are answered by the test (page.route): the local
 * stack's catalog is empty, so the real routes would answer 404 for these made-up dishes, and the AI is never called
 * from tests (the made-up recipe stands in for a checked DeepSeek answer). The My version stub keeps what was saved, so
 * the reopen reads back exactly what the card sent. The server side (rule re-check, per-user storage, row level
 * security) is covered by src/server/recipe/my-version.test.ts and tests/db/my-version.test.ts.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-recipe-back.flavor-hunter.test";

function isLocal(url: string | undefined): boolean {
  try {
    return !!url && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}
const hasStack = isLocal(process.env.NEXT_PUBLIC_SUPABASE_URL) && isLocal(DB_URL);
const required = process.env.FH_REQUIRE_SUPABASE_TESTS === "1";

async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

const createdEmails: string[] = [];

/** Signs a new user in through the email link in Mailpit. */
async function newUser(page: Page): Promise<void> {
  const email = `e2e-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;
  createdEmails.push(email);
  await page.goto("/welcome/email");
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("button", { name: "Send link" }).click();
  await expect(page.getByText("Check your inbox for a sign-in link.")).toBeVisible();

  let id: string | undefined;
  const search = `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`;
  await expect
    .poll(
      async () => {
        const body = (await (await fetch(search)).json()) as { messages?: { ID: string }[] };
        id = body.messages?.[0]?.ID;
        return id;
      },
      { message: `no email to ${email} in Mailpit`, timeout: 15_000 },
    )
    .toBeTruthy();
  const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as { Text: string; HTML: string };
  await fetch(search, { method: "DELETE" });
  const link = /https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/.exec(msg.Text || msg.HTML);
  expect(link, "no sign-in link in the email").not.toBeNull();
  await page.goto(link![0].replace(/&amp;/g, "&"));
  await expect(page).toHaveURL(/\/onboarding$/);
}

const DISH_ID = "e2e-recipe-back-1/ref";
const DISH = { dishId: DISH_ID, name: "Flip Stew" };

function pick(slot: number) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: slot === 1 ? DISH_ID : `e2e-recipe-back-${slot}/ref`,
      name: slot === 1 ? DISH.name : `Back Dish ${slot}`,
      variantLabel: null,
      countryCode: null,
      region: "Testland",
      mealRole: "main",
      makeTimeMin: 30,
      homeMakeDifficulty: 1,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
  };
}

type Change = { kind: "chip"; chip: string } | { kind: "text"; text: string };

/** A recipe whose first ingredient shows which changes it was written with ("onion" for none). */
function recipeFor(adjustments: Change[]) {
  const first = adjustments.length === 0 ? "onion" : adjustments.map((a) => (a.kind === "chip" ? a.chip : a.text)).join(" and ");
  return {
    totalMin: 40,
    handsOnMin: 15,
    difficulty: "Easy",
    servings: 2,
    tweaks: [],
    ingredients: [
      { part: "base", name: first, amount: 200, unit: "g", usAmount: 7, usUnit: "oz", checkLabel: false },
      { part: "star", name: "chickpeas", amount: 400, unit: "g", usAmount: 14, usUnit: "oz", checkLabel: false },
    ],
    steps: [{ text: "Cook until tender.", minutes: 20, cue: "sauce coats a spoon" }],
    tip: "",
    serveWith: "Steamed rice",
  };
}

/** Routes the recipe calls; the My version stub stores what the card PUTs and answers it on the next GET. */
async function mockRecipeBack(page: Page) {
  const recipePosts: { dishId: string; adjustments?: Change[] }[] = [];
  const savedBodies: { dishId: string; adjustments: Change[]; recipe: ReturnType<typeof recipeFor> }[] = [];
  await page.route("**/api/today/picks", (route) =>
    route.fulfill({
      json: {
        sessionId: randomUUID(),
        hunger: "hungry",
        mode: "cook",
        isRefresh: false,
        picks: [1, 2, 3, 4, 5, 6].map(pick),
        home: { status: "no_home", note: null, slot: null },
        complete: true,
        partial: false,
        empty: false,
        engineVersion: "e2e",
        latencyMs: 5,
      },
    }),
  );
  await page.route("**/api/reasons", (route) => route.fulfill({ json: { reasons: [] } }));
  await page.route("**/api/recipe", async (route) => {
    const body = route.request().postDataJSON() as { dishId: string; adjustments?: Change[] };
    recipePosts.push(body);
    await route.fulfill({ json: { status: "ok", dish: DISH, adjustments: body.adjustments ?? [], recipe: recipeFor(body.adjustments ?? []) } });
  });
  await page.route("**/api/recipe/my-version**", async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      savedBodies.push(request.postDataJSON());
      await route.fulfill({ json: { ok: true } });
      return;
    }
    const asked = new URL(request.url()).searchParams.get("dishId");
    const saved = savedBodies.at(-1);
    if (!saved || asked !== saved.dishId) {
      await route.fulfill({ json: { status: "none" } });
      return;
    }
    await route.fulfill({
      json: { status: "ok", myVersion: true, dish: DISH, adjustments: saved.adjustments, recipe: saved.recipe },
    });
  });
  return { recipePosts, savedBodies };
}

async function openPicks(page: Page) {
  // A weekday before 19:00, so Cook at home is the default segment whatever the real date (AC-02-09).
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page.getByRole("article").filter({ hasText: DISH.name })).toBeVisible();
  // Back to the real date: the server accepts a recipe_state day only within a day of its own.
  await page.clock.setFixedTime(new Date());
}

const card = (page: Page) => page.getByRole("article").filter({ hasText: DISH.name });

test.describe("Recipe back: flip, Tweak it, Save as My version, reopen", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("the card flips to its recipe, a tweak is saved as My version, and the back reopens on it (AC-08-25, AC-08-26)", async ({
    page,
  }) => {
    await newUser(page);
    const mock = await mockRecipeBack(page);
    await openPicks(page);

    // Flip (AC-08-25, AC-02-29): the back shows the recipe for this version; Today stays.
    await card(page).getByRole("button", { name: "Recipe" }).click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();
    await expect(page.getByText("40 min total · 15 min hands-on · Easy")).toBeVisible();
    expect(mock.recipePosts.map((b) => b.dishId)).toEqual([DISH_ID]);

    // Tweak it, with the AC-08-17 revise flow.
    await page.getByRole("button", { name: "Tweak it" }).click();
    await page.getByRole("group", { name: "Quick changes" }).getByRole("button", { name: "Air fryer", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: /^air_fryer/ })).toBeVisible();
    expect(mock.recipePosts.at(-1)).toMatchObject({ dishId: DISH_ID, adjustments: [{ kind: "chip", chip: "air_fryer" }] });

    // Save as My version (AC-08-26).
    await page.getByRole("button", { name: "Save as My version" }).click();
    await expect.poll(() => mock.savedBodies.length).toBe(1);
    expect(mock.savedBodies[0]).toMatchObject({ dishId: DISH_ID, adjustments: [{ kind: "chip", chip: "air_fryer" }] });
    expect(mock.savedBodies[0].recipe.ingredients.map((i) => i.name)).toEqual(["air_fryer", "chickpeas"]);

    // Reopen after a reload: the back shows My version, without writing a new recipe.
    const postsBefore = mock.recipePosts.length;
    await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
    await page.reload();
    // Today may come back on its picks or on the start screen; either way, open the same card.
    const show = page.getByRole("button", { name: "Show my picks" });
    await expect(show.or(card(page)).first()).toBeVisible();
    if (await show.isVisible()) await show.click();
    await expect(card(page)).toBeVisible();
    await page.clock.setFixedTime(new Date());
    await card(page).getByRole("button", { name: "Recipe" }).click();
    await expect(page.getByText("My version", { exact: true })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /^air_fryer/ })).toBeVisible();
    expect(mock.recipePosts.length).toBe(postsBefore);
  });
});
