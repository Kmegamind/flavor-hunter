/**
 * The Recipe screen (issue #101; docs/features/02-today.md AC-02-29, 08-ai.md AC-08-15 to AC-08-20,
 * 07-dietary-safety.md AC-07-15).
 *
 * POST /api/today/picks and POST /api/recipe are answered by the test (the local stack's catalog is empty, and the
 * AI is never called from tests: the made-up recipe stands in for a checked DeepSeek answer). The rule check itself
 * is covered by src/server/ai/recipe/recipe.test.ts. Ticks and servings go to the real /api/recipe/state and the
 * recipe_state table, so they survive a reload.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-recipe.flavor-hunter.test";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const REMINDER = "Check labels and ask the cook — we can't rule out cross-contact.";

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

/** Signs a new user in through the email link in Mailpit; returns the email. */
async function newUser(page: Page): Promise<string> {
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
  return email;
}

const DISH_ID = "e2e-recipe-1/ref";
const DISH = { dishId: DISH_ID, name: "Test stew" };

function pick(slot: number) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: slot === 1 ? DISH_ID : `e2e-recipe-${slot}/ref`,
      name: slot === 1 ? DISH.name : `Dish ${slot}`,
      variantLabel: null,
      countryCode: null,
      region: "Testland",
      mealRole: "main",
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
    reasonFacts: { texture: "tender", ingredient: "chickpeas", flavor: "deep savory flavors", stillLearning: true },
  };
}

const RECIPE = {
  status: "ok",
  dish: DISH,
  recipe: {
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
  },
};

/** Answers POST /api/recipe with `answers` in turn (the last repeats); each waits for `release` when held. */
async function mockRecipe(page: Page, answers: unknown[], hold = false) {
  const requests: { dishId: string; opened: boolean }[] = [];
  let release!: () => void;
  const released = hold ? new Promise<void>((r) => (release = r)) : Promise.resolve();
  await page.route("**/api/recipe", async (route) => {
    requests.push(route.request().postDataJSON() as { dishId: string; opened: boolean });
    await released;
    await route.fulfill({ json: answers.length > 1 ? answers.shift() : answers[0] });
  });
  return { requests, release: () => release?.() };
}

async function openFromToday(page: Page) {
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
  // A weekday before 19:00, so Cook at home is the default segment whatever the real date (AC-02-09).
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page.getByRole("article").filter({ hasText: DISH.name })).toBeVisible();
  // Back to the real date: the server accepts a recipe_state day only within a day of its own.
  await page.clock.setFixedTime(new Date());
  // The card's Recipe now flips the card to its back (issue #254, AC-02-29, AC-08-25; e2e/recipe-back.spec.ts). The
  // pushed Recipe screen stays for a Liked row's Cook (DESIGN 6.4), so it is opened by its address here.
  await page.goto(`/recipe/${encodeURIComponent(DISH_ID)}`);
  await expect(page).toHaveURL(/\/recipe\/e2e-recipe-1/);
}

const row = (page: Page, name: RegExp) => page.getByRole("checkbox", { name });

test.describe("Recipe", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("the Recipe screen: placeholders, then the recipe; ticks and servings survive a reload", async ({
    page,
  }) => {
    const email = await newUser(page);
    const recipe = await mockRecipe(page, [RECIPE], true);
    await openFromToday(page);

    // Loading (AC-08-15): placeholders and "Writing your recipe…".
    await expect(page.getByText("Writing your recipe…")).toBeVisible();
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible();
    recipe.release();

    // The recipe (AC-02-29, AC-08-15, AC-08-16, AC-07-15).
    await expect(page.getByRole("heading", { level: 1, name: DISH.name })).toBeVisible();
    await expect(page.getByText("45 min total · 20 min hands-on · Easy")).toBeVisible();
    await expect(page.getByText("Toned to Medium · 1 chili instead of 3")).toBeVisible();
    await expect(row(page, /red curry paste/)).toContainText("Check the label");
    await expect(page.getByText(REMINDER, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Eat this" })).toBeVisible();
    // What is on screen (the Today screen stays mounted but hidden behind the pushed screen).
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/\bsafe\b|allergen-free|guaranteed/i);
    expect(recipe.requests).toEqual([{ dishId: DISH_ID, opened: true }]);

    // Servings rescale locally (AC-08-18).
    await page.getByRole("button", { name: "More servings" }).click();
    await expect(page.getByText("300 g · 10 ½ oz")).toBeVisible();

    // Ticks (AC-08-19).
    await row(page, /^onion/).click();
    await row(page, /Simmer the chickpeas/).click();
    await expect(row(page, /^onion/)).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(() =>
        withDb(async (db) => {
          const { rows } = await db.query<{ servings: number; ticks: string[] }>(
            `select s.servings, s.ticks from public.recipe_state s join auth.users u on u.id = s.user_id
              where u.email = $1 and s.dish_id = $2`,
            [email, DISH_ID],
          );
          return rows;
        }),
      )
      .toEqual([{ servings: 3, ticks: ["i:0", "s:1"] }]);

    await page.reload();
    await expect(row(page, /^onion/)).toHaveAttribute("aria-checked", "true");
    await expect(row(page, /Simmer the chickpeas/)).toHaveAttribute("aria-checked", "true");
    await expect(row(page, /^chickpeas/)).toHaveAttribute("aria-checked", "false");
    await expect(page.getByText("300 g · 10 ½ oz")).toBeVisible();
  });

  test("failed: 'Couldn't write this recipe' with Try again (AC-08-20)", async ({ page }) => {
    await newUser(page);
    const recipe = await mockRecipe(page, [{ status: "failed", dish: DISH }, RECIPE]);
    await page.goto(`/recipe/${encodeURIComponent(DISH_ID)}`);
    await expect(page.getByRole("heading", { name: "Couldn't write this recipe" })).toBeVisible();
    await expect(page.getByText(REMINDER, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("45 min total · 20 min hands-on · Easy")).toBeVisible();
    expect(recipe.requests.map((r) => r.opened)).toEqual([true, false]);
  });

  test("unavailable: 'Recipes aren't available right now' with Search the web (AC-08-20)", async ({ page }) => {
    await newUser(page);
    await mockRecipe(page, [{ status: "unavailable", reason: "rate_limited", dish: DISH }]);
    await page.goto(`/recipe/${encodeURIComponent(DISH_ID)}`);
    await expect(page.getByRole("heading", { name: "Recipes aren't available right now" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Search the web" })).toHaveAttribute(
      "href",
      "https://www.google.com/search?q=Test%20stew%20recipe",
    );
    await expect(page.getByRole("button", { name: "Eat this" })).toBeVisible();
  });

  test.describe("light and dark", () => {
    // Reference screenshots are 390 x 844 at 1x (DESIGN 10).
    test.use({ deviceScaleFactor: 1 });

    for (const colorScheme of ["light", "dark"] as const) {
      test(`${colorScheme}: loading, recipe, failed and unavailable; no axe violations`, async ({ page }, testInfo) => {
        await newUser(page);
        await page.emulateMedia({ colorScheme });
        const shoot = async (name: string, fullPage = false) => {
          const shot = await page.screenshot({ path: testInfo.outputPath(`recipe-${name}-${colorScheme}.png`), fullPage });
          await testInfo.attach(`recipe-${name}-${colorScheme}`, { body: shot, contentType: "image/png" });
        };
        const axe = async () => {
          const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
          expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
        };
        const url = `/recipe/${encodeURIComponent(DISH_ID)}`;

        const held = await mockRecipe(page, [RECIPE], true);
        await page.goto(url);
        await expect(page.getByText("Writing your recipe\u2026")).toBeVisible();
        await shoot("loading");
        held.release();
        await expect(page.getByText(REMINDER, { exact: true })).toBeVisible();
        await axe();
        await shoot("recipe");
        await shoot("full", true);

        await page.unrouteAll();
        await mockRecipe(page, [{ status: "failed", dish: DISH }]);
        await page.goto(url);
        await expect(page.getByRole("heading", { name: "Couldn't write this recipe" })).toBeVisible();
        await axe();
        await shoot("failed");

        await page.unrouteAll();
        await mockRecipe(page, [{ status: "unavailable", reason: "not_configured", dish: DISH }]);
        await page.goto(url);
        await expect(page.getByRole("heading", { name: "Recipes aren't available right now" })).toBeVisible();
        await axe();
        await shoot("unavailable");
      });
    }
  });

  test("a dish that is not eligible gets no recipe: the real endpoint answers 404 (AC-07-17)", async ({ page }) => {
    // The local catalog has no dish with this id, so the eligibility entry point does not hand it out.
    await newUser(page);
    await page.goto(`/recipe/${encodeURIComponent(DISH_ID)}`);
    await expect(page.getByRole("heading", { name: "Nothing fits all your rules right now" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Review my rules" })).toBeVisible();
  });
});
