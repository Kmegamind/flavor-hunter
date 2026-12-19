/**
 * Answers to "How was it?" (issue #86; docs/features/04-feedback.md AC-04-05 to AC-04-09, AC-04-14; 06-passport.md
 * AC-06-06), opened from Recently eaten on My Taste: Loved it, It was fine and Not for me with reason chips, each
 * through the real POST /api/feedback/answer and /api/feedback/undo; the test reads feedback, user_signals and the
 * stamps view back, and checks that the row shows the answer and, after Undo, the button again.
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
const EMAIL_DOMAIN = "e2e-feedback-answers.flavor-hunter.test";
/** A catalog dish the global setup makes sure exists (e2e/study-annotation-seed.ts). */
const DISH = ANNOTATION_SET[2].dishId;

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
const toast = (page: Page) => page.locator("[data-toast]");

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
const stampCount = (userId: string) =>
  withDb(
    async (db) =>
      (await db.query("select eat_count from public.stamps where user_id = $1 and dish_id = $2", [userId, DISH])).rows[0]
        ?.eat_count ?? 0,
  );

test.describe("How was it? answers", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Loved it: Added to Loved. with Undo; the row shows the answer; Undo brings the button back (AC-04-05, AC-04-09, AC-04-14)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await expect(sheet.getByText("It helps us pick better next time.")).toBeVisible();
    await expect(sheet).not.toContainText(/%|\bscore\b/i);
    await sheet.getByRole("button", { name: "Loved it" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(toast(page)).toContainText("Added to Loved.");
    await expect(row(page, name)).toContainText("Loved it");
    await expect
      .poll(() => signalsOf(userId))
      .toEqual([{ kind: "positive", dimension: null, source: "feedback", undone: false }]);

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(row(page, name).getByRole("button", { name: "How was it?" })).toBeVisible();
    await expect
      .poll(() => signalsOf(userId))
      .toEqual([{ kind: "positive", dimension: null, source: "feedback", undone: true }]);
    expect(await feedbackOf(userId)).toEqual([{ rating: "loved", reasons: [], undone: true }]);

    await page.reload();
    await expect(row(page, name).getByRole("button", { name: "How was it?" })).toBeVisible();
  });

  test("It was fine: a neutral answer, Noted. with Undo, the stamp stays (AC-04-06, AC-06-06)", async ({ page }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "It was fine" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(toast(page)).toContainText("Noted.");
    await expect.poll(() => feedbackOf(userId)).toEqual([{ rating: "fine", reasons: [], undone: false }]);
    expect(await signalsOf(userId)).toEqual([{ kind: "neutral", dimension: null, source: "feedback", undone: false }]);
    expect(await stampCount(userId)).toBe(1);

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => feedbackOf(userId)).toEqual([{ rating: "fine", reasons: [], undone: true }]);
    expect(await stampCount(userId)).toBe(1);
  });

  test("Not for me: reasons, Done, the toast and Undo; the stamp stays (AC-04-07, AC-04-08, AC-04-09, AC-06-06)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Not for me" }).click();
    await expect(sheet.getByText("What didn't work?", { exact: true })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Done" })).not.toHaveAttribute("aria-disabled");
    await sheet.getByRole("button", { name: "Too heavy" }).click();
    await sheet.getByRole("button", { name: "Too sour" }).click();
    await expect(sheet.getByRole("button", { name: "Too sour" })).toHaveAttribute("aria-pressed", "true");
    await sheet.getByRole("button", { name: "Done" }).click();

    await expect(sheet).toHaveCount(0);
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.");
    await expect(row(page, name)).toContainText("Not for me");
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
