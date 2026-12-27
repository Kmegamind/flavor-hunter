/**
 * Picks Refreshed (issue #82; issues #249 and #231 part 2; docs/features/03-swipe.md AC-03-17 to AC-03-19; DESIGN 6.6,
 * 4.2.1 rule 2).
 *
 * Sheet tests run on the dev-only /dev/swipe page (the real Swipe screen, made-up cards, an in-memory Swipe API whose
 * last card opens the batch recap and whose Done answers with two change lines; `?state=steady-refresh` answers
 * steady): the sheet opens within 1.5 s of Done with nothing in between, the accent hero band, the detents, the
 * buttons and dismissing, light and dark screenshots and axe. The band row and its slide are retired (DESIGN 6.6
 * step 4, 2026-12-23).
 *
 * Stack tests run the real flow on the local Supabase stack (the catalog dishes e2e/global-setup.ts seeds): ten
 * swipes on /swipe end on the recap, Done applies the batch, the sheet shows within 1.5 s, the My Taste tab shows its
 * dot (and still does after a reload, from profiles.my_taste_badge), `picks_refreshed_shown` and
 * `picks_refreshed_choice` are logged, "Keep swiping" starts batch 2 and "See new picks" opens Today loading picks.
 * Without a stack those are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** AC-03-17: the moment shows within 1.5 s of Done. */
const WITHIN_MS = 1500;

const sheet = (page: Page) => page.getByRole("dialog", { name: "Picks refreshed" });
const log = (page: Page) => page.getByTestId("swipe-log").getByRole("listitem");
/** The accent hero band (pinned: `data-testid="refreshed-band"`, .agent-handoff/swipe/tests.md). */
const band = (page: Page) => sheet(page).getByTestId("refreshed-band");
const done = (page: Page) => page.getByRole("button", { name: "Done", exact: true });

/** Opens /dev/swipe, answers every card, waits for the recap, and returns a function that taps Done and times the sheet. */
async function toRecap(page: Page, state?: string) {
  await page.goto(state ? `/dev/swipe?state=${state}` : "/dev/swipe");
  await expect(page.getByTestId("swipe-log")).toHaveAttribute("data-scenario", state ?? "");
  for (let i = 1; i <= 4; i += 1) {
    await page.getByRole("button", { name: "Would order" }).click();
    await expect(log(page)).toHaveCount(i);
  }
  // AC-03-17, AC-03-33: the last card's action shows the recap, not the sheet.
  await expect(page.getByRole("heading", { level: 2, name: /Would order$/ })).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  return async () => {
    // Anything that shows between Done and the sheet (an "updating" step) is recorded here.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { __between: string[] }).__between = seen;
      const observer = new MutationObserver(() => {
        if (document.querySelector('[role="dialog"]')) return observer.disconnect();
        if (/updating|calculating/i.test(document.body.innerText)) seen.push("updating text");
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    const start = Date.now();
    await done(page).click();
    await expect(sheet(page)).toBeVisible({ timeout: WITHIN_MS });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThanOrEqual(WITHIN_MS);
    expect(await page.evaluate(() => (window as unknown as { __between: string[] }).__between)).toEqual([]);
    return elapsed;
  };
}

/** Waits until the sheet stops moving (two equal reads of its top edge). */
async function settle(page: Page) {
  let last = -1;
  await expect
    .poll(
      async () => {
        const y = Math.round((await sheet(page).boundingBox())?.y ?? -2);
        const same = y === last && y >= 0 && y < page.viewportSize()!.height;
        last = y;
        return same;
      },
      { timeout: 3000, intervals: [100] },
    )
    .toBe(true);
}

/** The band's height as a share of the viewport height, in whole percent, once the sheet has settled. */
async function bandShare(page: Page): Promise<number> {
  await expect.poll(async () => Math.round((await sheet(page).boundingBox())?.y ?? 9999), { timeout: 2000 }).toBeLessThan(
    page.viewportSize()!.height,
  );
  const box = (await band(page).boundingBox())!;
  return Math.round((box.height / page.viewportSize()!.height) * 100);
}

test.describe("Picks Refreshed sheet (dev page)", () => {
  test.use({ deviceScaleFactor: 1, viewport: { width: 390, height: 844 } });

  test("opens within 1.5 s of Done at the large detent: band, title, two change lines, two buttons (AC-03-17, -18)", async ({
    page,
  }, testInfo) => {
    const tap = await toRecap(page);
    await tap();
    const dialog = sheet(page);
    await expect(dialog).toHaveAttribute("data-detent", "large");
    await expect(band(page)).toBeVisible();
    await expect(band(page)).toHaveText("Picks refreshed");
    await expect(dialog.getByText("New in your taste profile: Sweet-savory sauce.")).toBeVisible();
    await expect(dialog.getByText("More like Oyakodon in your picks.")).toBeVisible();
    // The band row is retired: no band image in the sheet.
    await expect(dialog.getByTestId("band")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "See new picks" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Keep swiping" })).toBeVisible();
    await expect(band(page).getByRole("button")).toHaveCount(0);
    // Focus moves to the title; no numbers anywhere in the sheet (PRD rule 7).
    await expect(page.locator(":focus")).toHaveText("Picks refreshed");
    expect(await dialog.innerText()).not.toMatch(/\d/);
    // DESIGN 4.2.1 rule 2: about 35 % of the viewport at the large detent (issue #231: 30-40 %).
    const share = await bandShare(page);
    expect(share).toBeGreaterThanOrEqual(30);
    expect(share).toBeLessThanOrEqual(40);
    const fill = await band(page).evaluate((el) => getComputedStyle(el).backgroundColor);
    const accent = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--color-accent)";
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });
    expect(fill).toBe(accent);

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

  test("steady: the medium detent, the steady line, and a band that holds only the icon and the title (AC-03-18; DESIGN 6.6)", async ({
    page,
  }, testInfo) => {
    const tap = await toRecap(page, "steady-refresh");
    await tap();
    await expect(sheet(page)).toHaveAttribute("data-detent", "medium");
    await expect(sheet(page).getByText("Your taste is steady. Your picks are still a good fit.")).toBeVisible();
    await expect(band(page)).toHaveText("Picks refreshed");
    await expect(band(page).locator("svg")).toHaveCount(1);
    // About a third of the medium sheet.
    const sheetBox = (await sheet(page).boundingBox())!;
    const bandBox = (await band(page).boundingBox())!;
    const share = bandBox.height / sheetBox.height;
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.45);
    await expect(page.locator(":focus")).toHaveText("Picks refreshed");
    const shot = await page.screenshot({ path: testInfo.outputPath("picks-refreshed-steady-light.png") });
    await testInfo.attach("picks-refreshed-steady-light", { body: shot, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await page.screenshot({ path: testInfo.outputPath("picks-refreshed-steady-dark.png") });
    await testInfo.attach("picks-refreshed-steady-dark", { body: dark, contentType: "image/png" });
  });

  test("under Reduce Motion the sheet appears with no slide; the band is static", async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const tap = await toRecap(page);
    await tap();
    const duration = await band(page).evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(parseFloat(duration)).toBeLessThan(0.01);
    const shot = await page.screenshot({ path: testInfo.outputPath("picks-refreshed-reduce-motion-light.png") });
    await testInfo.attach("picks-refreshed-reduce-motion-light", { body: shot, contentType: "image/png" });
  });

  for (const [how, choice] of [
    ["Keep swiping", "keep_swiping"],
    ["Escape", "dismissed"],
  ] as const) {
    test(`${how} answers ${choice} and closes the sheet`, async ({ page }) => {
      const tap = await toRecap(page);
      await tap();
      if (how === "Escape") await page.keyboard.press("Escape");
      else await sheet(page).getByRole("button", { name: how }).click();
      await expect(sheet(page)).toHaveCount(0);
      await expect(log(page).last()).toHaveText(`refreshed ${choice}`);
    });
  }

  // Round 2 (AC-03-17, AC-03-18 rewritten 2026-12-27; DESIGN 6.6 steps 2 and 5). Pinned dev-page contract
  // (.agent-handoff/swipe/tests.md, round 2): after Done the dev page hands the screen a next batch of made-up cards,
  // standing in for the server's next state.
  test("the sheet opens over the next batch, never over the recap; Keep swiping closes onto that batch (AC-03-17, -18)", async ({
    page,
  }) => {
    const tap = await toRecap(page);
    await tap();
    await expect(page.getByRole("heading", { level: 2, name: /(Crave|Would order|Wouldn't order|No impression)$/ })).toHaveCount(0);
    await expect(done(page)).toHaveCount(0);
    await expect(page.getByTestId("swipe-top-card")).toBeAttached();
    await sheet(page).getByRole("button", { name: "Keep swiping" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId("swipe-top-card")).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Batch progress" })).toHaveAttribute("aria-valuenow", "0");
    await expect(page.getByRole("heading", { level: 2, name: /(Crave|Would order|Wouldn't order|No impression)$/ })).toHaveCount(0);
  });

  for (const state of ["", "steady-refresh"]) {
    const label = state === "" ? "changed (large detent)" : "steady (medium detent)";

    // Review-design finding 8 (DESIGN 6.6 step 3 "the top of the sheet", 4.2.1 rule 2): the band starts at the top edge
    // of the sheet; the grabber and header sit over it, not in an empty strip above it.
    test(`${label}: the accent band starts at the top edge of the sheet, under the grabber`, async ({ page }) => {
      const tap = await toRecap(page, state || undefined);
      await tap();
      await settle(page);
      const sheetBox = (await sheet(page).boundingBox())!;
      const bandBox = (await band(page).boundingBox())!;
      expect(Math.abs(bandBox.y - sheetBox.y)).toBeLessThanOrEqual(1);
      const grabber = (await sheet(page).getByRole("button", { name: /^(Collapse|Expand) sheet$/ }).boundingBox())!;
      const grabberMid = grabber.y + grabber.height / 2;
      expect(grabberMid).toBeGreaterThanOrEqual(bandBox.y);
      expect(grabberMid).toBeLessThanOrEqual(bandBox.y + bandBox.height);
    });

    // Review-design finding 8: at 375 x 667 the steady sheet pushed "Keep swiping" off screen.
    test(`${label}: at 375 x 667 both buttons are on screen and reachable without scrolling`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      const tap = await toRecap(page, state || undefined);
      await tap();
      await settle(page);
      for (const name of ["See new picks", "Keep swiping"]) {
        const button = sheet(page).getByRole("button", { name });
        const box = (await button.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(667);
        const hit = await button.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return at !== null && (at === el || el.contains(at));
        });
        expect(hit, `${name} is covered or off screen`).toBe(true);
      }
      const scrolled = await sheet(page).locator("[data-sheet-content]").evaluate((el) => el.scrollTop);
      expect(scrolled).toBe(0);
    });
  }

  test("See new picks answers see_new_picks and opens Today with picks loading", async ({ page }) => {
    const tap = await toRecap(page);
    await tap();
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

/** Swipes a whole batch with Would order, taps Done on the recap and returns how long the sheet took after Done. */
async function swipeBatch(page: Page): Promise<number> {
  await page.goto("/swipe");
  const progress = page.getByRole("progressbar", { name: "Batch progress" });
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  const total = await progress.locator("[data-segment]").count();
  expect(total).toBe(10);
  for (let i = 1; i < total; i += 1) {
    await page.getByRole("button", { name: "Would order" }).click();
    await expect(progress).toHaveAttribute("aria-valuenow", String(i));
  }
  await page.getByRole("button", { name: "Would order" }).click();
  // Issue #249 (AC-03-17, AC-03-33): the last card opens the recap; Done applies the batch.
  await expect(done(page)).toBeVisible();
  const start = Date.now();
  await done(page).click();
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

  test("Done on the recap after card 10 applies the batch, the sheet shows within 1.5 s, the badge shows, Keep swiping starts batch 2 (AC-03-17 to -19)", async ({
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

    // AC-03-17 (rewritten 2026-12-27): the recap is dismissed; the sheet is over the next batch, built after the commit.
    await expect(page.getByRole("heading", { level: 2, name: /(Crave|Would order|Wouldn't order|No impression)$/ })).toHaveCount(0);
    await expect(done(page)).toHaveCount(0);
    await expect(page.getByTestId("swipe-top-card")).toBeAttached();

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
