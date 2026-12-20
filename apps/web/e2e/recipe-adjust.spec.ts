/**
 * Recipe changes (issue 102; docs/features/08-ai.md AC-08-17; 07-dietary-safety.md AC-07-21; DESIGN 6.4 item 4).
 *
 * POST /api/recipe is answered by the test (the local stack's catalog is empty, and the AI is never called from
 * tests): the answer follows the changes the screen sends. The rule check and the refusal themselves are covered by
 * src/server/ai/recipe/adjust.test.ts. Applied changes go to the real /api/recipe/state and the recipe_state table, so
 * they survive a reload.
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
const EMAIL_DOMAIN = "e2e-recipe-adjust.flavor-hunter.test";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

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

const DISH_ID = "e2e-recipe-adjust-1/ref";
const DISH = { dishId: DISH_ID, name: "Test stew" };
const URL_PATH = `/recipe/${encodeURIComponent(DISH_ID)}`;

type Change = { kind: "chip"; chip: string } | { kind: "text"; text: string };
type Body = { dishId: string; opened: boolean; adjustments?: Change[]; change?: Change };

/** A recipe whose first ingredient and facts line show which changes it was written with. */
function recipeFor(adjustments: Change[]) {
  const quick = adjustments.some((a) => a.kind === "chip" && a.chip === "quicker");
  const name = adjustments.length === 0 ? "onion" : adjustments.map((a) => (a.kind === "chip" ? a.chip : a.text)).join(" and ");
  return {
    status: "ok",
    dish: DISH,
    adjustments,
    recipe: {
      totalMin: quick ? 20 : 45,
      handsOnMin: quick ? 10 : 20,
      difficulty: "Easy",
      servings: 2,
      tweaks: [],
      ingredients: [
        { part: "base", name, amount: 200, unit: "g", usAmount: 7, usUnit: "oz", checkLabel: false },
        { part: "star", name: "chickpeas", amount: 400, unit: "g", usAmount: 14, usUnit: "oz", checkLabel: false },
      ],
      steps: [{ text: "Simmer everything.", minutes: 20, cue: "sauce coats a spoon" }],
      tip: "",
      serveWith: "Steamed rice",
    },
  };
}

/** Answers POST /api/recipe from the changes sent; free text naming prawns is refused as for a Shellfish user. */
async function mockRecipe(page: Page) {
  const requests: Body[] = [];
  await page.route("**/api/recipe", async (route) => {
    const body = route.request().postDataJSON() as Body;
    requests.push(body);
    if (body.change?.kind === "text" && /prawn/i.test(body.change.text)) {
      await route.fulfill({ json: { status: "refused", dish: DISH, rules: ["Shellfish"] } });
      return;
    }
    await route.fulfill({ json: recipeFor(body.adjustments ?? []) });
  });
  return requests;
}

const savedChanges = (email: string) =>
  withDb(async (db) => {
    const { rows } = await db.query<{ adjustments: Change[] }>(
      `select s.adjustments from public.recipe_state s join auth.users u on u.id = s.user_id
        where u.email = $1 and s.dish_id = $2`,
      [email, DISH_ID],
    );
    return rows.map((r) => r.adjustments);
  });

const quickChip = (page: Page, name: string) =>
  page.getByRole("group", { name: "Quick changes" }).getByRole("button", { name, exact: true });

test.describe("Recipe changes", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("a chip regenerates the recipe; removing it regenerates without it; changes survive a reload (AC-08-17)", async ({
    page,
  }) => {
    const email = await newUser(page);
    const requests = await mockRecipe(page);
    await page.goto(URL_PATH);
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();
    expect(requests).toEqual([{ dishId: DISH_ID, opened: true }]);

    // Add a quick chip.
    await quickChip(page, "Quicker").click();
    await expect(page.getByText("20 min total · 10 min hands-on · Easy")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /^quicker/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove Quicker" })).toBeVisible();
    expect(requests.at(-1)).toEqual({
      dishId: DISH_ID,
      opened: false,
      adjustments: [{ kind: "chip", chip: "quicker" }],
      change: { kind: "chip", chip: "quicker" },
    });

    // Free text from Change anything…
    await page.getByRole("textbox", { name: "Change anything…" }).fill("with tofu");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("checkbox", { name: /^quicker and with tofu/ })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Change anything…" })).toHaveValue("");
    await expect
      .poll(() => savedChanges(email))
      .toEqual([[{ kind: "chip", chip: "quicker" }, { kind: "text", text: "with tofu" }]]);

    // The day's changes come back after a reload.
    await page.reload();
    await expect(page.getByRole("checkbox", { name: /^quicker and with tofu/ })).toBeVisible();
    expect(requests.at(-1)).toMatchObject({ opened: true, adjustments: [{ kind: "chip", chip: "quicker" }, { kind: "text", text: "with tofu" }] });

    // Remove a chip: regenerated without it.
    await page.getByRole("button", { name: "Remove Quicker" }).click();
    await expect(page.getByRole("checkbox", { name: /^with tofu/ })).toBeVisible();
    await expect(page.getByText("45 min total · 20 min hands-on · Easy")).toBeVisible();
    expect(requests.at(-1)).toEqual({ dishId: DISH_ID, opened: false, adjustments: [{ kind: "text", text: "with tofu" }] });

    // Original way removes every change.
    await quickChip(page, "Original way").click();
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
    await expect.poll(() => savedChanges(email)).toEqual([[]]);
  });

  test("a change that would break a rule is refused and the recipe stays (AC-07-21)", async ({ page }) => {
    const email = await newUser(page);
    await mockRecipe(page);
    await page.goto(URL_PATH);
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();

    await page.getByRole("textbox", { name: "Change anything…" }).fill("make it with prawns");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("That would break your rules (Shellfish).")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
    expect(await savedChanges(email)).toEqual([]);
  });

  test.describe("light and dark", () => {
    // Reference screenshots are 390 x 844 at 1x (DESIGN 10).
    test.use({ deviceScaleFactor: 1 });

    for (const colorScheme of ["light", "dark"] as const) {
      test(`${colorScheme}: changes applied and a refused change; no axe violations`, async ({ page }, testInfo) => {
        await newUser(page);
        await page.emulateMedia({ colorScheme });
        const shoot = async (name: string) => {
          const shot = await page.screenshot({ path: testInfo.outputPath(`recipe-${name}-${colorScheme}.png`) });
          await testInfo.attach(`recipe-${name}-${colorScheme}`, { body: shot, contentType: "image/png" });
        };
        const axe = async () => {
          const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
          expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
        };

        await mockRecipe(page);
        await page.goto(URL_PATH);
        await quickChip(page, "Less oil").click();
        await expect(page.getByRole("button", { name: "Remove Less oil" })).toBeVisible();
        await page.getByRole("textbox", { name: "Change anything…" }).fill("make it with prawns");
        await page.getByRole("button", { name: "Send" }).click();
        await expect(page.getByText("That would break your rules (Shellfish).")).toBeVisible();
        await page.getByRole("textbox", { name: "Change anything…" }).scrollIntoViewIfNeeded();
        await axe();
        await shoot("adjusted");
      });
    }
  });
});
