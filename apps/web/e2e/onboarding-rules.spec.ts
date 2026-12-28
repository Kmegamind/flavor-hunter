/**
 * Onboarding steps 3 and 4 (issue #57, feature 01): the 13 rules in two groups and the Skip field (AC-01-17); exactly
 * the selected rules are stored and Vegan ticks nothing else (AC-01-18 [safety]); choosing none is valid; heat
 * defaults to Medium and numbing to A little, behind "Build my taste" (AC-01-20). Both steps have no axe violations.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`): each test
 * signs a new user in through the email link in Mailpit, as e2e/onboarding-flow.spec.ts does, and jumps to step 3.
 * Without a stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";
import { finishOnboardingStack, reachReveal } from "./helpers/onboarding-stack";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-onboarding-rules.flavor-hunter.test";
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

/** Signs a new user in through the email link in Mailpit and puts them on onboarding step 3. */
async function newUserOnStep3(page: Page): Promise<string> {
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

  // Steps 1-2 have their own specs; start this user on step 3.
  await withDb((db) =>
    db.query(
      `update public.profiles set onboarding_step = 3 where user_id = (select id from auth.users where email = $1)`,
      [email],
    ),
  );
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeVisible();
  return email;
}

async function storedRules(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query(
      `select r.* from public.user_rules r join auth.users u on u.id = r.user_id where u.email = $1`,
      [email],
    );
    if (rows.length === 0) return null;
    // Every boolean column is a rule; list the ones switched on.
    return Object.entries(rows[0] as Record<string, unknown>)
      .filter(([, v]) => v === true)
      .map(([k]) => k)
      .sort();
  });
}

async function storedSkips(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ term: string }>(
      `select s.term from public.user_skip_terms s join auth.users u on u.id = s.user_id where u.email = $1
        order by s.term`,
      [email],
    );
    return rows.map((r) => r.term);
  });
}

async function storedHeat(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query(
      `select h.level, h.numbing from public.user_heat h join auth.users u on u.id = h.user_id where u.email = $1`,
      [email],
    );
    return rows;
  });
}

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

const rule = (page: Page, name: string) => page.getByRole("checkbox", { name: new RegExp(`^${name}`) });

test.describe("onboarding rules and heat", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("none selected is valid; heat defaults to Medium and numbing to A little (AC-01-17, AC-01-20)", async ({
    page,
  }) => {
    const email = await newUserOnStep3(page);
    await expect(page.getByRole("checkbox")).toHaveCount(13);
    await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await expectNoAxeViolations(page);

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
    expect(await storedRules(email)).toEqual([]);
    expect(await storedSkips(email)).toEqual([]);

    await expect(page.getByRole("radio", { name: "Medium" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: "A little" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(2);
    await expectNoAxeViolations(page);

    await page.getByRole("button", { name: "Build my taste" }).click();
    // Step 5 and its recap, then the reveal (AC-01-24, AC-01-25, issue #330; e2e/onboarding-finish.spec.ts).
    await finishOnboardingStack(page);
    expect(await storedHeat(email)).toEqual([{ level: 2, numbing: 1 }]);
  });

  test("stores exactly the selected rules and skips; Vegan ticks neither Dairy nor Eggs (AC-01-18)", async ({
    page,
  }) => {
    const email = await newUserOnStep3(page);
    await rule(page, "Vegan").click();
    await rule(page, "Shellfish").click();
    await expect(rule(page, "Dairy")).toHaveAttribute("aria-checked", "false");
    await expect(rule(page, "Eggs")).toHaveAttribute("aria-checked", "false");

    const skip = page.getByRole("textbox", { name: "Skip ingredients" });
    await skip.fill("Cilantro");
    await skip.press("Enter");
    await expect(page.getByRole("button", { name: "Remove cilantro" })).toBeVisible();
    await skip.fill("olives");
    await expectNoAxeViolations(page);

    // "olives" is still in the field: leaving it for Continue keeps it as a skip.
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
    expect(await storedRules(email)).toEqual(["shellfish_free", "vegan"]);
    expect(await storedSkips(email)).toEqual(["cilantro", "olives"]);

    await page.getByRole("radio", { name: "Hot", exact: true }).click();
    await page.getByRole("radio", { name: "Bring the tingle" }).click();
    await page.getByRole("button", { name: "Build my taste" }).click();
    // Vegan + no shellfish may leave nothing eligible in the local catalog: then the reveal shows at once (#330).
    await reachReveal(page);
    expect(await storedHeat(email)).toEqual([{ level: 3, numbing: 2 }]);
  });
});
