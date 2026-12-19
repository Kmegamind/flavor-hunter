/**
 * Swaps on Today cards (issue #84; docs/features/02-today.md AC-02-20 to AC-02-22): swap and Back, a second chip
 * replacing the swap, and the Taste of home marker and toast when the guarantee moves segment.
 *
 * POST /api/today/picks is answered by the test with made-up picks (the local stack's catalog is empty), so swaps
 * are answered here too, except in the last test, which calls the real POST /api/swaps. The server side (eligible
 * dishes only, re-check on every read, guarantee, events) is covered by src/server/swaps/swaps.test.ts.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-swaps.flavor-hunter.test";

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

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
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

const CHIPS = [
  { kind: "spicier", label: "Spicier" },
  { kind: "lighter", label: "Lighter" },
];

/** A made-up pick as POST /api/today/picks answers it; slots 1 and 4 are Taste of home picks (JP). */
function pick(slot: number, name: string, home = false, swaps: unknown = CHIPS) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: home ? "taste_of_home" : null,
    isHomePick: home,
    dietaryRules: ["dairy_free"],
    notes: [],
    dish: {
      dishId: `e2e-swap-${slot}-${name.toLowerCase().replace(/\W+/g, "-")}`,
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
    ...(swaps ? { swaps } : {}),
  };
}

const SESSION = randomUUID();
const PICKS = [
  pick(1, "Home noodles", true),
  pick(2, "Dish two"),
  pick(3, "Dish three", false, null),
  pick(4, "Home soup", true),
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
const card = (page: Page, name: string) => cards(page).filter({ has: page.getByRole("heading", { name }) });
const toast = (page: Page) => page.locator("[data-toast]");

/** Answers POST /api/swaps with the given dish per kind and /api/swaps/revert with the original; records the bodies. */
async function fakeSwaps(page: Page, byKind: Record<string, ReturnType<typeof pick>>, toastText: string | null = null) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  let n = 0;
  await page.route("**/api/swaps", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    sent.push({ url: "/api/swaps", body });
    n += 1;
    await route.fulfill({
      json: { swapId: randomUUID(), kind: body.kind, pick: byKind[body.kind as string], toast: n === 1 ? toastText : null },
    });
  });
  await page.route("**/api/swaps/revert", async (route) => {
    sent.push({ url: "/api/swaps/revert", body: route.request().postDataJSON() as Record<string, unknown> });
    const { swaps, ...original } = PICKS[1];
    void swaps;
    await route.fulfill({ json: { pick: original } });
  });
  return sent;
}

test.describe("Swaps on Today cards", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("a card shows its swap chips; a card without any shows none (AC-02-20)", async ({ page }) => {
    await newUser(page);
    await showPicks(page);
    const chips = card(page, "Dish two").getByRole("group", { name: "Swap for something" }).getByRole("button");
    await expect(chips).toHaveText(["Spicier", "Lighter"]);
    await expect(card(page, "Dish three").getByText("Swap for something")).toHaveCount(0);
  });

  test("swap and back: Swapped: {kind} and Back to {original}; diet tags stay (AC-02-21)", async ({ page }) => {
    await newUser(page);
    const sent = await fakeSwaps(page, { spicier: pick(2, "Hot dish", false, null) });
    await showPicks(page);

    await card(page, "Dish two").getByRole("button", { name: "Spicier" }).click();
    const swapped = card(page, "Hot dish");
    await expect(swapped).toBeVisible();
    await expect(swapped.getByText("Swapped: spicier")).toBeVisible();
    await expect(swapped.getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText(["No dairy"]);
    await expect(swapped.getByRole("button", { name: "Back to Dish two" })).toBeFocused();
    expect(sent[0]).toEqual({
      url: "/api/swaps",
      body: { sessionId: SESSION, slot: 2, dishId: PICKS[1].dish.dishId, kind: "spicier" },
    });

    await swapped.getByRole("button", { name: "Back to Dish two" }).click();
    await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Dish two", "Dish three"]);
    await expect(card(page, "Dish two").getByText("Swap for something")).toBeVisible();
    await expect(card(page, "Dish two").getByRole("button", { name: "Spicier" })).toBeVisible();
    expect(sent[1].url).toBe("/api/swaps/revert");
  });

  test("a second chip replaces the swap, one level deep from the original (AC-02-21)", async ({ page }) => {
    await newUser(page);
    const sent = await fakeSwaps(page, {
      spicier: pick(2, "Hot dish", false, null),
      lighter: pick(2, "Light dish", false, null),
    });
    await showPicks(page);

    await card(page, "Dish two").getByRole("button", { name: "Spicier" }).click();
    await card(page, "Hot dish").getByRole("button", { name: "Lighter" }).click();
    const swapped = card(page, "Light dish");
    await expect(swapped.getByText("Swapped: lighter")).toBeVisible();
    await expect(swapped.getByRole("button", { name: "Back to Dish two" })).toBeVisible();
    expect(sent.map((s) => s.body.dishId)).toEqual([PICKS[1].dish.dishId, PICKS[1].dish.dishId]);
    await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Light dish", "Dish three"]);
  });

  test("when a swap moves the Taste of home pick to Eat out, the marker moves and a toast says so (AC-02-22)", async ({
    page,
  }) => {
    await newUser(page);
    await fakeSwaps(page, { spicier: pick(1, "Hot dish", false, null) }, "Your taste of home pick is now in Eat out.");
    await showPicks(page);
    const eatOut = page.getByRole("radiogroup", { name: "Cook at home or eat out" }).getByRole("radio", { name: /^Eat out/ });
    await expect(eatOut).not.toHaveAccessibleName(/has your taste of home pick/);

    await card(page, "Home noodles").getByRole("button", { name: "Spicier" }).click();
    await expect(toast(page)).toContainText("Your taste of home pick is now in Eat out.");
    await expect(eatOut).toHaveAccessibleName("Eat out, has your taste of home pick");
  });

  test("the real endpoint refuses a swap that is not available and the card says so", async ({ page }) => {
    await newUser(page);
    await showPicks(page);
    // Unmocked: the session is not stored (the picks were made up), so the server answers 409.
    await card(page, "Dish two").getByRole("button", { name: "Spicier" }).click();
    await expect(toast(page)).toContainText("That swap isn't available anymore.");
    await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Dish two", "Dish three"]);
  });

  test.describe("light and dark", () => {
    // Reference screenshots are 390 x 844 at 1x (DESIGN 10).
    test.use({ deviceScaleFactor: 1 });

    for (const colorScheme of ["light", "dark"] as const) {
      test(`${colorScheme}: chips and the swapped card; no axe violations`, async ({ page }, testInfo) => {
        await newUser(page);
        await page.emulateMedia({ colorScheme });
        await fakeSwaps(page, { spicier: pick(1, "Hot dish", false, null) }, "Your taste of home pick is now in Eat out.");
        await showPicks(page);
        const shoot = async (name: string, target = card(page, "Home noodles")) => {
          await target.scrollIntoViewIfNeeded();
          const shot = await page.screenshot({ path: testInfo.outputPath(`${name}-${colorScheme}.png`) });
          await testInfo.attach(`${name}-${colorScheme}`, { body: shot, contentType: "image/png" });
        };
        const axe = async () => {
          const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
          expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
        };
        await page.waitForTimeout(400); // let the cards finish fading in
        await axe();
        await card(page, "Home noodles").getByRole("group", { name: "Swap for something" }).scrollIntoViewIfNeeded();
        await shoot("today-swap-chips");
        await card(page, "Home noodles").getByRole("button", { name: "Spicier" }).click();
        await expect(toast(page)).toBeVisible();
        await page.waitForTimeout(400);
        await axe();
        await card(page, "Hot dish").getByText("Swapped: spicier").scrollIntoViewIfNeeded();
        await shoot("today-swapped", card(page, "Hot dish").getByText("Swapped: spicier"));
      });
    }
  });
});
