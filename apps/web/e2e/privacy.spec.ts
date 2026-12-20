/**
 * Privacy page (issue 104; docs/features/09-account-privacy.md AC-09-16; DESIGN 6.1): a "Privacy" link on the welcome
 * screen and the Privacy row in Settings open a page that states what is stored, why, what goes to the AI provider,
 * that anonymised action data may be used for the model study, and how to delete everything. Its Back link returns
 * to the screen that opened it. No axe violations; nothing scrolls sideways at 375 px.
 *
 * The welcome tests need no backend. The Settings test needs the local Supabase stack (CI; locally
 * `eval "$(npm run -s db:env)"` before `npm run test:e2e`); without one it is skipped, unless
 * FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-privacy.flavor-hunter.test";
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

async function axeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

/** The AC-09-16 statements, each checked inside its own section. */
async function expectRequiredStatements(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: "Privacy" })).toBeVisible();
  const section = (name: string) =>
    page.locator("section").filter({ has: page.getByRole("heading", { level: 2, name }) });

  const stored = section("What we store");
  await expect(stored).toContainText("sign-in email");
  await expect(stored).toContainText("answers");
  await expect(stored).toContainText("food rules");
  await expect(stored).toContainText("what you do in the app");

  const why = section("Why we store it");
  await expect(why).toContainText("pick dishes for you");
  await expect(why).toContainText("make our picks better");

  const ai = section("What goes to the AI");
  await expect(ai).toContainText("dish facts");
  await expect(ai).toContainText("taste answers");
  await expect(ai).toContainText("reasons and recipes");
  await expect(ai).toContainText("never your email or your name");

  const study = section("The model study");
  await expect(study).toContainText("may use what you do in the app");
  await expect(study).toContainText("random study id");

  const deleting = section("Deleting everything");
  await expect(deleting).toContainText("Delete account");
  await expect(deleting).toContainText("everything stored about you");

  await expect(page.getByText(/^Last updated /)).toBeVisible();
}

test.describe("Privacy from the welcome screen", () => {
  test("the welcome screen's Privacy link opens the page; Back returns to welcome (AC-09-16)", async ({ page }) => {
    await page.goto("/welcome");
    await page.getByRole("link", { name: "Privacy" }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expectRequiredStatements(page);
    expect(await axeViolations(page)).toEqual([]);

    await page.getByRole("link", { name: /Welcome/ }).click();
    await expect(page).toHaveURL(/\/welcome$/);
  });

  test("fits 375 px without sideways scrolling, in light and dark", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto("/privacy");
      await expect(page.getByRole("heading", { level: 1, name: "Privacy" })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      expect(await axeViolations(page)).toEqual([]);
    }
  });
});

test.describe("Privacy from Settings", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  const createdEmails: string[] = [];

  async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
    const db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
    try {
      return await fn(db);
    } finally {
      await db.end();
    }
  }

  /** Signs a new user in through the email link in Mailpit and marks onboarding finished. */
  async function newUser(page: Page): Promise<void> {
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

    await withDb((db) =>
      db.query(
        `update public.profiles set onboarding_completed_at = now()
          where user_id = (select id from auth.users where email = $1)`,
        [email],
      ),
    );
  }

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Settings' Privacy row opens the page; Back returns to Settings (AC-09-16)", async ({ page }) => {
    await newUser(page);
    await page.goto("/settings");
    await page.getByRole("link", { name: "Privacy" }).click();
    await expect(page).toHaveURL(/\/privacy\?from=settings$/);
    await expectRequiredStatements(page);

    await page.getByRole("link", { name: /Settings/ }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  });
});
