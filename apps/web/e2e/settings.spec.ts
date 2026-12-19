/**
 * Settings (issue #92; docs/features/05-my-taste.md AC-05-23, docs/features/09-account-privacy.md AC-09-06): the
 * Settings bar button on My Taste pushes Settings (Name, Account, Privacy, Start over, Delete account); a name changed
 * there saves on blur with "Saved." and shows on My Taste; Account shows the email and "Email link"; Sign out logs
 * sign_out, ends the session and leaves no user data readable in the browser (storage and caches cleared, app
 * screens send the visitor to the welcome screen). No axe violations.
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
const EMAIL_DOMAIN = "e2e-settings.flavor-hunter.test";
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

/** Signs a new user in through the email link in Mailpit and marks onboarding finished. */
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

  await withDb((db) =>
    db.query(
      `update public.profiles set onboarding_completed_at = now()
        where user_id = (select id from auth.users where email = $1)`,
      [email],
    ),
  );
  return email;
}

async function storedName(email: string): Promise<string | null> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ display_name: string | null }>(
      `select p.display_name from public.profiles p join auth.users u on u.id = p.user_id where u.email = $1`,
      [email],
    );
    return rows[0]?.display_name ?? null;
  });
}

async function signOutEvents(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ props: Record<string, unknown> }>(
      `select e.props from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name = 'sign_out'`,
      [email],
    );
    return rows.map((r) => r.props);
  });
}

async function axeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

test.describe("Settings", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("My Taste pushes Settings; a name change saves on blur and shows on My Taste (AC-05-23)", async ({ page }) => {
    const email = await newUser(page);
    await page.goto("/my-taste");
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    for (const row of ["Account", "Privacy", "Start over", "Delete account"]) {
      await expect(page.getByText(row, { exact: true })).toBeVisible();
    }
    expect(await axeViolations(page)).toEqual([]);

    const name = page.getByRole("textbox", { name: "Name" });
    await name.fill("  Testa ");
    await name.blur();
    await expect(page.locator("[data-toast]")).toHaveText("Saved.");
    await expect.poll(() => storedName(email)).toBe("Testa");

    await page.getByRole("link", { name: /My Taste/ }).click();
    await expect(page).toHaveURL(/\/my-taste$/);
    await expect(page.getByRole("button", { name: /Share your taste/ }).getByText("Testa")).toBeVisible();
  });

  test("Account shows the email and method; Sign out logs sign_out and clears the browser (AC-09-06)", async ({
    page,
    context,
  }) => {
    const email = await newUser(page);
    // My Taste keeps a copy of the card in this browser (AC-05-25); sign-out must remove it.
    await page.goto("/my-taste");
    await expect(page.getByRole("heading", { level: 1, name: "My Taste" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.length)).toBeGreaterThan(0);
    await page.evaluate(async () => {
      sessionStorage.setItem("fh:e2e", "1");
      await (await caches.open("fh-e2e")).put("/e2e", new Response("x"));
    });

    await page.goto("/settings");
    await page.getByRole("link", { name: /Account/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Account" })).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText("Email link")).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/welcome$/);

    const left = await page.evaluate(async () => ({
      local: localStorage.length,
      session: sessionStorage.length,
      caches: (await caches.keys()).length,
    }));
    expect(left).toEqual({ local: 0, session: 0, caches: 0 });
    const authCookies = (await context.cookies()).filter((c) => c.name.startsWith("sb-"));
    expect(authCookies).toEqual([]);
    expect(await signOutEvents(email)).toEqual([{}]);

    await page.goto("/my-taste");
    await expect(page).toHaveURL(/\/welcome$/);
  });
});
