/**
 * Ledger row actions (issue 103; docs/features/05-my-taste.md AC-05-19 to AC-05-21; PRD rule 4; list names from issue
 * #253, AC-05-17): Eat this on a Want to eat row logs the meal and stamps the Passport through the shared Eat this flow;
 * Undo on a Not for me row removes the negative signal, so the dish is eligible again at the next refresh; Liked rows
 * offer Cook and the dish detail;
 * Remove (Edit mode or swipe) and every toast's Undo; a dish that no longer fits the user's rules offers no Eat this or
 * Cook. Events `ledger_item_removed` and `not_for_me_undone`. Light and dark screenshots (DESIGN 10).
 *
 * The signals are written straight to the local stack. Their dishes are the annotation study's catalog rows, which
 * the global setup adds (e2e/study-annotation-seed.ts); names are read back from the catalog. No AI call is made.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Locator, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { FALLBACK_INCOMPLETE_RULES } from "../src/features/rules/rules";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-ledger-actions.flavor-hunter.test";
const MOVED_BACK = "Moved back. We'll show dishes like this again. Your picks update on the next refresh.";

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

/** Signs a new user in through the email link in Mailpit; returns the user id. Medium heat, so only rules decide. */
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
    // The seeded dishes' heat is above the default "Not spicy" ceiling, so only the rule under test decides.
    await db.query("insert into public.user_heat (user_id, level, numbing) values ($1, 2, 1)", [rows[0].id]);
    return rows[0].id;
  });
}

type Seed = [kind: string, dishIndex: number, source: string, daysAgo: number];

async function seedSignals(userId: string, seeds: readonly Seed[]): Promise<void> {
  await withDb(async (db) => {
    for (const [kind, i, source, daysAgo] of seeds) {
      await db.query(
        `insert into public.user_signals (user_id, kind, dish_id, source, created_at)
         values ($1, $2, $3, $4, now() - make_interval(days => $5))`,
        [userId, kind, ANNOTATION_SET[i].dishId, source, daysAgo],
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

const eventsOf = (userId: string, name: string) =>
  withDb(
    async (db) =>
      (
        await db.query<{ props: Record<string, unknown> }>(
          "select props from public.app_events where user_id = $1 and event_name = $2 order by server_ts, event_id",
          [userId, name],
        )
      ).rows.map((r) => r.props),
  );

/** Standing signals of a kind on a dish. */
const standing = (userId: string, kind: string, i: number) =>
  withDb(
    async (db) =>
      (
        await db.query<{ n: number }>(
          `select count(*)::int as n from public.user_signals
            where user_id = $1 and kind = $2 and dish_id = $3 and undone_at is null`,
          [userId, kind, ANNOTATION_SET[i].dishId],
        )
      ).rows[0].n,
  );

const rowsOf = (page: Page): Locator => page.getByRole("main").getByRole("listitem");
const rowOf = (page: Page, name: string): Locator => rowsOf(page).filter({ hasText: name });

test.describe("Ledger row actions", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1 });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Eat this on a Want to eat row logs the meal and stamps the Passport (AC-05-20)", async ({ page }, testInfo) => {
    const userId = await newUser(page);
    await seedSignals(userId, [["positive", 20, "swipe", 1]]);
    const name = await dishName(20);

    await page.goto("/my-taste/lists/want-to-eat");
    const row = rowOf(page, name);
    await expect(row).toBeVisible();
    const light = await page.screenshot({ path: testInfo.outputPath("ledger-actions-want-light.png") });
    await testInfo.attach("ledger-actions-want-light", { body: light, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await page.screenshot({ path: testInfo.outputPath("ledger-actions-want-dark.png") });
    await testInfo.attach("ledger-actions-want-dark", { body: dark, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "light" });

    await row.getByRole("button", { name: "Eat this" }).click();
    await expect(page.getByText(/^Stamped!/)).toBeVisible();
    await expect(row.getByRole("button", { name: "Eating this" })).toBeDisabled();
    await expect
      .poll(() =>
        withDb(
          async (db) =>
            (
              await db.query("select source from public.meal_logs where user_id = $1 and dish_id = $2", [
                userId,
                ANNOTATION_SET[20].dishId,
              ])
            ).rows,
        ),
      )
      .toEqual([{ source: "want_to_try" }]);

    // The stamp is on the Passport.
    await page.goto("/my-taste");
    await expect(page.getByRole("list", { name: "Recent stamps" }).getByText(name)).toBeVisible();
  });

  test("Undo on a Not for me row moves the dish back; it is eligible again at the next refresh (AC-05-21)", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    await seedSignals(userId, [
      ["positive", 21, "swipe", 5], // saved, then turned down: on Not for me only
      ["negative", 21, "card", 3],
      ["negative", 22, "swipe", 2],
    ]);
    const [back, other] = await Promise.all([dishName(21), dishName(22)]);

    await page.goto("/my-taste/lists/want-to-eat");
    await expect(page.getByText("Save a pick or tap + Want to eat after a batch to keep it here.", { exact: true })).toBeVisible();

    await page.goto("/my-taste/lists/not-for-me");
    await expect(rowsOf(page)).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
    const undo = rowOf(page, back).getByRole("button", { name: /^Undo/ });
    await expect(undo).toHaveText("Undo");
    await undo.click();
    await expect(page.getByText(MOVED_BACK, { exact: true })).toBeVisible();
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(page.getByText(MOVED_BACK, { exact: true })).toHaveCSS("opacity", "1");
    const toastShot = await page.screenshot({ path: testInfo.outputPath("ledger-actions-moved-back-light.png") });
    await testInfo.attach("ledger-actions-moved-back-light", { body: toastShot, contentType: "image/png" });
    await expect.poll(() => standing(userId, "negative", 21)).toBe(0);
    await expect
      .poll(() => eventsOf(userId, "not_for_me_undone"))
      .toEqual([{ dish_id: ANNOTATION_SET[21].dishId, source: "ledger", days_since_signal: 3 }]);

    // The toast's own Undo puts the other row back, and its signal stands again (after the first toast has gone:
    // toasts queue, one at a time).
    await expect(page.getByText(MOVED_BACK, { exact: true })).toHaveCount(0, { timeout: 10_000 });
    await rowOf(page, other).getByRole("button", { name: /^Undo/ }).click();
    await expect(rowsOf(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(rowOf(page, other)).toBeVisible();
    await expect.poll(() => standing(userId, "negative", 22)).toBe(1);

    // Next refresh: the dish is back on Want to eat and offered again (getEligibleDishes no longer hides it).
    await page.goto("/my-taste/lists/want-to-eat");
    await expect(rowOf(page, back).getByRole("button", { name: "Eat this" })).toBeVisible();
  });

  test("Liked rows open the dish with Cook; Remove in Edit mode and by swipe, each with Undo (AC-05-19)", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    await seedSignals(userId, [
      ["positive", 24, "feedback", 3],
      ["positive", 25, "swipe", 5], // saved first, then loved
      ["positive", 25, "feedback", 2],
      ["positive", 26, "feedback", 1],
    ]);
    const [first, second, third] = await Promise.all([dishName(24), dishName(25), dishName(26)]);

    await page.goto("/my-taste/lists/liked");
    await expect(rowsOf(page)).toHaveCount(3);
    const cook = rowOf(page, first).getByRole("link", { name: `Cook ${first}` });
    await expect(cook).toHaveAttribute("href", `/recipe/${encodeURIComponent(ANNOTATION_SET[24].dishId)}`);
    const light = await page.screenshot({ path: testInfo.outputPath("ledger-actions-loved-light.png") });
    await testInfo.attach("ledger-actions-loved-light", { body: light, contentType: "image/png" });

    await rowOf(page, first).getByRole("button", { name: new RegExp(first) }).click();
    const sheet = page.getByRole("dialog", { name: first });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("link", { name: "Cook" })).toHaveAttribute(
      "href",
      `/recipe/${encodeURIComponent(ANNOTATION_SET[24].dishId)}`,
    );
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(sheet.getByRole("link", { name: "Cook" })).toBeInViewport();
    const dark = await page.screenshot({ path: testInfo.outputPath("ledger-actions-loved-detail-dark.png") });
    await testInfo.attach("ledger-actions-loved-detail-dark", { body: dark, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "light" });
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(sheet).toHaveCount(0);

    // Edit mode: Remove, then the toast's Undo brings the row back.
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("button", { name: `Remove ${second}` }).click();
    await expect(page.getByText("Removed from Liked.")).toBeVisible();
    await expect(rowsOf(page)).toHaveCount(2);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(rowsOf(page)).toHaveCount(3);
    await expect.poll(() => standing(userId, "positive", 25)).toBe(2);
    await page.getByRole("button", { name: "Done" }).click();

    // Swipe left on a row, then tap the revealed Remove.
    await expect(page.getByText("Removed from Liked.")).toHaveCount(0, { timeout: 10_000 });
    const box = (await rowOf(page, third).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 40, y, { steps: 4 });
    await page.mouse.move(x - 100, y, { steps: 4 });
    await page.mouse.up();
    await rowOf(page, third).locator("[data-swipe-action]").click();
    await expect(page.getByText("Removed from Liked.")).toBeVisible();
    await expect(rowsOf(page)).toHaveCount(2);
    await expect.poll(() => standing(userId, "positive", 26)).toBe(0);

    await expect
      .poll(() => eventsOf(userId, "ledger_item_removed"))
      .toEqual([
        { list: "loved", dish_id: ANNOTATION_SET[25].dishId },
        { list: "loved", dish_id: ANNOTATION_SET[26].dishId },
      ]);

    // Next refresh: the removed dish is gone and did not fall back to Want to eat.
    await page.goto("/my-taste/lists/want-to-eat");
    await expect(page.getByText(third)).toHaveCount(0);
  });

  test("a saved or loved dish whose composition is unknown for the user's rule keeps its row but offers no Eat this or Cook (AC-07-17)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    // The seeded dishes are `unknown` for these rules (e2e/study-annotation-seed.ts).
    await withDb((db) =>
      db.query(`insert into public.user_rules (user_id, ${FALLBACK_INCOMPLETE_RULES[0]}) values ($1, true)`, [userId]),
    );
    await seedSignals(userId, [
      ["positive", 28, "swipe", 1],
      ["positive", 29, "feedback", 1],
    ]);
    const [want, loved] = await Promise.all([dishName(28), dishName(29)]);

    await page.goto("/my-taste/lists/want-to-eat");
    await expect(rowOf(page, want)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Eat this|^Eating this/ })).toHaveCount(0);

    await page.goto("/my-taste/lists/liked");
    await expect(rowOf(page, loved)).toBeVisible();
    await expect(rowOf(page, loved).getByRole("link")).toHaveCount(0);
    // #253: the only control is the Crave star toggle (it changes the answer; it never offers the dish to eat or cook).
    await expect(rowOf(page, loved).getByRole("button")).toHaveCount(1);
    await expect(rowOf(page, loved).getByRole("button", { name: "Crave" })).toHaveCount(1);
    // Remove is still there.
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(page.getByRole("button", { name: `Remove ${loved}` })).toBeVisible();
  });
});
