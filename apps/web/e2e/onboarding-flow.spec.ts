/**
 * Onboarding flow (issue #54, feature 01): step 1 of 5 with a progress bar and no tab bar (AC-01-01), Back keeps the
 * answers (AC-01-02), resume at the same step after a reload and from another browser (AC-01-03), and a finished
 * user goes to Today (AC-01-04). The step bodies are stubs until #55-#57; this spec drives the shell with the
 * step-1 first-name field and "Skip for now" (step 1 needs a place for Continue, #55), and saves three favourites
 * directly for step 2 (issue #56).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`): each test
 * signs a new user in through the email link in Mailpit, as e2e/auth.spec.ts does. Without a stack the tests are
 * skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";
import { finishOnboardingStack } from "./helpers/onboarding-stack";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-onboarding.flavor-hunter.test";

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

/** Signs `email` in through the email link in Mailpit. */
async function signIn(page: Page, email: string): Promise<void> {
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
}

async function newUser(page: Page): Promise<string> {
  const email = `e2e-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;
  createdEmails.push(email);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/onboarding$/);
  return email;
}

async function profileOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query(
      `select p.display_name, p.onboarding_step, p.onboarding_completed_at is not null as completed
         from public.profiles p join auth.users u on u.id = p.user_id where u.email = $1`,
      [email],
    );
    return rows[0];
  });
}

async function eventsOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ event_name: string; props: Record<string, unknown> }>(
      `select e.event_name, e.props from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name like 'onboarding_%' order by e.server_ts`,
      [email],
    );
    return rows;
  });
}

const progress = (page: Page) => page.getByRole("progressbar");
const firstName = (page: Page) => page.getByRole("textbox", { name: "First name (optional)" });

test.describe("onboarding flow", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("starts at step 1 of 5 without a tab bar; Back keeps answers; resumes after a reload and on another device (AC-01-01..03; AC-01-01 revised 2026-12-23: 5 steps)", async ({
    page,
    browser,
  }) => {
    const email = await newUser(page);

    // AC-01-01
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 1 of 5");
    await expect(page.getByRole("heading", { level: 1, name: "Where's home?" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Tabs" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back" })).toHaveCount(0);

    await firstName(page).fill("Mei");
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 2 of 5");
    await expect(page.getByRole("heading", { level: 1, name: "Your top 3 dishes" })).toBeVisible();

    // AC-01-03: a reload resumes at step 2.
    await page.reload();
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 2 of 5");

    // AC-01-02: Back shows step 1 with the name kept, also after a reload (it was saved on the server).
    await page.getByRole("button", { name: "Back" }).click();
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 1 of 5");
    await expect(firstName(page)).toHaveValue("Mei");
    await expect.poll(async () => (await profileOf(email)).onboarding_step).toBe(1);
    await page.reload();
    await expect(firstName(page)).toHaveValue("Mei");

    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 2 of 5");
    // Step 2 needs three favourites (AC-01-15, #56; its own spec drives the search): save three, and stand in for
    // the route that reads their rows back (the local stack has no catalog).
    await withDb((db) =>
      db.query(
        `insert into public.user_favourites (user_id, position, dish_id)
         select u.id, p.position, p.dish_id from auth.users u,
                (values (1, 'E2E-1'), (2, 'E2E-2'), (3, 'E2E-3')) as p (position, dish_id)
          where u.email = $1`,
        [email],
      ),
    );
    await page.route("**/api/favourites/cards", async (route) => {
      const { favourites } = route.request().postDataJSON() as { favourites: { dishId: string }[] };
      const cards = favourites.map((f) => ({ favourite: f, name: f.dishId, variantLabel: null, place: null, tileHue: 0, words: [] }));
      await route.fulfill({ json: { cards } });
    });
    await page.reload();
    await expect(page.getByRole("list", { name: "Your dishes" }).getByRole("listitem")).toHaveCount(3);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeVisible();
    expect(await profileOf(email)).toEqual({ display_name: "Mei", onboarding_step: 3, completed: false });

    // AC-01-03: another device (a fresh browser) resumes at step 3 with the name kept.
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    // Supabase allows one link per address per second (auth.email.max_frequency = "1s" in supabase/config.jsonc).
    await otherPage.waitForTimeout(1_100);
    await signIn(otherPage, email);
    await expect(otherPage).toHaveURL(/\/onboarding$/);
    await expect(progress(otherPage)).toHaveAttribute("aria-label", "Step 3 of 5");
    await otherPage.getByRole("button", { name: "Back" }).click();
    await otherPage.getByRole("button", { name: "Back" }).click();
    await expect(firstName(otherPage)).toHaveValue("Mei");
    await other.close();

    // Events (feature 01 analytics): one onboarding_started for the whole onboarding, one row per saved step.
    const events = await eventsOf(email);
    expect(events.filter((e) => e.event_name === "onboarding_started")).toHaveLength(1);
    expect(
      events.filter((e) => e.event_name === "onboarding_step_completed").map((e) => [e.props.step, e.props.skipped]),
    ).toEqual([
      [1, true],
      [1, true],
      [2, false],
    ]);
    for (const e of events) expect(JSON.stringify(e.props)).not.toContain("Mei");
  });

  test("Build my taste, then Show my picks, finishes onboarding; a finished user goes to Today and never sees it again (AC-01-04)", async ({
    page,
  }) => {
    const email = await newUser(page);
    // Jump to step 4 (the step bodies are stubs; their own specs cover them).
    await withDb((db) =>
      db.query(
        `update public.profiles set onboarding_step = 4
          where user_id = (select id from auth.users where email = $1)`,
        [email],
      ),
    );
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 4 of 5");
    await expect(progress(page)).toHaveAttribute("aria-valuenow", "80"); // AC-01-01 (revised 2026-12-23): 20/40/60/80 %
    await page.getByRole("button", { name: "Build my taste" }).click();
    // Step 5, the 10-card stack, then its recap's Done opens the reveal (AC-01-24, AC-01-25, issue #330);
    // "Show my picks" finishes onboarding and lands on Today.
    await finishOnboardingStack(page);
    await page.getByRole("button", { name: "Show my picks" }).click();
    await expect(page).toHaveURL(/\/today$/);

    expect((await profileOf(email)).completed).toBe(true);
    // Step 4 saved the defaults: Medium (2) and A little (1) (AC-01-20).
    const heat = await withDb(async (db) => {
      const { rows } = await db.query(
        `select h.level, h.numbing from public.user_heat h join auth.users u on u.id = h.user_id where u.email = $1`,
        [email],
      );
      return rows;
    });
    expect(heat).toEqual([{ level: 2, numbing: 1 }]);

    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/today$/);
  });
});
