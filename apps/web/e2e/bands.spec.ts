/**
 * Comfort-zone bands (issue #88, feature 05): the six rows with words and no numbers (AC-05-05, -08), "Still
 * learning" after onboarding (AC-05-06, -12), "Changed" once after a refresh with the old extent kept and no motion
 * under Reduce Motion (AC-05-07), the explain sheet (AC-05-10) and the pushed All flavors screen listing only the
 * weighted dimensions (AC-05-11), with `bands_help_opened` and `all_flavors_opened` logged. Light and dark
 * screenshots (DESIGN 10).
 *
 * Profile snapshots are written straight to the local stack. Needs the local Supabase stack (CI; locally
 * `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { snapshot } from "../src/engine/bands/test-fixtures";
import type { FlavourDimension } from "../src/engine/types";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-bands.flavor-hunter.test";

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

/** Signs a new user in through the email link in Mailpit; returns the user id. */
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
  return withDb(async (db) => (await db.query("select id from auth.users where email = $1", [email])).rows[0].id);
}

// Eleven weighted dimensions; sour_ferment, hardness and elasticity carry no weight here (as if they failed).
const WEIGHTED: FlavourDimension[] = [
  "sweet",
  "salty",
  "sour_citrus",
  "umami",
  "richness",
  "chili_heat",
  "warm_earthy_spice",
  "herbaceous_green",
  "allium_pungent",
  "fracturability",
  "funky_ferment",
];

const SIX = ["chili_heat", "sour_citrus", "sweet", "umami", "richness", "funky_ferment"] as const;
const learning = Object.fromEntries(SIX.map((d) => [d, { uncertain: true, confidence: 0.1 }]));

async function seed(userId: string, snaps: { trigger: string; hoursAgo: number; snap: ReturnType<typeof snapshot> }[]) {
  await withDb(async (db) => {
    await db.query("update public.profiles set onboarding_completed_at = now() where user_id = $1", [userId]);
    for (const { trigger, hoursAgo, snap } of snaps) {
      await db.query(
        `insert into public.taste_profile_snapshots (user_id, engine_version, trigger, snapshot, created_at)
         values ($1, $2, $3, $4, now() - make_interval(hours => $5))`,
        [userId, snap.engineVersion, trigger, JSON.stringify(snap), hoursAgo],
      );
    }
  });
}

const eventCount = (userId: string, name: string) =>
  withDb(
    async (db) =>
      (
        await db.query("select count(*)::int as n from public.app_events where user_id = $1 and event_name = $2", [
          userId,
          name,
        ])
      ).rows[0].n as number,
  );

test.describe("Comfort-zone bands", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1 });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("six rows Still learning after onboarding, explain sheet, All flavors (AC-05-05, -06, -08 to -12)", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    await seed(userId, [{ trigger: "onboarding", hoursAgo: 1, snap: snapshot(learning, WEIGHTED) }]);

    await page.goto("/my-taste");
    const section = page.locator("section", { has: page.getByRole("heading", { name: "Your comfort zone" }) });
    const rows = section.getByRole("img");
    await expect(rows).toHaveCount(6);
    await expect(rows.first()).toHaveAccessibleName("Heat: you enjoy mild to hot, sweet spot is medium. Still learning.");
    for (const name of ["Heat", "Sour", "Sweet", "Umami", "Richness", "Funk"]) {
      await expect(section.getByText(name, { exact: true })).toBeVisible();
    }
    await expect(section.getByText("Still learning")).toHaveCount(6);
    await expect(section.getByText("Changed")).toHaveCount(0);
    // AC-05-05, AC-05-09: no numbers, nothing to grab or focus on the rows.
    for (const r of await rows.all()) {
      expect(await r.innerText()).not.toMatch(/\d/);
      expect(await r.locator("button, a, input, [tabindex]").count()).toBe(0);
    }

    const light = await page.screenshot({ path: testInfo.outputPath("bands-light.png"), fullPage: true });
    await testInfo.attach("bands-light", { body: light, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await page.screenshot({ path: testInfo.outputPath("bands-dark.png"), fullPage: true });
    await testInfo.attach("bands-dark", { body: dark, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "light" });

    // AC-05-10: the explain sheet, logged.
    await page.getByRole("button", { name: "What do these mean?" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText(
      "The shaded band is your comfort zone — dishes inside it are ones you're likely to enjoy. The dot is your sweet spot. To change it, tell us how dishes taste to you — tap Too spicy or Not for me on any pick.",
    );
    const sheetShot = await page.screenshot({ path: testInfo.outputPath("bands-help-light.png") });
    await testInfo.attach("bands-help-light", { body: sheetShot, contentType: "image/png" });
    await sheet.getByRole("button", { name: "Got it" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => eventCount(userId, "bands_help_opened")).toBe(1);

    // AC-05-11: every weighted dimension, in the same row style; the unweighted ones are absent.
    await section.getByRole("link", { name: "Show all flavors" }).click();
    await expect(page).toHaveURL(/\/my-taste\/flavors$/);
    await expect(page.getByRole("heading", { level: 1, name: "All flavors" })).toBeVisible();
    await expect(page.getByRole("img")).toHaveCount(WEIGHTED.length);
    for (const absent of ["Tang", "Bite", "Chew"]) await expect(page.getByText(absent, { exact: true })).toHaveCount(0);
    await expect.poll(() => eventCount(userId, "all_flavors_opened")).toBe(1);
    const all = await page.screenshot({ path: testInfo.outputPath("all-flavors-light.png"), fullPage: true });
    await testInfo.attach("all-flavors-light", { body: all, contentType: "image/png" });
  });

  test("Changed once after a refresh, old extent kept, jumps under Reduce Motion (AC-05-07)", async ({ page }, testInfo) => {
    const userId = await newUser(page);
    await seed(userId, [
      { trigger: "onboarding", hoursAgo: 2, snap: snapshot(learning, WEIGHTED) },
      {
        trigger: "swipe",
        hoursAgo: 1,
        snap: snapshot({ ...learning, chili_heat: { low: 0.4, high: 0.9, sweetSpot: 0.7, uncertain: false } }, WEIGHTED),
      },
    ]);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/my-taste");
    const heat = page.getByRole("img", { name: /^Heat:/ });
    await expect(heat).toHaveAccessibleName("Heat: you enjoy medium to hot, sweet spot is hot. Changed.");
    await expect(heat.getByText("Changed")).toBeVisible();
    await expect(heat.getByTestId("band-previous")).toBeVisible();
    // Reduce Motion: no slide; the band is at its new extent at once (40 % of the track from the left).
    const position = () =>
      heat.evaluate((el) => {
        const track = el.querySelector("[data-testid=band]")!.parentElement!.getBoundingClientRect();
        const band = el.querySelector("[data-testid=band]")!.getBoundingClientRect();
        return Math.round(((band.left - track.left) / track.width) * 100);
      });
    // The server draws the old extent; once the page is live the band moves without a slide.
    await expect.poll(position).toBe(40);
    const duration = await heat.getByTestId("band").evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(parseFloat(duration)).toBeLessThan(0.01);
    await expect(page.getByText("Changed")).toHaveCount(1);
    const shot = await page.screenshot({ path: testInfo.outputPath("bands-changed-light.png"), fullPage: true });
    await testInfo.attach("bands-changed-light", { body: shot, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await page.screenshot({ path: testInfo.outputPath("bands-changed-dark.png"), fullPage: true });
    await testInfo.attach("bands-changed-dark", { body: dark, contentType: "image/png" });

    // The visit after: no caption, no outline.
    await expect.poll(() => eventCount(userId, "my_taste_opened")).toBe(1);
    await page.reload();
    await expect(page.getByRole("img", { name: /^Heat:/ })).toHaveAccessibleName(
      "Heat: you enjoy medium to hot, sweet spot is hot.",
    );
    await expect(page.getByText("Changed")).toHaveCount(0);
    await expect(page.getByTestId("band-previous")).toHaveCount(0);
  });
});
