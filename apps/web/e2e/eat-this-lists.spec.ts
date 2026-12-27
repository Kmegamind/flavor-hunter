/**
 * Eat this across screens on one device (issue 212; 02-today.md AC-02-23, 05-my-taste.md AC-05-20): a dish eaten on
 * Today shows "Eating this" in its Want to eat row for the rest of the local day, also when the read of today's meals
 * (GET /api/eat-this) is slow. Until that read answers the rows are `aria-busy`, and a tap on the row waits for it, so
 * a dish already eaten today is never logged twice.
 *
 * Everything is the real app on the local Supabase stack, with the catalog dishes the global setup adds
 * (e2e/study-annotation-seed.ts); only the read of today's meals is held back by the test. The AI routes are answered
 * in the browser (the AI is never called from tests).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { annotationTestName } from "./study-annotation-seed";
import { finishOnboardingStack } from "./helpers/onboarding-stack";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-eat-this-lists.flavor-hunter.test";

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
async function signIn(page: Page): Promise<string> {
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

/** Catalog names of the first `n` main dishes the global setup adds (ANNOTATION_SET order). */
function seededMains(n: number): string[] {
  // study-annotation-seed.ts: every fourth dish (i % 4 === 3) is a dessert, the rest are mains.
  return ANNOTATION_SET.map((_, i) => i)
    .filter((i) => i % 4 !== 3)
    .slice(0, n)
    .map(annotationTestName);
}

/** Onboarding through the UI: home Japan, three favourites, no rules, heat Medium; ends on Today. */
async function onboard(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: "Where's home?" })).toBeVisible();
  await page.getByRole("list", { name: "Places" }).getByRole("checkbox", { name: "Japan" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your top 3 dishes" })).toBeVisible();
  for (const name of seededMains(3)) {
    await page.getByRole("searchbox", { name: "Search dishes" }).fill(name);
    await page
      .getByRole("list", { name: "Suggestions" })
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .click();
  }
  await expect(page.getByRole("list", { name: "Your dishes" }).getByRole("listitem")).toHaveCount(3);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
  await page.getByRole("radio", { name: "Medium", exact: true }).click();
  await page.getByRole("button", { name: "Build my taste" }).click();
  // Step 5: the 10-card stack and its recap; Done opens the reveal (AC-01-24, AC-01-25, issue #330).
  await finishOnboardingStack(page);
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page).toHaveURL(/\/today$/);
}

async function mealsOf(email: string): Promise<string[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ dish_id: string }>(
      `select m.dish_id from public.meal_logs m join auth.users u on u.id = m.user_id
        where u.email = $1 and m.undone_at is null order by m.eaten_at`,
      [email],
    );
    return rows.map((r) => r.dish_id);
  });
}

const cards = (page: Page) => page.getByRole("region", { name: "Your picks" }).getByRole("article");
const toast = (page: Page) => page.locator("[data-toast]");

test.describe("Eat this across screens", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("a dish eaten on Today shows Eating this in its Want to eat row, and a tap there logs no second meal (AC-02-23, AC-05-20)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.route("**/api/reasons", (route) => route.fulfill({ json: { reasons: [] } }));
    await page.route("**/api/lookup", (route) => route.fulfill({ json: { status: "not_found" } }));
    await page.route("**/api/enrich", (route) => route.fulfill({ json: { enrichment: [] } }));
    const email = await signIn(page);
    await onboard(page);

    // Today: eat the first pick, then save it to Want to eat from its menu (AC-02-26; issue #251).
    const first = cards(page).first();
    const name = (await first.getByRole("heading").first().innerText({ timeout: 15_000 })).trim();
    await first.getByRole("button", { name: "Eat this" }).click();
    await expect(first.getByRole("button", { name: "Eating this" })).toHaveAttribute("aria-disabled", "true");
    await expect(toast(page)).toContainText("Stamped!");
    await page.getByRole("button", { name: `More for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Save to Want to eat" }).click();
    // Toasts queue, and a hovered toast pauses (DESIGN 5.11). With the wide tile and the Stamped line the menu item
    // can sit over the Stamped! toast, so the pointer would hold that toast on screen: move it away first.
    await page.mouse.move(0, 0);
    await expect(toast(page)).toContainText("Saved to Want to eat.", { timeout: 12_000 });
    expect(await mealsOf(email)).toHaveLength(1);

    // From now on the read of today's meals answers only when the test lets it.
    let letRead!: () => void;
    const readHeld = new Promise<void>((resolve) => (letRead = resolve));
    await page.route("**/api/eat-this?since=*", async (route) => {
      await readHeld;
      await route.fallback();
    });
    const posts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === "/api/eat-this") posts.push(r.url());
    });

    // In-app navigation to My Taste, then Want to eat (list name from issue #253, AC-05-17).
    await page.getByRole("navigation", { name: "Tabs" }).getByRole("link", { name: /^My Taste/ }).click();
    await page.getByRole("list", { name: "My dishes" }).getByRole("link", { name: /^Want to eat/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Want to eat" })).toBeVisible();
    const rows = page.getByRole("main").getByRole("list").first();
    const row = rows.getByRole("listitem").filter({ hasText: name });
    await expect(row).toHaveCount(1);
    await expect(rows).toHaveAttribute("aria-busy", "true");

    // A tap before the read answers turns the button at once but waits for the read.
    await row.getByRole("button", { name: "Eat this" }).click();
    await expect(row.getByRole("button", { name: "Eating this" })).toHaveAttribute("aria-disabled", "true");
    letRead();
    await expect(rows).not.toHaveAttribute("aria-busy", "true");
    expect(await row.getByRole("button").last().innerText()).toBe("Eating this");
    expect(posts).toEqual([]);
    expect(await mealsOf(email)).toHaveLength(1);

    // A fresh load reads the same: the row stays "Eating this" for the rest of the day.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Want to eat" })).toBeVisible();
    await expect(rows).toBeVisible();
    await expect(rows).not.toHaveAttribute("aria-busy", "true");
    expect(await row.getByRole("button").last().innerText()).toBe("Eating this");
  });
});
