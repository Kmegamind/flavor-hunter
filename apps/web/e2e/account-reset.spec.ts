/**
 * Start over and Delete account (issues #105, #106; docs/features/09-account-privacy.md AC-09-11 to AC-09-14,
 * docs/features/06-passport.md AC-06-16). Settings → Start over asks first, then clears the user's taste data and
 * lands on onboarding step 1 with the display name kept; Settings → Delete account asks first, the second tap deletes
 * the account and everything in it, and the welcome screen says "Your account was deleted.". No axe violations on
 * either dialog. Set FH_SCREENSHOT_DIR to save the dialogs in light and dark (DESIGN 10 visual gate).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-account-reset.flavor-hunter.test";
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

/** Signs a new user in through the email link in Mailpit and marks onboarding finished; returns the user id. */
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
    const { rows } = await db.query<{ user_id: string }>(
      `update public.profiles set onboarding_completed_at = now(), onboarding_step = 4, display_name = 'Testa'
        where user_id = (select id from auth.users where email = $1)
       returning user_id`,
      [email],
    );
    // Rules and a meal log (so a Passport stamp) to clear.
    await db.query("insert into public.user_rules (user_id, vegan) values ($1, true)", [rows[0].user_id]);
    await db.query("insert into public.meal_logs (user_id, dish_id, source) values ($1, 'EA-JP-044/ref', 'today')", [
      rows[0].user_id,
    ]);
    return rows[0].user_id;
  });
}

async function counts(id: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ rules: number; meals: number; stamps: number; starts: number; users: number }>(
      `select (select count(*)::int from public.user_rules where user_id = $1) as rules,
              (select count(*)::int from public.meal_logs where user_id = $1) as meals,
              (select count(*)::int from public.stamps where user_id = $1) as stamps,
              (select count(*)::int from public.app_events
                where user_id = $1 and event_name = 'start_over_confirmed') as starts,
              (select count(*)::int from auth.users where id = $1) as users`,
      [id],
    );
    return rows[0];
  });
}

async function axeViolations(page: Page) {
  // Let the dialog's fade and scale-in finish: axe would otherwise measure half-faded text.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

/** Light and dark screenshots for the visual PR gate, only when FH_SCREENSHOT_DIR is set. */
async function screenshot(page: Page, name: string) {
  const dir = process.env.FH_SCREENSHOT_DIR;
  if (!dir) return;
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: `${dir}/${name}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test.describe("Start over and Delete account", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Start over asks first, clears the taste and lands on onboarding step 1 (AC-09-11, AC-09-12)", async ({
    page,
  }) => {
    const id = await newUser(page);
    expect(await counts(id)).toMatchObject({ rules: 1, meals: 1, stamps: 1 });

    await page.goto("/settings");
    await page.getByRole("button", { name: "Start over" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Start over?" });
    await expect(dialog).toContainText("This clears your taste, rules, lists and Passport. Your account stays.");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    expect(await axeViolations(page)).toEqual([]);
    await screenshot(page, "start-over-dialog");

    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(await counts(id)).toMatchObject({ rules: 1, meals: 1 });

    await page.getByRole("button", { name: "Start over" }).click();
    await dialog.getByRole("button", { name: "Start over" }).click();
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByRole("heading", { level: 1, name: "Where's home?" })).toBeVisible();
    expect(await counts(id)).toEqual({ rules: 0, meals: 0, stamps: 0, starts: 1, users: 1 });
    const name = await withDb(
      async (db) =>
        (await db.query("select display_name from public.profiles where user_id = $1", [id])).rows[0]?.display_name,
    );
    expect(name).toBe("Testa");
  });

  test("Delete account takes a second tap, deletes everything and says so on welcome (AC-09-13, AC-09-14)", async ({
    page,
    context,
  }) => {
    const id = await newUser(page);

    await page.goto("/settings");
    await page.getByRole("button", { name: "Delete account" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Delete account?" });
    await expect(dialog).toContainText(
      "This permanently deletes your account and everything in it. This can't be undone.",
    );
    expect(await counts(id)).toMatchObject({ users: 1 });
    expect(await axeViolations(page)).toEqual([]);
    await screenshot(page, "delete-account-dialog");

    await dialog.getByRole("button", { name: "Delete account" }).click();
    await expect(page).toHaveURL(/\/welcome\?account=deleted$/);
    await expect(page.getByText("Your account was deleted.")).toBeVisible();
    await screenshot(page, "welcome-account-deleted");
    expect(await counts(id)).toEqual({ rules: 0, meals: 0, stamps: 0, starts: 0, users: 0 });
    expect((await context.cookies()).filter((c) => c.name.startsWith("sb-"))).toEqual([]);

    await page.goto("/my-taste");
    await expect(page).toHaveURL(/\/welcome$/);
  });
});
