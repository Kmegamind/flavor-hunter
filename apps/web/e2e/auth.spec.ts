/**
 * Sign-in (feature 09, issue #36) against the local Supabase stack (`npm run db:start`) and its mail catcher
 * (Mailpit, http://127.0.0.1:54324), never the real project. Google cannot run end to end locally; its redirect
 * logic is unit-tested in src/server/auth/.
 *
 * The email tests run when NEXT_PUBLIC_SUPABASE_URL points at a local stack (CI exports it; locally:
 * `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Otherwise they are skipped, unless
 * FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-auth.flavor-hunter.test";

function isLocal(url: string | undefined): boolean {
  try {
    return !!url && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}
const hasStack = isLocal(process.env.NEXT_PUBLIC_SUPABASE_URL) && isLocal(DB_URL);
const required = process.env.FH_REQUIRE_SUPABASE_TESTS === "1";

const EXPIRED = "That link has expired. Send a new one.";

async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

// Addresses this worker created. Tests run in parallel workers, so each removes only its own users.
const createdEmails: string[] = [];
function newEmail(): string {
  const email = `e2e-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;
  createdEmails.push(email);
  return email;
}

/** Fills the email screen and sends a link. */
async function requestLink(page: Page, email: string) {
  await page.goto("/welcome");
  await page.getByRole("link", { name: "Continue with email" }).click();
  await expect(page).toHaveURL(/\/welcome\/email$/);
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("button", { name: "Send link" }).click();
  await expect(page.getByText("Check your inbox for a sign-in link.")).toBeVisible();
}

/** The sign-in link from the newest email to `email` in Mailpit. */
async function linkFromMail(email: string): Promise<string> {
  let id: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
        const body = (await res.json()) as { messages?: { ID: string }[] };
        id = body.messages?.[0]?.ID;
        return id;
      },
      { message: `no email to ${email} in Mailpit`, timeout: 15_000 },
    )
    .toBeTruthy();
  const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as { Text: string; HTML: string };
  // Remove this address's mail, so the next link read for it is the new one.
  await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`, { method: "DELETE" });
  const match = /https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/.exec(msg.Text || msg.HTML);
  expect(match, "no sign-in link in the email").not.toBeNull();
  return match![0].replace(/&amp;/g, "&");
}

test.describe("welcome screen (AC-09-01)", () => {
  test("shows the app name, the promise and both sign-in buttons", async ({ page }) => {
    await page.goto("/welcome");
    await expect(page.getByRole("heading", { level: 1, name: "Flavor Hunter" })).toBeVisible();
    await expect(page.getByText("Find what to eat tonight, picked for you.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Continue with email" })).toBeVisible();
  });

  test("shows a plain message for a failed sign-in and only for known errors (AC-09-04)", async ({ page }) => {
    await page.goto("/welcome?error=expired");
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(EXPIRED);
    await page.goto("/welcome?error=%3Cb%3Ehi%3C%2Fb%3E");
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  });
});

test.describe("email sign-in form (AC-09-02)", () => {
  test("an invalid address shows an inline error and sends nothing", async ({ page }) => {
    await page.goto("/welcome/email");
    const field = page.getByRole("textbox", { name: "Email" });
    await field.fill("not-an-email");
    await page.getByRole("button", { name: "Send link" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("Enter a valid email address.");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("Check your inbox for a sign-in link.")).toHaveCount(0);
  });
});

test.describe("email link against the local stack", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    // The profiles rows go with the users (on delete cascade).
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("a new user opens the link and lands in onboarding; later sign-ins land on Today (AC-09-02, AC-09-03)", async ({
    page,
  }) => {
    const email = newEmail();
    await requestLink(page, email);
    await page.goto(await linkFromMail(email));
    await expect(page).toHaveURL(/\/onboarding$/);

    // The sign-up trigger created the profile row; onboarding is not finished.
    const profile = await withDb(async (db) => {
      const { rows } = await db.query(
        `select p.onboarding_completed_at from public.profiles p join auth.users u on u.id = p.user_id
          where u.email = $1`,
        [email],
      );
      return rows;
    });
    expect(profile).toEqual([{ onboarding_completed_at: null }]);

    // The callback logged sign_up_completed (feature 09 analytics) with the method and nothing personal.
    const events = await withDb(async (db) => {
      const { rows } = await db.query(
        `select e.event_name, e.props from public.app_events e join auth.users u on u.id = e.user_id
          where u.email = $1 and e.event_name in ('sign_up_completed', 'sign_in') order by e.server_ts`,
        [email],
      );
      return rows;
    });
    expect(events).toEqual([{ event_name: "sign_up_completed", props: { method: "email" } }]);

    // Signed in: the welcome screen sends the user on; signed-out pages are not shown again.
    await page.goto("/welcome");
    await expect(page).toHaveURL(/\/onboarding$/);

    // Finish onboarding (as feature 01 will), sign in again from a fresh browser: Today.
    await withDb((db) =>
      db.query(
        `update public.profiles set onboarding_completed_at = now()
          where user_id = (select id from auth.users where email = $1)`,
        [email],
      ),
    );
    await page.context().clearCookies();
    // Supabase allows one link per address per second (auth.email.max_frequency = "1s" in supabase/config.jsonc).
    await page.waitForTimeout(1_100);
    await page.goto("/today");
    await expect(page).toHaveURL(/\/welcome$/);
    await requestLink(page, email);
    await page.goto(await linkFromMail(email));
    await expect(page).toHaveURL(/\/today$/);
    const names = await withDb(async (db) => {
      const { rows } = await db.query<{ event_name: string }>(
        `select e.event_name from public.app_events e join auth.users u on u.id = e.user_id
          where u.email = $1 and e.event_name in ('sign_up_completed', 'sign_in') order by e.server_ts`,
        [email],
      );
      return rows.map((r) => r.event_name);
    });
    expect(names).toEqual(["sign_up_completed", "sign_in"]);
  });

  test("an expired link shows 'That link has expired. Send a new one.' and the user can retry (AC-09-02, AC-09-04)", async ({
    page,
  }) => {
    const email = newEmail();
    await requestLink(page, email);
    const link = await linkFromMail(email);

    // Age the link past the 1 hour expiry (otp_expiry = 3600 in supabase/config.jsonc).
    const { rowCount } = await withDb((db) =>
      db.query(
        `update auth.users
            set confirmation_sent_at = now() - interval '61 minutes',
                recovery_sent_at = now() - interval '61 minutes'
          where email = $1`,
        [email],
      ),
    );
    expect(rowCount).toBe(1);

    await page.goto(link);
    // Supabase also repeats the error in the URL fragment, which the browser keeps across redirects.
    await expect(page).toHaveURL(/\/welcome\?error=expired(#.*)?$/);
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(EXPIRED);
    await expect(page.getByRole("link", { name: "Continue with email" })).toBeVisible();
  });
});
