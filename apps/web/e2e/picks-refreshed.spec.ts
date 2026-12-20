/**
 * Picks Refreshed (issue #82; docs/features/03-swipe.md AC-03-17 to AC-03-19; DESIGN 6.6, option A).
 *
 * Sheet tests run on the dev-only /dev/swipe page (the real Swipe screen, made-up cards, an in-memory Swipe API whose
 * last card answers with two change lines and the Heat band moving; `?state=steady-refresh` answers steady): the sheet
 * opens within 1.5 s of the last card with nothing in between, the one band animation (none under Reduce Motion),
 * the buttons and dismissing, light and dark screenshots and axe.
 *
 * Stack tests run the real flow on the local Supabase stack (the catalog dishes e2e/global-setup.ts seeds): ten
 * swipes on /swipe apply the batch, the sheet shows within 1.5 s, the My Taste tab shows its dot (and still does after
 * a reload, from profiles.my_taste_badge), `picks_refreshed_shown` and `picks_refreshed_choice` are logged, "Keep
 * swiping" starts batch 2 and "See new picks" opens Today loading picks. Without a stack those are skipped, unless
 * FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** AC-03-17: the moment shows within 1.5 s of the last action. */
const WITHIN_MS = 1500;

const sheet = (page: Page) => page.getByRole("dialog", { name: "Picks refreshed" });
const log = (page: Page) => page.getByTestId("swipe-log").getByRole("listitem");
const heatBand = (page: Page) => sheet(page).getByRole("img", { name: /^Heat:/ }).getByTestId("band");

/** The band's left edge as a share of its track, in whole percent. */
const bandLeft = (page: Page) =>
  heatBand(page).evaluate((el) => {
    const track = el.parentElement!.getBoundingClientRect();
    return Math.round(((el.getBoundingClientRect().left - track.left) / track.width) * 100);
  });

/** Opens /dev/swipe, swipes all but the last card, and returns a function that swipes the last one and times it. */
async function toLastCard(page: Page, state?: string) {
  await page.goto(state ? `/dev/swipe?state=${state}` : "/dev/swipe");
  await expect(page.getByTestId("swipe-log")).toHaveAttribute("data-scenario", state ?? "");
  for (let i = 1; i < 4; i += 1) {
    await page.getByRole("button", { name: "Want to try" }).click();
    await expect(log(page)).toHaveCount(i);
  }
  return async () => {
    // Anything that shows between the last card and the sheet (an "updating" step) is recorded here.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { __between: string[] }).__between = seen;
      const observer = new MutationObserver(() => {
        if (document.querySelector('[role="dialog"]')) return observer.disconnect();
        const busy = document.querySelector('[aria-busy="true"]');
        if (busy) seen.push(busy.outerHTML.slice(0, 80));
        if (/updating|calculating/i.test(document.body.innerText)) seen.push("updating text");
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    const start = Date.now();
    await page.getByRole("button", { name: "Want to try" }).click();
    await expect(sheet(page)).toBeVisible({ timeout: WITHIN_MS });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThanOrEqual(WITHIN_MS);
    expect(await page.evaluate(() => (window as unknown as { __between: string[] }).__between)).toEqual([]);
    return elapsed;
  };
}

test.describe("Picks Refreshed sheet (dev page)", () => {
  test.use({ deviceScaleFactor: 1 });

  test("opens within 1.5 s of the last card with the title, two change lines, one band and two buttons (AC-03-17, -18)", async ({
    page,
  }, testInfo) => {
    const last = await toLastCard(page);
    await last();
    const dialog = sheet(page);
    await expect(dialog).toHaveAttribute("data-detent", "large");
    // The visible title (the dialog's header title is for screen readers only).
    await expect(dialog.locator("p", { hasText: /^Picks refreshed$/ })).toBeVisible();
    await expect(dialog.getByText("Heat: you're fine with more heat than we thought.")).toBeVisible();
    await expect(dialog.getByText("You're warming up to sour.")).toBeVisible();
    await expect(dialog.getByRole("img")).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: "See new picks" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Keep swiping" })).toBeVisible();
    // Focus moves to the title; no numbers anywhere in the sheet (PRD rule 7).
    await expect(page.locator(":focus")).toHaveText("Picks refreshed");
    expect(await dialog.innerText()).not.toMatch(/\d/);

    await expect.poll(() => bandLeft(page)).toBe(45);
    const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    expect(results.violations).toEqual([]);
    const light = await page.screenshot({ path: testInfo.outputPath("picks-refreshed-light.png") });
    await testInfo.attach("picks-refreshed-light", { body: light, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "dark" });
    const darkResults = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    expect(darkResults.violations).toEqual([]);
    const dark = await page.screenshot({ path: testInfo.outputPath("picks-refreshed-dark.png") });
    await testInfo.attach("picks-refreshed-dark", { body: dark, contentType: "image/png" });
  });

  test("the steady line, with no band, when nothing changed (AC-03-18)", async ({ page }, testInfo) => {
    const last = await toLastCard(page, "steady-refresh");
    await last();
    await expect(sheet(page).getByText("Your taste is steady. Your picks are still a good fit.")).toBeVisible();
    await expect(sheet(page).getByRole("img")).toHaveCount(0);
    const shot = await page.screenshot({ path: testInfo.outputPath("picks-refreshed-steady-light.png") });
    await testInfo.attach("picks-refreshed-steady-light", { body: shot, contentType: "image/png" });
  });

  test("one band animation: the band slides from its old extent to its new one after the sheet settles", async ({
    page,
  }) => {
    const last = await toLastCard(page);
    await last();
    // Sample the band's left edge every frame until it rests.
    const lefts = await heatBand(page).evaluate(
      (el) =>
        new Promise<number[]>((resolve) => {
          const out: number[] = [];
          const started = performance.now();
          const step = () => {
            const track = el.parentElement!.getBoundingClientRect();
            out.push(Math.round(((el.getBoundingClientRect().left - track.left) / track.width) * 100));
            if (performance.now() - started < 1600) requestAnimationFrame(step);
            else resolve(out);
          };
          step();
        }),
    );
    expect(lefts.at(-1)).toBe(45);
    // It moved through positions in between (a slide, not a jump), once: never back.
    expect(lefts.some((l) => l > 25 && l < 45)).toBe(true);
    for (let i = 1; i < lefts.length; i += 1) expect(lefts[i]!).toBeGreaterThanOrEqual(lefts[i - 1]!);
    await expect(sheet(page).getByTestId("band-previous")).toBeVisible();
    const duration = await heatBand(page).evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(parseFloat(duration)).toBeGreaterThan(0.1);
  });

  test("under Reduce Motion nothing slides: the band is at its new extent, the old one as an outline", async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const last = await toLastCard(page);
    await last();
    const duration = await heatBand(page).evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(parseFloat(duration)).toBeLessThan(0.01);
    await expect.poll(() => bandLeft(page), { timeout: 200 }).toBe(45);
    await expect(sheet(page).getByTestId("band-previous")).toBeVisible();
    const shot = await page.screenshot({ path: testInfo.outputPath("picks-refreshed-reduce-motion-light.png") });
    await testInfo.attach("picks-refreshed-reduce-motion-light", { body: shot, contentType: "image/png" });
  });

  for (const [how, choice] of [
    ["Keep swiping", "keep_swiping"],
    ["Escape", "dismissed"],
  ] as const) {
    test(`${how} answers ${choice} and closes the sheet`, async ({ page }) => {
      const last = await toLastCard(page);
      await last();
      if (how === "Escape") await page.keyboard.press("Escape");
      else await sheet(page).getByRole("button", { name: how }).click();
      await expect(sheet(page)).toHaveCount(0);
      await expect(log(page).last()).toHaveText(`refreshed ${choice}`);
    });
  }

  test("See new picks answers see_new_picks and opens Today with picks loading", async ({ page }) => {
    const last = await toLastCard(page);
    await last();
    await sheet(page).getByRole("button", { name: "See new picks" }).click();
    // The event itself is checked on the local stack below. Signed out, Today sends the visitor to /welcome; either way the app left Swipe for Today.
    await page.waitForURL((url) => url.pathname !== "/dev/swipe");
    expect(new URL(page.url()).pathname).toMatch(/^\/(today|welcome)/);
  });
});

// --- The real flow on the local Supabase stack -----------------------------------------------------------------------

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-refreshed.flavor-hunter.test";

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

/** Signs a new user in through the email link in Mailpit and marks onboarding done; returns the user id. */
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
  return withDb(async (db) => {
    const userId = (await db.query("select id from auth.users where email = $1", [email])).rows[0].id as string;
    await db.query("update public.profiles set onboarding_completed_at = now() where user_id = $1", [userId]);
    // Heat "medium": the seeded dishes' heat is above the strictest default, which would hide them all.
    await db.query("insert into public.user_heat (user_id, level, numbing) values ($1, 2, 1)", [userId]);
    return userId;
  });
}

const events = (userId: string, name: string) =>
  withDb(
    async (db) =>
      (
        await db.query(
          "select props from public.app_events where user_id = $1 and event_name = $2 order by server_ts",
          [userId, name],
        )
      ).rows.map((r) => r.props as Record<string, unknown>),
  );

const topDish = (page: Page) => page.getByTestId("swipe-top-card").getAttribute("data-dish-name");

/** Swipes a whole batch with Want to try and returns how long the sheet took after the last card. */
async function swipeBatch(page: Page): Promise<number> {
  await page.goto("/swipe");
  const progress = page.getByRole("progressbar", { name: "Batch progress" });
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  const total = await progress.locator("[data-segment]").count();
  expect(total).toBe(10);
  for (let i = 1; i < total; i += 1) {
    await page.getByRole("button", { name: "Want to try" }).click();
    await expect(progress).toHaveAttribute("aria-valuenow", String(i));
  }
  const start = Date.now();
  await page.getByRole("button", { name: "Want to try" }).click();
  await expect(sheet(page)).toBeVisible({ timeout: WITHIN_MS });
  return Date.now() - start;
}

test.describe("Picks Refreshed on the local stack", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1 });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("card 10 applies the batch, the sheet shows within 1.5 s, the badge shows, Keep swiping starts batch 2 (AC-03-17 to -19)", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    const elapsed = await swipeBatch(page);
    expect(elapsed).toBeLessThanOrEqual(WITHIN_MS);
    const dialog = sheet(page);
    const lines = dialog.locator("p.text-body");
    expect(await lines.count()).toBeGreaterThanOrEqual(1);
    expect(await lines.count()).toBeLessThanOrEqual(2);
    expect(await dialog.innerText()).not.toMatch(/\d/);
    // Screenshot once the sheet has finished presenting at the large detent.
    await expect.poll(async () => Math.round((await dialog.boundingBox())!.y)).toBeLessThan(60);
    const shot = await page.screenshot({ path: testInfo.outputPath("picks-refreshed-stack-light.png") });
    await testInfo.attach("picks-refreshed-stack-light", { body: shot, contentType: "image/png" });

    // AC-03-19: the My Taste tab shows its dot at once.
    const badge = page.getByTestId("tab-badge");
    await expect(badge).toHaveCount(1);
    const shown = await events(userId, "picks_refreshed_shown");
    expect(shown).toHaveLength(1);
    expect(shown[0]).toEqual({
      batch_id: expect.any(String),
      n_changed_dims: expect.any(Number),
      steady: expect.any(Boolean),
    });
    const stored = await withDb(
      async (db) =>
        (await db.query("select my_taste_badge from public.profiles where user_id = $1", [userId])).rows[0].my_taste_badge,
    );
    expect(stored).toBe(true);
    const batches = await withDb(
      async (db) =>
        (await db.query("select count(*) filter (where completed_at is not null)::int as n from public.swipe_batches where user_id = $1", [userId]))
          .rows[0].n as number,
    );
    expect(batches).toBe(1);

    // Keep swiping: batch 2, none of batch 1's dishes on top, the badge still there.
    const firstBatch = await withDb(
      async (db) =>
        (await db.query("select dish_ids from public.swipe_batches where user_id = $1", [userId])).rows[0].dish_ids as string[],
    );
    await dialog.getByRole("button", { name: "Keep swiping" }).click();
    await expect(sheet(page)).toHaveCount(0);
    const progress = page.getByRole("progressbar", { name: "Batch progress" });
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    await expect(page.getByTestId("swipe-top-card")).toBeVisible();
    expect(await topDish(page)).toBeTruthy();
    await expect.poll(async () => (await events(userId, "picks_refreshed_choice")).map((p) => p.choice)).toEqual([
      "keep_swiping",
    ]);
    const second = await withDb(
      async (db) =>
        (await db.query("select dish_ids from public.swipe_batches where user_id = $1 and completed_at is null", [userId]))
          .rows[0]?.dish_ids as string[] | undefined,
    );
    expect(second?.length).toBeGreaterThan(0);
    expect(second!.some((d) => firstBatch.includes(d))).toBe(false);
    await page.reload();
    await expect(page.getByTestId("tab-badge")).toHaveCount(1);
  });

  test("See new picks opens Today with picks loading; opening My Taste clears the badge (AC-03-18, -19)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await swipeBatch(page);
    const picks = page.waitForRequest((r) => r.url().endsWith("/api/today/picks") && r.method() === "POST");
    await sheet(page).getByRole("button", { name: "See new picks" }).click();
    await page.waitForURL(/\/today/);
    await picks;
    await expect.poll(async () => (await events(userId, "picks_refreshed_choice")).map((p) => p.choice)).toEqual([
      "see_new_picks",
    ]);
    await expect(page.getByTestId("tab-badge")).toHaveCount(1);
    await page.getByRole("link", { name: /^My Taste/ }).click();
    await expect(page).toHaveURL(/\/my-taste$/);
    await expect(page.getByTestId("tab-badge")).toHaveCount(0);
  });
});
