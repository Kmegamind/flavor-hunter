/**
 * Answers to "How was it?" (issue #86; docs/features/04-feedback.md AC-04-05 to AC-04-09, AC-04-14; 06-passport.md
 * AC-06-06): Loved it, It was fine and Not for me with reason chips, each through the real POST /api/feedback/answer
 * and /api/feedback/undo; the test reads feedback, user_signals, meal_logs and the stamps view back.
 *
 * POST /api/feedback/due is answered by the test as in feedback-prompt.spec.ts (it needs an eligible catalog dish for
 * the name, and the local stack's catalog is empty).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-feedback-answers.flavor-hunter.test";
const DISH = "FHTEST-E2E-FB2";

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

/** Signs a new user in through the email link in Mailpit; returns the user id. */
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
  return withDb(async (db) => (await db.query("select id from auth.users where email = $1", [email])).rows[0].id);
}

/** A meal eaten two hours ago, waiting for its prompt. */
async function dueMeal(userId: string): Promise<string> {
  return withDb(
    async (db) =>
      (
        await db.query(
          `insert into public.meal_logs (user_id, dish_id, source, eaten_at)
           values ($1, $2, 'today', now() - interval '2 hours') returning id`,
          [userId, DISH],
        )
      ).rows[0].id,
  );
}

const stateOf = (mealLogId: string) =>
  withDb(async (db) => (await db.query("select feedback_state from public.meal_logs where id = $1", [mealLogId])).rows[0].feedback_state);

/** Answers POST /api/feedback/due like the server: the meal while pending (then shown), otherwise null. */
async function routeDue(page: Page, mealLogId: string) {
  let calls = 0;
  await page.route("**/api/feedback/due", async (route) => {
    calls++;
    const shown = await withDb((db) =>
      db.query("update public.meal_logs set feedback_state = 'shown' where id = $1 and feedback_state = 'pending' returning id", [
        mealLogId,
      ]),
    );
    await route.fulfill({
      json: { prompt: shown.rowCount ? { mealLogId, dishId: DISH, dishName: "Test noodles" } : null },
    });
  });
  return () => calls;
}

const sheet = (page: Page) => page.getByRole("dialog", { name: "How was the Test noodles?" });

const toast = (page: Page) => page.locator("[data-toast]");

const signalsOf = (userId: string) =>
  withDb(
    async (db) =>
      (
        await db.query(
          `select kind, dimension, source, undone_at is not null as undone from public.user_signals
            where user_id = $1 order by kind, dimension`,
          [userId],
        )
      ).rows,
  );
const feedbackOf = (userId: string) =>
  withDb(
    async (db) =>
      (
        await db.query("select rating, reasons, undone_at is not null as undone from public.feedback where user_id = $1", [
          userId,
        ])
      ).rows,
  );
const stampCount = (userId: string) =>
  withDb(
    async (db) =>
      (await db.query("select eat_count from public.stamps where user_id = $1 and dish_id = $2", [userId, DISH])).rows[0]
        ?.eat_count ?? 0,
  );

async function openPrompt(page: Page) {
  const userId = await newUser(page);
  const mealLogId = await dueMeal(userId);
  await routeDue(page, mealLogId);
  await page.goto("/today");
  await expect(sheet(page)).toBeVisible();
  return { userId, mealLogId };
}

test.describe("How was it? answers", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Loved it: Added to Loved. with Undo; Undo reverts the answer (AC-04-05, AC-04-09, AC-04-14)", async ({ page }) => {
    const { userId, mealLogId } = await openPrompt(page);
    await expect(sheet(page)).not.toContainText(/\d|%/);
    await sheet(page).getByRole("button", { name: "Loved it" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(toast(page)).toContainText("Added to Loved.");
    await expect(toast(page)).not.toContainText(/\d|%/);
    await expect
      .poll(() => signalsOf(userId))
      .toEqual([{ kind: "positive", dimension: null, source: "feedback", undone: false }]);
    expect(await stateOf(mealLogId)).toBe("answered");

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect
      .poll(() => signalsOf(userId))
      .toEqual([{ kind: "positive", dimension: null, source: "feedback", undone: true }]);
    expect(await feedbackOf(userId)).toEqual([{ rating: "loved", reasons: [], undone: true }]);
    expect(await stateOf(mealLogId)).toBe("shown");

    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
  });

  test("It was fine: a neutral answer, the sheet closes, the stamp stays (AC-04-06, AC-06-06)", async ({ page }) => {
    const { userId } = await openPrompt(page);
    await sheet(page).getByRole("button", { name: "It was fine" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => feedbackOf(userId)).toEqual([{ rating: "fine", reasons: [], undone: false }]);
    expect(await signalsOf(userId)).toEqual([{ kind: "neutral", dimension: null, source: "feedback", undone: false }]);
    expect(await stampCount(userId)).toBe(1);
  });

  test("Not for me: reasons, Done, the toast and Undo; the stamp stays (AC-04-07, AC-04-08, AC-04-09, AC-06-06)", async ({
    page,
  }) => {
    const { userId } = await openPrompt(page);
    await sheet(page).getByRole("button", { name: "Not for me" }).click();
    await expect(sheet(page).getByText("What didn't work?", { exact: true })).toBeVisible();
    await expect(sheet(page).getByRole("button", { name: "Done" })).not.toHaveAttribute("aria-disabled");
    await sheet(page).getByRole("button", { name: "Too heavy" }).click();
    await sheet(page).getByRole("button", { name: "Too sour" }).click();
    await expect(sheet(page).getByRole("button", { name: "Too sour" })).toHaveAttribute("aria-pressed", "true");
    await sheet(page).getByRole("button", { name: "Done" }).click();

    await expect(sheet(page)).toHaveCount(0);
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.");
    await expect
      .poll(() => feedbackOf(userId))
      .toEqual([{ rating: "not_for_me", reasons: ["too_heavy", "too_sour"], undone: false }]);
    expect(await signalsOf(userId)).toEqual([
      { kind: "negative", dimension: null, source: "feedback", undone: false },
      { kind: "too_much", dimension: "richness", source: "feedback", undone: false },
      { kind: "too_much", dimension: "sour_citrus", source: "feedback", undone: false },
      { kind: "too_much", dimension: "sour_ferment", source: "feedback", undone: false },
    ]);
    expect(await stampCount(userId)).toBe(1);

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await signalsOf(userId)).every((s) => s.undone)).toBe(true);
    expect(await feedbackOf(userId)).toEqual([
      { rating: "not_for_me", reasons: ["too_heavy", "too_sour"], undone: true },
    ]);
    expect(await stampCount(userId)).toBe(1);
  });
});
