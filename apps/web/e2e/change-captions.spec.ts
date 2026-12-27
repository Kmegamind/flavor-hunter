/**
 * In-card change captions (issue #227; docs/features/02-today.md AC-02-26, AC-02-27, AC-02-36; 04-feedback.md
 * AC-04-10, AC-04-11): menu -> Not for me -> the replacement card says "Replaced {old dish}" -> Undo -> the old dish
 * is back; Too spicy -> "Noted: too spicy" on the card. Light and dark screenshots and a Reduce Motion capture at
 * 390 x 844 (DESIGN 10).
 *
 * POST /api/today/picks, /api/signals and /api/signals/undo are answered by the test with made-up picks (the local
 * stack's catalog is empty); the undo answer carries `restored`, the old dish re-checked by the server (pinned in
 * .agent-handoff/swipe/tests.md; the server side is src/server/signals/card-signals.test.ts). The menu items come
 * from issue #251.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-captions.flavor-hunter.test";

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

/** Signs a new user in through the email link in Mailpit; returns the email. */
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

/** A made-up pick as POST /api/today/picks answers it; slot 1 is the Taste of home pick (JP). */
function pick(slot: number, name: string, home = false) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: home ? "taste_of_home" : null,
    isHomePick: home,
    dietaryRules: ["dairy_free"],
    notes: [],
    dish: {
      dishId: `e2e-cap-${slot}-${name.toLowerCase().replace(/\W+/g, "-")}`,
      name,
      variantLabel: null,
      countryCode: home ? "JP" : "XT",
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
  };
}

const SESSION = randomUUID();
const PICKS = [
  pick(1, "Home noodles", true),
  pick(2, "Dish two"),
  pick(3, "Dish three"),
  pick(4, "Dish four"),
  pick(5, "Dish five"),
  pick(6, "Dish six"),
];

async function showPicks(page: Page) {
  await page.route("**/api/today/picks", (route) =>
    route.fulfill({
      json: {
        sessionId: SESSION,
        hunger: "hungry",
        mode: "cook",
        isRefresh: false,
        picks: PICKS,
        home: { status: "guaranteed", note: null, slot: 1 },
        complete: true,
        partial: false,
        empty: false,
        engineVersion: "e2e",
        latencyMs: 5,
      },
    }),
  );
  // A weekday before 19:00, so Cook at home is the default segment whatever the real date (AC-02-09).
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(cards(page)).toHaveCount(3);
}

const cards = (page: Page) => page.getByRole("article");
const toast = (page: Page) => page.locator("[data-toast]");

async function choose(page: Page, dish: string, action: string) {
  await page.getByRole("button", { name: `More for ${dish}` }).click();
  await page.getByRole("menuitem", { name: action }).click();
}


test.describe("Today change captions", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1, viewport: { width: 390, height: 844 } });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Not for me: the replacement says Replaced {old dish}; Undo there brings the old dish back (AC-02-36, AC-02-27)", async ({
    page,
  }, testInfo) => {
    await newUser(page);
    const replacement = pick(2, "Other dish");
    const undoBodies: Record<string, unknown>[] = [];
    await page.route("**/api/signals", (route) => route.fulfill({ json: { signalId: "e2e-signal", replacement } }));
    await page.route("**/api/signals/undo", async (route) => {
      undoBodies.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { signalId: "e2e-signal", restored: PICKS[1] } });
    });
    await showPicks(page);

    await choose(page, "Dish two", "Not for me");
    await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Other dish", "Dish three"]);
    const card = cards(page).nth(1);
    await expect(card.getByText("Replaced Dish two")).toBeVisible();
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.");
    const light = await page.screenshot({ path: testInfo.outputPath("caption-replaced-light.png") });
    await testInfo.attach("caption-replaced-light", { body: light, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await page.screenshot({ path: testInfo.outputPath("caption-replaced-dark.png") });
    await testInfo.attach("caption-replaced-dark", { body: dark, contentType: "image/png" });

    await card.getByRole("button", { name: "Undo" }).click();
    await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Dish two", "Dish three"]);
    await expect(page.getByText("Replaced Dish two")).toHaveCount(0);
    expect(undoBodies).toHaveLength(1);
    expect(undoBodies[0]).toMatchObject({ signalId: "e2e-signal" });
  });

  test("[safety] Undo never brings back a dish the server's re-check refuses (AC-02-36)", async ({ page }) => {
    await newUser(page);
    await page.route("**/api/signals", (route) => route.fulfill({ json: { signalId: "e2e-signal", replacement: pick(2, "Other dish") } }));
    await page.route("**/api/signals/undo", (route) => route.fulfill({ json: { signalId: "e2e-signal", restored: null } }));
    await showPicks(page);
    await choose(page, "Dish two", "Not for me");
    await expect(cards(page).nth(1).getByText("Replaced Dish two")).toBeVisible();
    await cards(page).nth(1).getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Replaced Dish two")).toHaveCount(0);
    await expect(cards(page).getByRole("heading", { name: "Dish two" })).toHaveCount(0);
  });

  test("Too spicy: the card stays and says Noted: too spicy (AC-02-36, AC-04-10); Reduce Motion capture", async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await newUser(page);
    await page.route("**/api/signals", (route) => route.fulfill({ json: { signalId: "e2e-signal" } }));
    await page.route("**/api/signals/undo", (route) => route.fulfill({ json: { signalId: "e2e-signal" } }));
    await showPicks(page);
    await choose(page, "Dish two", "Too spicy");
    await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Dish two", "Dish three"]);
    const card = cards(page).nth(1);
    await expect(card.getByText("Noted: too spicy", { exact: true })).toBeVisible({ timeout: 100 });
    await expect(toast(page)).toContainText("Noted: too spicy.");
    // AC-02-36: the toast is exactly "Noted: {chip}." (review-design finding 9).
    await expect(toast(page)).not.toContainText("keep the heat lower");
    const shot = await page.screenshot({ path: testInfo.outputPath("caption-noted-reduce-motion-light.png") });
    await testInfo.attach("caption-noted-reduce-motion-light", { body: shot, contentType: "image/png" });
    await card.getByRole("button", { name: "Undo" }).click();
    await expect(card.getByText("Noted: too spicy", { exact: true })).toHaveCount(0);
  });
});
