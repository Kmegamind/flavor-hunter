/**
 * App shell (issue #34, DESIGN 5.1): the three-tab bar (Today, Swipe, My Taste), its My Taste dot badge, and the
 * light and dark token themes that follow `prefers-color-scheme`.
 *
 * Tab screens need a signed-in user when Supabase is configured (src/server/auth/proxy-rules.ts). With the local
 * stack (CI; locally `eval "$(npm run -s db:env)"` first) each test signs in through the email link in Mailpit, as
 * e2e/auth.spec.ts does. Without any Supabase settings the request proxy lets every page through, so the shell
 * tests still run; the badge test needs the stack. FH_REQUIRE_SUPABASE_TESTS=1 (CI) makes a missing stack a failure.
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-shell.flavor-hunter.test";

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

/** Signs a new user in through the email link (local stack only) and returns the address; null without a stack. */
async function signIn(page: Page): Promise<string | null> {
  if (!hasStack) {
    expect(required, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(false);
    return null;
  }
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

test.afterAll(async () => {
  if (createdEmails.length === 0) return;
  await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
});

const tabs = (page: Page) => page.getByRole("navigation", { name: "Tabs" });

test.describe("tab bar", () => {
  test("shows Today, Swipe and My Taste and each tab opens its screen", async ({ page }) => {
    await signIn(page);
    await page.goto("/today");
    const bar = tabs(page);
    await expect(bar.getByRole("link")).toHaveText(["Today", "Swipe", "My Taste"]);
    await expect(bar.getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();

    for (const [name, url] of [
      ["Swipe", /\/swipe$/],
      ["My Taste", /\/my-taste$/],
      ["Today", /\/today$/],
    ] as const) {
      await bar.getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(url);
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(bar.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(bar.locator("[aria-current]")).toHaveCount(1);
    }
  });

  test("sits at the bottom with 44 px touch targets and stays clear of the content", async ({ page }) => {
    await signIn(page);
    await page.goto("/swipe");
    const bar = await tabs(page).boundingBox();
    const viewport = page.viewportSize()!;
    expect(bar).not.toBeNull();
    expect(Math.round(bar!.y + bar!.height)).toBe(viewport.height);
    expect(bar!.width).toBe(viewport.width);
    for (const link of await tabs(page).getByRole("link").all()) {
      const box = (await link.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
    // The page reserves room for the bar, so the last content can scroll above it.
    const padding = await page.getByRole("main").evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
    expect(padding).toBeGreaterThanOrEqual(49);
  });

  test("is not shown on the welcome screen", async ({ page }) => {
    await page.goto("/welcome");
    await expect(tabs(page)).toHaveCount(0);
  });
});

test.describe("My Taste badge (DESIGN 5.1, AC-05-24)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1 });

  test("shows a dot and adds ', new' to the tab's name when the badge flag is on", async ({ page }, testInfo) => {
    const email = await signIn(page);
    await page.goto("/today");
    await expect(tabs(page).getByRole("link", { name: "My Taste", exact: true })).toBeVisible();
    await expect(page.getByTestId("tab-badge")).toHaveCount(0);

    await withDb((db) =>
      db.query(
        `update public.profiles set my_taste_badge = true
          where user_id = (select id from auth.users where email = $1)`,
        [email],
      ),
    );
    await page.reload();
    await expect(tabs(page).getByRole("link", { name: "My Taste, new" })).toBeVisible();
    const dot = page.getByTestId("tab-badge");
    await expect(dot).toBeVisible();
    const box = (await dot.boundingBox())!;
    expect(Math.round(box.width)).toBe(8);
    expect(Math.round(box.height)).toBe(8);
    expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(180, 67, 108)"); // --color-accent (Hibiscus), light
    await page.screenshot({ path: testInfo.outputPath("today-badge-light.png") });
  });
});

// Token values from docs/design/token-map.json, as the browser reports them.
const THEMES = {
  light: { bg: "rgb(242, 242, 247)", bar: "rgba(249, 249, 249, 0.94)", tint: "rgb(91, 58, 140)", label: "rgb(0, 0, 0)" },
  dark: { bg: "rgb(0, 0, 0)", bar: "rgba(29, 29, 29, 0.94)", tint: "rgb(185, 162, 230)", label: "rgb(255, 255, 255)" },
} as const;

test.describe("themes follow prefers-color-scheme", () => {
  // Reference screenshots are 390 x 844 at 1x (DESIGN 10).
  test.use({ deviceScaleFactor: 1 });

  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme} mode uses the ${scheme} tokens (screenshot at 390 x 844)`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await signIn(page);
      await page.goto("/today");
      const want = THEMES[scheme];
      const style = (selector: string, prop: string) =>
        page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

      expect(await style("body", "background-color")).toBe(want.bg);
      expect(await style("body", "color")).toBe(want.label);
      expect(await style("nav[aria-label='Tabs']", "background-color")).toBe(want.bar);
      expect(await style("nav[aria-label='Tabs'] [aria-current='page']", "color")).toBe(want.tint);

      expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
      const shot = await page.screenshot({ path: testInfo.outputPath(`today-shell-${scheme}.png`) });
      await testInfo.attach(`today-shell-${scheme}`, { body: shot, contentType: "image/png" });
    });
  }
});
