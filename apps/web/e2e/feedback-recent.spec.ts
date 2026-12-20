/**
 * Recently eaten on My Taste (issue #85, rewritten on 2026-12-19 by owner decision; docs/features/04-feedback.md
 * AC-04-01 to AC-04-04): no feedback sheet appears on app open; a meal eaten in the last 7 days waits in My Taste ->
 * Food passport -> Recently eaten with a "How was it?" button; opening it logs `feedback_opened`, and closing it
 * without an answer stores nothing.
 *
 * The test writes real meal logs for a dish the global setup puts in the catalog (e2e/study-annotation-seed.ts);
 * everything else is the real app on the local stack.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-feedback-recent.flavor-hunter.test";
/** A catalog dish the global setup makes sure exists (e2e/study-annotation-seed.ts). */
const DISH = ANNOTATION_SET[1].dishId;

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

/** A meal of DISH eaten `hours` ago (as Eat this would log it); returns its id. */
async function eaten(userId: string, hours = 3): Promise<string> {
  return withDb(
    async (db) =>
      (
        await db.query(
          `insert into public.meal_logs (user_id, dish_id, source, eaten_at)
           values ($1, $2, 'today', now() - make_interval(hours => $3)) returning id`,
          [userId, DISH, hours],
        )
      ).rows[0].id,
  );
}

const dishName = () =>
  withDb(async (db) => (await db.query("select canonical_name from public.dishes where dish_id = $1", [DISH])).rows[0].canonical_name as string);

const recent = (page: Page) => page.getByRole("list", { name: "Recently eaten" });
const row = (page: Page, name: string) => recent(page).getByRole("listitem").filter({ hasText: name });

/** Opens My Taste and the sheet from the meal's row. */
async function openSheet(page: Page, name: string) {
  await page.goto("/my-taste");
  await row(page, name).getByRole("button", { name: "How was it?" }).click();
  const sheet = page.getByRole("dialog", { name: `How was the ${name}?` });
  await expect(sheet).toBeVisible();
  return sheet;
}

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
const eventsOf = (userId: string, name: string) =>
  withDb(
    async (db) =>
      (await db.query("select props from public.app_events where user_id = $1 and event_name = $2", [userId, name])).rows,
  );

test.describe("Recently eaten on My Taste", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("no sheet appears on app open; the meal waits in Recently eaten (AC-04-01, AC-04-02)", async ({ page }) => {
    const userId = await newUser(page);
    // Eaten just now, so the row says "Today" whatever the clock (3 hours ago is yesterday just after midnight).
    await eaten(userId, 0);
    const name = await dishName();

    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.goto("/my-taste");
    await expect(row(page, name)).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row(page, name)).toContainText("Today");
    await expect(row(page, name).getByRole("button", { name: "How was it?" })).toBeVisible();
  });

  test("opening logs feedback_opened; closing without an answer stores nothing (AC-04-03)", async ({ page }) => {
    const userId = await newUser(page);
    const mealLogId = await eaten(userId, 3);
    const name = await dishName();

    await openSheet(page, name);
    await expect.poll(() => eventsOf(userId, "feedback_opened")).toEqual([
      { props: { meal_log_id: mealLogId, source: "recently_eaten" } },
    ]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row(page, name).getByRole("button", { name: "How was it?" })).toBeVisible();
    expect(await feedbackOf(userId)).toEqual([]);
    expect(await signalsOf(userId)).toEqual([]);
  });

  test("a meal older than 7 days is not listed (AC-04-04)", async ({ page }) => {
    const userId = await newUser(page);
    await eaten(userId, 8 * 24);
    await page.goto("/my-taste");
    await expect(page.getByRole("heading", { name: "Food passport" })).toBeVisible();
    await expect(recent(page)).toHaveCount(0);
  });
});
