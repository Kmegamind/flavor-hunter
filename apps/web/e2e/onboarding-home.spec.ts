/**
 * Onboarding step 1 "Where's home?" (issue #55, feature 01): "Korea" finds South Korea and rows show flag + name
 * (AC-01-05); the list uses the Passport names "Chinese Taipei" and "Hong Kong, China" (AC-01-06, AC-06-12); two
 * homes are kept, listed under Selected and removable (AC-01-07); without a place Continue is disabled and
 * "Skip for now" leads to step 2 with the no-home note (AC-01-09).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`); the places
 * come from e2e/global-setup.ts. Each test signs a new user in through the email link in Mailpit, as
 * e2e/onboarding-flow.spec.ts does. Without a stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-onboarding-home.flavor-hunter.test";
const NO_HOME_NOTE = "No home set, so we won't promise a taste of home. You can add one in My Taste.";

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

/** Signs a new user in through the email link in Mailpit; they land on onboarding step 1. */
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
  return email;
}

async function homesOf(email: string): Promise<string[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ place_code: string }>(
      `select h.place_code from public.user_homes h join auth.users u on u.id = h.user_id
        where u.email = $1 order by h.position`,
      [email],
    );
    return rows.map((r) => r.place_code);
  });
}

const progress = (page: Page) => page.getByRole("progressbar");
const places = (page: Page) => page.getByRole("list", { name: "Places" });
const selected = (page: Page) => page.getByRole("list", { name: "Selected" });
const searchBox = (page: Page) => page.getByRole("searchbox", { name: "Search places" });

test.describe("onboarding step 1: Where's home?", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("'Korea' finds South Korea; Passport names; two homes kept, removable, saved in order (AC-01-05..07)", async ({
    page,
  }) => {
    const email = await newUser(page);
    await expect(page.getByRole("heading", { level: 1, name: "Where's home?" })).toBeVisible();

    // AC-01-06, AC-06-12: the list shows the places table's names, each row flag + name.
    const taipei = places(page).getByRole("checkbox", { name: "Chinese Taipei" });
    await expect(taipei).toBeVisible();
    // DESIGN 5 place marks: the location icon, never the flag emoji.
    await expect(taipei).not.toContainText("\u{1F1F9}\u{1F1FC}");
    await expect(taipei.locator("svg")).toBeVisible();
    await expect(places(page).getByRole("checkbox", { name: "Hong Kong, China" })).toBeVisible();
    await expect(places(page).getByRole("checkbox", { name: "Taiwan" })).toHaveCount(0);

    // AC-01-05: an alternative name finds the place.
    await searchBox(page).fill("Korea");
    const korea = places(page).getByRole("checkbox", { name: "South Korea" });
    await expect(korea).toBeVisible();
    await expect(places(page).getByRole("checkbox", { name: "Chinese Taipei" })).toHaveCount(0);
    await korea.click();
    await expect(korea).toHaveAttribute("aria-checked", "true");

    // AC-01-07: a second home; both listed under Selected.
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(searchBox(page)).toHaveValue("");
    await places(page).getByRole("checkbox", { name: "Chinese Taipei" }).click();
    await places(page).getByRole("checkbox", { name: "Mexico" }).click();
    await expect(selected(page).getByRole("listitem")).toHaveText([/South Korea/, /Chinese Taipei/, /Mexico/]);
    await selected(page).getByRole("button", { name: "Remove Mexico" }).click();
    await expect(selected(page).getByRole("listitem")).toHaveText([/South Korea/, /Chinese Taipei/]);
    await expect(page.getByRole("button", { name: "Skip for now" })).toHaveCount(0);

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 2 of 4");
    await expect(page.getByText(NO_HOME_NOTE)).toHaveCount(0);
    expect(await homesOf(email)).toEqual(["KR", "TW"]);

    // Both homes come back after a reload and Back (resume, AC-01-03).
    await page.reload();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(selected(page).getByRole("listitem")).toHaveText([/South Korea/, /Chinese Taipei/]);
  });

  test("without a place Continue is disabled; Skip for now goes to step 2 with the note (AC-01-09)", async ({ page }) => {
    const email = await newUser(page);
    await expect(places(page).getByRole("checkbox", { name: "Japan" })).toBeVisible();

    const continueButton = page.getByRole("button", { name: "Continue" });
    await expect(continueButton).toHaveAttribute("aria-disabled", "true");
    await continueButton.click({ force: true }); // aria-disabled: the tap does nothing
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 1 of 4");

    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 2 of 4");
    await expect(page.getByRole("status").filter({ hasText: NO_HOME_NOTE })).toBeVisible();
    expect(await homesOf(email)).toEqual([]);
  });
});
