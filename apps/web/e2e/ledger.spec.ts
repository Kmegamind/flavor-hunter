/**
 * Ledger lists (issue #90, feature 05; names from issue #253, AC-05-17 and AC-05-22 revised 2026-12-23): "My dishes"
 * on My Taste shows Liked, Want to eat and Not for me with counts
 * that match the list screens (AC-05-17); rows are newest first with name, place and the date or source (AC-05-18);
 * an empty list shows its exact line (AC-05-22); opening a list logs `ledger_list_opened`. Light and dark screenshots
 * (DESIGN 10).
 *
 * The signals are written straight to the local stack. Their dishes are the annotation study's catalog rows, which
 * the global setup adds (e2e/study-annotation-seed.ts); names are read back from the catalog.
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
const EMAIL_DOMAIN = "e2e-ledger.flavor-hunter.test";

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
  return withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>("select id from auth.users where email = $1", [email]);
    await db.query("update public.profiles set onboarding_completed_at = now() where user_id = $1", [rows[0].id]);
    return rows[0].id;
  });
}

type Seed = [kind: string, dishIndex: number, source: string, daysAgo: number, undone?: boolean];

async function seedSignals(userId: string, seeds: readonly Seed[]): Promise<void> {
  await withDb(async (db) => {
    for (const [kind, i, source, daysAgo, undone] of seeds) {
      await db.query(
        `insert into public.user_signals (user_id, kind, dish_id, source, created_at, undone_at)
         values ($1, $2, $3, $4, now() - make_interval(days => $5), case when $6 then now() end)`,
        [userId, kind, ANNOTATION_SET[i].dishId, source, daysAgo, !!undone],
      );
    }
  });
}

async function dishName(i: number): Promise<string> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ canonical_name: string }>(
      "select canonical_name from public.dishes where dish_id = $1",
      [ANNOTATION_SET[i].dishId],
    );
    return rows[0].canonical_name;
  });
}

async function openedLists(userId: string): Promise<string[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ list: string }>(
      `select props->>'list' as list from public.app_events
        where user_id = $1 and event_name = 'ledger_list_opened' order by server_ts, event_id`,
      [userId],
    );
    return rows.map((r) => r.list);
  });
}

const EMPTY = {
  loved: "Dishes you crave or would order show up here.",
  wantToTry: "Save a pick or tap + Want to eat after a batch to keep it here.",
  notForMe: "Nothing here. Dishes you ask us not to show again appear here, and you can bring them back.",
};

test.describe("Ledger lists", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1 });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("counts match the lists, rows newest first with place and source, light and dark (AC-05-17, -18)", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    await seedSignals(userId, [
      ["positive", 0, "swipe", 6], // saved first, then loved: Liked only (AC-11-48 rule c)
      ["positive", 0, "feedback", 1],
      ["positive", 1, "swipe", 4], // Want to eat, older
      ["positive", 2, "card", 2], // Want to eat, newer (saved on Today)
      ["positive", 3, "swipe", 3, true], // undone: on no list
    ]);
    const [loved, older, newer] = await Promise.all([dishName(0), dishName(1), dishName(2)]);

    await page.goto("/my-taste");
    const lists = page.getByRole("list", { name: "My dishes" });
    const rows = lists.getByRole("link");
    await expect(rows).toHaveText(["Liked1", "Want to eat2", "Not for me0"]);
    await expect(page.getByText(/Curious/)).toHaveCount(0);

    await rows.filter({ hasText: "Want to eat" }).click();
    await expect(page).toHaveURL(/\/my-taste\/lists\/want-to-eat$/);
    await expect(page.getByRole("heading", { level: 1, name: "Want to eat" })).toBeVisible();
    const items = page.getByRole("main").getByRole("listitem");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText(newer);
    await expect(items.nth(0)).toContainText("· from Today");
    await expect(items.nth(1)).toContainText(older);
    await expect(items.nth(1)).toContainText("· from Swipe");
    const light = await page.screenshot({ path: testInfo.outputPath("ledger-list-light.png") });
    await testInfo.attach("ledger-list-light", { body: light, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await page.screenshot({ path: testInfo.outputPath("ledger-list-dark.png") });
    await testInfo.attach("ledger-list-dark", { body: dark, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "light" });

    await page.getByRole("main").getByRole("link", { name: "My Taste" }).click();
    await expect(page).toHaveURL(/\/my-taste$/);
    await page.getByRole("list", { name: "My dishes" }).getByRole("link").filter({ hasText: "Liked" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Liked" })).toBeVisible();
    const lovedItems = page.getByRole("main").getByRole("listitem");
    await expect(lovedItems).toHaveCount(1);
    await expect(lovedItems.first()).toContainText(loved);
    await expect(lovedItems.first().locator("time")).toHaveCount(1);

    await page.goto("/my-taste/lists/not-for-me");
    await expect(page.getByText(EMPTY.notForMe, { exact: true })).toBeVisible();
    const sectionShot = await page.screenshot({ path: testInfo.outputPath("ledger-empty-light.png") });
    await testInfo.attach("ledger-empty-light", { body: sectionShot, contentType: "image/png" });

    await expect.poll(() => openedLists(userId)).toEqual(["want_to_try", "loved", "not_for_me"]);
  });

  test("a new user sees zero counts and the exact empty line on every list (AC-05-22)", async ({ page }) => {
    await newUser(page);
    await page.goto("/my-taste");
    await expect(page.getByRole("list", { name: "My dishes" }).getByRole("link")).toHaveText([
      "Liked0",
      "Want to eat0",
      "Not for me0",
    ]);
    for (const [slug, line] of [
      ["liked", EMPTY.loved],
      ["want-to-eat", EMPTY.wantToTry],
      ["not-for-me", EMPTY.notForMe],
    ] as const) {
      await page.goto(`/my-taste/lists/${slug}`);
      await expect(page.getByText(line, { exact: true })).toBeVisible();
      await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(0);
    }
  });
});
