/**
 * My Taste (issue #87, feature 05): the identity card's level caption, counts, tags and progress (AC-05-01), the exact
 * share text with no personal data (AC-05-04, AC-09-10), the tab badge cleared on open (AC-05-24) and the card in
 * dark mode with semantic colours (AC-05-26), with light and dark screenshots (DESIGN 10).
 *
 * The user's profile, home, profile snapshot and meals are written straight to the local stack. The stack's catalog
 * is empty, so the two meals count as dishes but not as places (AC-06-11): Level 1, 2 more places to Taster.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { snapshot } from "../src/engine/bands/test-fixtures";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-my-taste.flavor-hunter.test";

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

/** A finished onboarding with a name, one home (a made-up place with no flag), a snapshot with two strong layer-1 dimensions, no answered dishes and two meals. */
async function seedUser(email: string): Promise<string> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>("select id from auth.users where email = $1", [email]);
    const userId = rows[0].id;
    await db.query(
      `update public.profiles set display_name = 'Maya', onboarding_completed_at = now(), my_taste_badge = true
        where user_id = $1`,
      [userId],
    );
    await db.query("insert into public.user_homes (user_id, place_code, position) values ($1, 'XT', 1)", [userId]);
    const snap = snapshot({ sour_ferment: { sweetSpot: 0.95 }, allium_pungent: { sweetSpot: 0.9 } });
    await db.query(
      `insert into public.taste_profile_snapshots (user_id, engine_version, trigger, snapshot)
       values ($1, $2, 'onboarding', $3)`,
      [userId, snap.engineVersion, JSON.stringify(snap)],
    );
    await db.query(
      `insert into public.meal_logs (user_id, dish_id, source) values ($1, 'E2E-MT-1', 'today'), ($1, 'E2E-MT-2', 'today')`,
      [userId],
    );
    return userId;
  });
}

// AC-05-04 (revised 2026-12-23): no tag has enough evidence (no answered dishes), so the text has no tag part.
const SHARE_TEXT = "Level 1 · Homebody on Flavor Hunter.";

test.describe("My Taste screen", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  // Reference screenshots are 390 x 844 at 1x (DESIGN 10).
  test.use({ deviceScaleFactor: 1 });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("identity card, badge cleared on open, exact share text, light and dark (AC-05-01, -04, -24, -26)", async ({
    page,
  }, testInfo) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: ShareData[] };
      w.__shared = [];
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async (data: ShareData) => {
          w.__shared.push(data);
        },
      });
    });
    const email = await newUser(page);
    const userId = await seedUser(email);

    // The badge is on in the shell; tapping the tab opens My Taste and clears it (AC-05-24).
    await page.goto("/today");
    const tabs = page.getByRole("navigation", { name: "Tabs" });
    await expect(tabs.getByRole("link", { name: "My Taste, new" })).toBeVisible();
    await tabs.getByRole("link", { name: "My Taste, new" }).click();
    await expect(page).toHaveURL(/\/my-taste$/);
    await expect(page.getByTestId("tab-badge")).toHaveCount(0);

    // AC-05-01: level caption, name, tags, counts from stamps, home, progress caption.
    const card = page.getByRole("button", { name: /Share your taste/ });
    await expect(card.getByText("Level 1 · Homebody")).toBeVisible();
    await expect(card.getByText("Maya")).toBeVisible();
    // Tags come from answered dishes (AC-05-28); this user answered none, so the card shows no tag. The strong layer-1
    // snapshot must not turn into a person label (AC-05-02 retired, AC-05-29: no layer-1 dimension shows).
    await expect(card.getByText("Pickle & tang")).toHaveCount(0);
    await expect(card.getByText("Garlic first")).toHaveCount(0);
    expect(SHARE_TEXT).not.toMatch(/^My taste:/);
    await expect(card.getByText("2 dishes · 0 places")).toBeVisible();
    await expect(card.getByText(/Home:/)).toContainText("Testland, North");
    await expect(card.getByText("2 more places to Taster")).toBeVisible();
    await expect(card.getByRole("progressbar")).toBeVisible();

    // The stored badge was cleared and my_taste_opened logged with had_badge.
    await expect
      .poll(() =>
        withDb(async (db) => {
          const p = await db.query("select my_taste_badge from public.profiles where user_id = $1", [userId]);
          const e = await db.query(
            "select props from public.app_events where user_id = $1 and event_name = 'my_taste_opened'",
            [userId],
          );
          return { badge: p.rows[0].my_taste_badge, props: e.rows.map((r) => r.props) };
        }),
      )
      .toEqual({ badge: false, props: [{ had_badge: true }] });

    await page.reload();
    await expect(page.getByTestId("tab-badge")).toHaveCount(0);

    // AC-05-04, AC-09-10: the exact text, with no email or user id; identity_shared is logged.
    await card.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __shared: ShareData[] }).__shared)).toHaveLength(1);
    const shared = await page.evaluate(() => (window as unknown as { __shared: ShareData[] }).__shared[0]);
    expect(shared.text).toBe(SHARE_TEXT);
    expect(JSON.stringify(shared)).not.toContain(email);
    expect(JSON.stringify(shared)).not.toContain(userId);
    await expect
      .poll(() =>
        withDb(async (db) =>
          (
            await db.query(
              "select count(*)::int as n from public.app_events where user_id = $1 and event_name = 'identity_shared'",
              [userId],
            )
          ).rows[0].n,
        ),
      )
      .toBe(1);

    const light = await page.screenshot({ path: testInfo.outputPath("my-taste-light.png") });
    await testInfo.attach("my-taste-light", { body: light, contentType: "image/png" });

    // AC-05-26 + DESIGN 4.2.1 C3: the identity card is deep Ube in both themes (tint-block card, on-tint-block text).
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await card.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(91, 58, 140)");
    expect(await card.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(255, 255, 255)");
    const dark = await page.screenshot({ path: testInfo.outputPath("my-taste-dark.png") });
    await testInfo.attach("my-taste-dark", { body: dark, contentType: "image/png" });
  });
  test("the retired All flavors screen is gone: /my-taste/flavors redirects to My Taste with no band row and no all_flavors_opened; bands-help answers 404 (AC-05-29, DESIGN 5.13, 6.9)", async ({
    page,
  }) => {
    // Round 3, design review blocking 1. The user has a profile snapshot, so the old screen would draw band rows.
    const email = await newUser(page);
    const userId = await seedUser(email);

    await page.goto("/my-taste/flavors");
    await expect(page).toHaveURL(/\/my-taste$/);
    await expect(page.getByRole("heading", { level: 1, name: "All flavors" })).toHaveCount(0);
    await expect(page.locator("[data-testid='band'], [data-testid='sweet-spot'], [data-testid='band-previous']")).toHaveCount(0);
    await expect(page.getByText(/sweet spot|comfort zone/i)).toHaveCount(0);

    const help = await page.request.post("/api/my-taste/bands-help");
    expect(help.status()).toBe(404);

    const events = await withDb(async (db) =>
      (
        await db.query(
          "select event_name from public.app_events where user_id = $1 and event_name in ('all_flavors_opened', 'bands_help_opened')",
          [userId],
        )
      ).rows,
    );
    expect(events).toEqual([]);
  });
});
