/**
 * Issue #356 (AC-01-28, coordinator default pending): onboarding step 5 when a replacement card was added on the server
 * but its text fails to load. The cards already shown stay usable and the error view does not show while a loaded card
 * is left; the card is loaded again in the background after the next answer and when the user reaches it; only when the
 * user reaches it and the load fails again does the error view (AC-01-26) show, and its Try again resumes at the same
 * card with the answers kept.
 *
 * The step-5 view is loaded again through the onboarding flow's `loadStack` server action (a POST to /onboarding with a
 * `next-action` header); these tests make those POSTs fail with page.route. Needs the local Supabase stack (as
 * e2e/onboarding-finish.spec.ts, whose sign-in and step-4 setup this copies) and a local catalog large enough to draw a
 * replacement card (the test skips itself, with a reason, when no replacement is drawn).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { answerOnboardingStack, stepFiveBar } from "./helpers/onboarding-stack";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-step5-replacements.flavor-hunter.test";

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

async function signIn(page: Page, email: string): Promise<void> {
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
}

/** A new user on step 4 with a first name, one home and three saved favourites. */
async function newUserOnStep4(page: Page, displayName: string | null): Promise<string> {
  const email = `e2e-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;
  createdEmails.push(email);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/onboarding$/);
  await withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>("select id from auth.users where email = $1", [email]);
    const userId = rows[0].id;
    await db.query("update public.profiles set onboarding_step = 4, display_name = $2 where user_id = $1", [
      userId,
      displayName,
    ]);
    await db.query("insert into public.user_homes (user_id, position, place_code) values ($1, 1, 'NL')", [userId]);
    await db.query(
      `insert into public.user_favourites (user_id, position, dish_id)
       select $1, p.position, p.dish_id from (values (1, 'E2E-1'), (2, 'E2E-2'), (3, 'E2E-3')) as p (position, dish_id)`,
      [userId],
    );
  });
  // Stands in for the favourites' rows (the local stack has no catalog dishes).
  await page.route("**/api/favourites/cards", async (route) => {
    const { favourites } = route.request().postDataJSON() as { favourites: { dishId: string }[] };
    const cards = favourites.map((f, i) => ({
      favourite: f,
      name: `Test dish ${i + 1}`,
      variantLabel: null,
      place: i === 0 ? { iso2: "XT", displayName: "Testland, North", flag: null } : null,
      tileHue: 40 * i,
      words: [],
    }));
    await route.fulfill({ json: { cards } });
  });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
  return email;
}

/** Makes the next `count` server-action POSTs on the onboarding page fail (the step-5 reload, `loadStack`). */
async function failStackLoads(page: Page) {
  const state = { failing: 0, failed: 0 };
  await page.route("**/onboarding**", async (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.headers()["next-action"] && state.failing > 0) {
      state.failing -= 1;
      state.failed += 1;
      await route.abort("failed");
      return;
    }
    await route.fallback();
  });
  return state;
}

const errorView = (page: Page) => page.getByRole("heading", { name: "Something went wrong" });
const topCard = (page: Page) => page.getByTestId("swipe-top-card");

/** Taps No impression and answers whether the server drew a replacement (the batch grew past ONBOARDING_CARDS). */
async function noImpressionDrewReplacement(page: Page): Promise<boolean> {
  const reply = page.waitForResponse((r) => r.url().endsWith("/api/swipe/actions") && r.request().method() === "POST");
  await page.getByRole("button", { name: "No impression" }).click();
  const body = (await (await reply).json()) as { kind: string; cards?: unknown[] };
  return body.kind === "batch" && (body.cards?.length ?? 0) > 10;
}

test.describe("onboarding step 5: a replacement card that fails to load (issue #356; AC-01-28)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("a failed load with cards left shows no error view; the cards stay usable and the card shows later (AC-01-28)", async ({ page }) => {
    await newUserOnStep4(page, "Mei");
    await page.getByRole("radio", { name: "Hot", exact: true }).click();
    await page.getByRole("button", { name: "Build my taste" }).click();
    await expect(stepFiveBar(page)).toBeVisible({ timeout: 15_000 });
    const loads = await failStackLoads(page);

    loads.failing = 1;
    const drew = await noImpressionDrewReplacement(page);
    test.skip(!drew, "the local catalog has no card left to draw as a replacement");
    await expect.poll(() => loads.failed).toBe(1);
    await expect(errorView(page)).toHaveCount(0);
    await expect(topCard(page)).toBeVisible();

    // The next answer works, and the card is loaded again in the background; answering on reaches it, no error view.
    await answerOnboardingStack(page);
    await expect(errorView(page)).toHaveCount(0);
    await expect(stepFiveBar(page)).toHaveAttribute("aria-valuenow", "10");
  });

  test("only when the user reaches the card and the load fails again does the error view show; Try again resumes there (AC-01-28, AC-01-26)", async ({
    page,
  }) => {
    await newUserOnStep4(page, "Mei");
    await page.getByRole("radio", { name: "Hot", exact: true }).click();
    await page.getByRole("button", { name: "Build my taste" }).click();
    await answerOnboardingStack(page, 8);
    await expect(stepFiveBar(page)).toHaveAttribute("aria-valuenow", "8");
    const loads = await failStackLoads(page);

    loads.failing = 99;
    const drew = await noImpressionDrewReplacement(page);
    test.skip(!drew, "the local catalog has no card left to draw as a replacement");
    // Card 10 is still loaded: no error view.
    await expect(errorView(page)).toHaveCount(0);
    await expect(topCard(page)).toBeVisible();
    await page.getByRole("button", { name: "Would order" }).click();
    // The replacement is reached and its load fails again: the error view with Try again.
    await expect(errorView(page)).toBeVisible();

    loads.failing = 0;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(errorView(page)).toHaveCount(0);
    await expect(topCard(page)).toBeVisible();
    await expect(stepFiveBar(page)).toHaveAttribute("aria-valuenow", "9");
  });
});
