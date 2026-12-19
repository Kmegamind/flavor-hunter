/**
 * The "How was it?" prompt (issue #85; docs/features/04-feedback.md AC-04-01, AC-04-03): on app open a medium sheet
 * asks about the due meal; dismissing it records the dismissal, and it is never shown again.
 *
 * The test writes a real meal log. POST /api/feedback/due needs an eligible catalog dish for the name and the local
 * stack's catalog is empty, so the test answers it, the way the server does: the meal while it is pending (marking
 * it shown), then nothing. POST /api/feedback/dismiss is the real route; the test reads meal_logs and app_events back.
 * The due logic itself (1 hour, oldest first, 7-day expiry) is covered by src/server/feedback/due.test.ts and
 * tests/db/feedback.test.ts.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-feedback-prompt.flavor-hunter.test";
const DISH = "FHTEST-E2E-FB1";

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

test.describe("How was it? prompt", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("shows once on app open as a medium sheet, and never again after a dismiss (AC-04-01, AC-04-03)", async ({ page }) => {
    const userId = await newUser(page);
    const mealLogId = await dueMeal(userId);
    const dueCalls = await routeDue(page, mealLogId);

    await page.goto("/today");
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page)).toHaveAttribute("data-detent", "medium");
    await expect(sheet(page).getByText("It helps us pick better next time.")).toBeVisible();
    for (const name of ["Loved it", "It was fine", "Not for me"]) {
      await expect(sheet(page).getByRole("button", { name })).toBeVisible();
    }

    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => stateOf(mealLogId)).toBe("dismissed");
    const events = await withDb(
      async (db) =>
        (
          await db.query("select props from public.app_events where user_id = $1 and event_name = 'feedback_dismissed'", [
            userId,
          ])
        ).rows,
    );
    expect(events).toEqual([{ props: { meal_log_id: mealLogId } }]);

    // Changing tabs is not a new app open: nothing is asked again.
    await page.getByRole("link", { name: "Swipe", exact: true }).click();
    await expect(page).toHaveURL(/\/swipe$/);
    expect(dueCalls()).toBe(1);

    await page.reload();
    await expect.poll(() => dueCalls()).toBe(2);
    await expect(sheet(page)).toHaveCount(0);
  });

  test("closing the app with the sheet open counts as shown: the next open asks nothing (AC-04-03)", async ({ page }) => {
    const userId = await newUser(page);
    const mealLogId = await dueMeal(userId);
    await routeDue(page, mealLogId);

    await page.goto("/today");
    await expect(sheet(page)).toBeVisible();
    await page.goto("about:blank");
    expect(await stateOf(mealLogId)).toBe("shown");

    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
  });
});
