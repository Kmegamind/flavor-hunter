/**
 * The batch recap (issue #249; docs/features/03-swipe.md AC-03-17, AC-03-33, AC-03-34; DESIGN 5.8a, 7 motion 4).
 *
 * Dev-page tests run on /dev/swipe (the real Swipe screen, made-up cards, an in-memory Swipe API). Its four cards are
 * Oyakodon, Stamppot, Test stew and Test pie. Pinned dev-page contract (.agent-handoff/swipe/tests.md): after the last
 * card the API answers the batch with every card answered (the recap); its `done` lists one log item
 * "done {answers}", each answer `{position}={action}` followed by `+{chip}` per chip, `+want_to_eat` and `+skip:{term}`,
 * separated by spaces, in position order; it then answers Picks Refreshed.
 *
 * Covered here: the piles, moving by drag (mouse) and without drag (keyboard: Enter and Space open the row's menu),
 * Escape returning a lifted row, the chips, Done, axe, light and dark screenshots and a Reduce Motion capture at
 * 390 x 844.
 *
 * The stack test runs the real flow on the local Supabase stack: ten swipes on /swipe, moves and chips on the recap,
 * Done, and the stored rows. Without a stack it is skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI).
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import pg from "pg";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const log = (page: Page) => page.getByTestId("swipe-log").getByRole("listitem");
const pile = (page: Page, name: RegExp) => page.getByRole("list", { name });
const CRAVE = /Crave$/;
const WOULD = /Would order$/;
const WOULDNT = /Wouldn't order$/;
const NONE = /No impression$/;
const row = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const done = (page: Page) => page.getByRole("button", { name: "Done", exact: true });

/** /dev/swipe answered: Oyakodon Would order, Stamppot Wouldn't order, Test stew No impression, Test pie Crave. */
async function toRecap(page: Page) {
  await page.goto("/dev/swipe");
  await expect(page.getByTestId("swipe-log")).toHaveAttribute("data-scenario", "");
  const actions = page.getByRole("group", { name: "Swipe actions" });
  await actions.getByRole("button", { name: "Would order" }).click();
  await expect(log(page)).toHaveCount(1);
  await actions.getByRole("button", { name: "Wouldn't order" }).click();
  await expect(log(page)).toHaveCount(2);
  await actions.getByRole("button", { name: "No impression" }).click();
  await expect(log(page)).toHaveCount(3);
  await page.getByTestId("swipe-crave-star").click();
  await expect(log(page)).toHaveCount(4);
  await expect(page.getByRole("heading", { level: 2 })).toHaveCount(4);
}

/** Drags with the mouse (press, move 8 px or more to lift, then over the target) and drops. */
async function drag(page: Page, from: Locator, to: Locator, options: { escape?: boolean } = {}) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 12, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  if (options.escape) await page.keyboard.press("Escape");
  await page.mouse.up();
}

test.describe("batch recap (dev page)", () => {
  test.use({ deviceScaleFactor: 1, viewport: { width: 390, height: 844 } });

  test("four piles titled with their labels in order, each dish in its pile, one Done (AC-03-33; DESIGN 5.8a)", async ({ page }, testInfo) => {
    await toRecap(page);
    const headers = page.getByRole("heading", { level: 2 });
    await expect(headers).toHaveText([/Crave$/, /^\W*Would order$/, /Wouldn't order$/, /No impression$/]);
    await expect(pile(page, CRAVE).getByRole("button", { name: "Test pie, Crave" })).toBeVisible();
    await expect(pile(page, WOULD).getByRole("button", { name: "Oyakodon, Would order" })).toBeVisible();
    await expect(pile(page, WOULDNT).getByRole("button", { name: "Stamppot, Wouldn't order" })).toBeVisible();
    await expect(pile(page, NONE).getByRole("button", { name: "Test stew, No impression" })).toBeVisible();
    await expect(done(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    // Focus starts on the first pile header.
    await expect(headers.first()).toBeFocused();

    const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    expect(results.violations).toEqual([]);
    const light = await page.screenshot({ path: testInfo.outputPath("recap-light.png"), fullPage: true });
    await testInfo.attach("recap-light", { body: light, contentType: "image/png" });
    await page.emulateMedia({ colorScheme: "dark" });
    expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
    const dark = await page.screenshot({ path: testInfo.outputPath("recap-dark.png"), fullPage: true });
    await testInfo.attach("recap-dark", { body: dark, contentType: "image/png" });
  });

  test("drag with the mouse moves a dish to the top of another pile and replaces its answer (AC-03-33)", async ({ page }) => {
    await toRecap(page);
    await drag(page, row(page, "Test stew, No impression"), pile(page, WOULD));
    await expect(pile(page, WOULD).getByRole("button", { name: /, Would order$/ }).first()).toHaveAccessibleName(
      "Test stew, Would order",
    );
    await expect(row(page, "Test stew, No impression")).toHaveCount(0);
    // The empty pile keeps its header and stays a drop target.
    await expect(pile(page, NONE)).toHaveCount(1);
    await drag(page, row(page, "Test stew, Would order"), pile(page, NONE));
    await expect(pile(page, NONE).getByRole("button", { name: "Test stew, No impression" })).toBeVisible();
  });

  test("Escape while a row is lifted returns it to its pile; nothing moves", async ({ page }) => {
    await toRecap(page);
    await drag(page, row(page, "Oyakodon, Would order"), pile(page, WOULDNT), { escape: true });
    await expect(pile(page, WOULD).getByRole("button", { name: "Oyakodon, Would order" })).toBeVisible();
    await expect(row(page, "Oyakodon, Wouldn't order")).toHaveCount(0);
  });

  test("keyboard alternative to drag: Enter or Space on a row opens the pile menu; the move keeps focus and is announced", async ({
    page,
  }) => {
    await toRecap(page);
    const oyakodon = row(page, "Oyakodon, Would order");
    await expect(oyakodon).toHaveAttribute("aria-haspopup", "menu");
    await oyakodon.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText([/Crave$/, /Wouldn't order$/, /No impression$/]);
    await menu.getByRole("menuitem", { name: CRAVE }).focus();
    await page.keyboard.press("Enter");
    const moved = row(page, "Oyakodon, Crave");
    await expect(moved).toBeFocused();
    await expect(page.locator('[aria-live="polite"]').filter({ hasText: "Oyakodon moved to Crave" })).toHaveCount(1);

    await row(page, "Stamppot, Wouldn't order").focus();
    await page.keyboard.press(" ");
    await page.getByRole("menu").getByRole("menuitem", { name: NONE }).click();
    await expect(row(page, "Stamppot, No impression")).toBeFocused();
  });

  test("the star toggles a dish between Would order and Crave (AC-03-33)", async ({ page }) => {
    await toRecap(page);
    await page.getByRole("button", { name: "Move Oyakodon to Crave" }).click();
    await expect(pile(page, CRAVE).getByRole("button", { name: "Oyakodon, Crave" })).toBeVisible();
    const lit = page.getByRole("button", { name: "Move Oyakodon to Would order" });
    await expect(lit).toHaveAttribute("aria-pressed", "true");
    await lit.click();
    await expect(pile(page, WOULD).getByRole("button", { name: "Oyakodon, Would order" })).toBeVisible();
  });

  test("chips and + Want to eat travel with Done; the moved answers replace the swiped ones (AC-03-17, AC-03-34)", async ({ page }) => {
    await toRecap(page);
    await pile(page, WOULDNT).getByRole("button", { name: "Too spicy" }).click();
    await pile(page, WOULDNT).getByRole("button", { name: "Don't show again" }).click();
    await expect(pile(page, WOULDNT).getByRole("button", { name: "Too spicy" })).toHaveAttribute("aria-pressed", "true");
    await pile(page, NONE).getByRole("button", { name: /Want to eat/ }).click();
    await expect(pile(page, NONE).getByRole("button", { name: /Want to eat/ })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Move Oyakodon to Crave" }).click();
    await done(page).click();
    await expect(page.getByRole("dialog", { name: "Picks refreshed" })).toBeVisible({ timeout: 1500 });
    await expect(log(page).filter({ hasText: /^done / })).toHaveText([
      "done 1=crave 2=wouldnt_order+too_spicy+dont_show 3=no_impression+want_to_eat 4=crave",
    ]);
  });

  test("a move out of Wouldn't order clears its chips (AC-03-33)", async ({ page }) => {
    await toRecap(page);
    await pile(page, WOULDNT).getByRole("button", { name: "Too sweet" }).click();
    await drag(page, row(page, "Stamppot, Wouldn't order"), pile(page, WOULD));
    await expect(row(page, "Stamppot, Would order")).toBeVisible();
    await done(page).click();
    await expect(log(page).filter({ hasText: /^done / })).toHaveText(["done 1=would_order 2=would_order 3=no_impression 4=crave"]);
  });

  test("Reduce Motion: moves are instant (capture for the visual gate, DESIGN 10)", async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await toRecap(page);
    await page.getByRole("button", { name: "Move Oyakodon to Crave" }).click();
    await expect(pile(page, CRAVE).getByRole("button", { name: "Oyakodon, Crave" })).toBeVisible({ timeout: 100 });
    const shot = await page.screenshot({ path: testInfo.outputPath("recap-reduce-motion-light.png"), fullPage: true });
    await testInfo.attach("recap-reduce-motion-light", { body: shot, contentType: "image/png" });
  });
});

// Round 2: design review blocking findings that are bugs in this batch's own recap (review-design.md items 2, 4, 5, 6).
// Edge auto-scroll while lifted (item 3) and motions 4 and 5 (item 7) are left to the UI review queue.
test.describe("batch recap round 2 (dev page)", () => {
  test.use({ deviceScaleFactor: 1, viewport: { width: 390, height: 844 } });

  test("focus stays on the moved row (or its star) after a star press, never the page body (DESIGN 5.8a, 8)", async ({ page }) => {
    await toRecap(page);
    await page.getByRole("button", { name: "Move Oyakodon to Crave" }).focus();
    await page.keyboard.press("Enter");
    await expect(pile(page, CRAVE).getByRole("button", { name: "Oyakodon, Crave" })).toBeVisible();
    const focused = await page.evaluate(() => {
      const el = document.activeElement;
      return el === null || el === document.body ? "BODY" : (el.getAttribute("aria-label") ?? el.textContent ?? "");
    });
    expect(["Oyakodon, Crave", "Move Oyakodon to Would order"]).toContain(focused);
  });

  test("Tab in the move menu closes it without losing focus (DESIGN 8, 5.10)", async ({ page }) => {
    await toRecap(page);
    const oyakodon = row(page, "Oyakodon, Would order");
    await oyakodon.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement !== null && document.activeElement !== document.body)).toBe(true);
    // Nothing moved.
    await expect(pile(page, WOULD).getByRole("button", { name: "Oyakodon, Would order" })).toBeVisible();
  });

  test("near the bottom of the screen the move menu opens above the row, every item on screen and reachable (DESIGN 5.10)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await toRecap(page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    // The lowest row on the page: the only No impression row.
    const last = row(page, "Test stew, No impression");
    await last.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const rowBox = (await last.boundingBox())!;
    const menuBox = (await menu.boundingBox())!;
    const height = page.viewportSize()!.height;
    if (rowBox.y + rowBox.height > height / 2) expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(rowBox.y + 1);
    const items = menu.getByRole("menuitem");
    await expect(items).toHaveCount(3);
    for (let i = 0; i < 3; i += 1) {
      const item = items.nth(i);
      const box = (await item.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      const reachable = await item.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return at !== null && (at === el || el.contains(at));
      });
      expect(reachable, `menu item ${i + 1} is covered or off screen`).toBe(true);
    }
  });
});

test.describe("batch recap round 2: touch (dev page)", () => {
  test.use({ deviceScaleFactor: 1, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  // Review-design finding 2 (AC-03-33, DESIGN 5.8a "Moving by drag"): press and hold 300 ms with touch, then drag.
  // Raw touch events through the Chrome DevTools Protocol, as a finger sends them (Playwright has no touch drag).
  test("press, hold and drag with touch moves a row to another pile (AC-03-33)", async ({ page, context }) => {
    await toRecap(page);
    const source = row(page, "Oyakodon, Would order");
    const target = pile(page, WOULDNT);
    const a = (await source.boundingBox())!;
    const b = (await target.boundingBox())!;
    const x = a.x + 24;
    const y0 = a.y + a.height / 2;
    const y1 = b.y + Math.min(30, b.height / 2);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
    await page.waitForTimeout(600);
    for (let i = 1; i <= 15; i += 1) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y0 + ((y1 - y0) * i) / 15 }] });
      await page.waitForTimeout(30);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(pile(page, WOULDNT).getByRole("button", { name: "Oyakodon, Wouldn't order" })).toBeVisible();
    await expect(row(page, "Oyakodon, Would order")).toHaveCount(0);
  });
});

// --- The real flow on the local Supabase stack -----------------------------------------------------------------------

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-recap.flavor-hunter.test";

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

test.describe("batch recap on the local stack", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1, viewport: { width: 390, height: 844 } });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("ten counted answers (No impression draws a replacement on the first batch), then moves and chips on the recap; Done stores the final answers in one update (AC-03-17, AC-03-33, AC-03-34)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await page.goto("/swipe");
    const progress = page.getByRole("progressbar", { name: "Batch progress" });
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    const names: string[] = [];
    // Cards 1-5 Would order, 6-8 Wouldn't order, 9-10 No impression. The first batch is the onboarding batch: each No
    // impression does not count and draws one replacement card at the end (AC-01-24, #250), so cards 11-12 (the two
    // replacements) are answered Would order to reach ten counted answers and open the recap.
    for (let i = 1; i <= 13 && !(await done(page).isVisible()); i += 1) {
      const top = page.getByTestId("swipe-top-card");
      const name = (await top.getAttribute("data-dish-name"))!;
      names.push(name);
      const action = i <= 5 ? "Would order" : i <= 8 ? "Wouldn't order" : i <= 10 ? "No impression" : "Would order";
      await page.getByRole("group", { name: "Swipe actions" }).getByRole("button", { name: action }).click();
      if (i < 9) await expect(progress).toHaveAttribute("aria-valuenow", String(i));
      await expect.poll(async () => (await done(page).isVisible()) || (await top.getAttribute("data-dish-name")) !== name).toBe(true);
    }
    // The recap, and nothing applied yet (AC-03-17).
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(4);
    // Round 2, review-design finding 1 (DESIGN 5.8a Bars, 5.1): the tab bar is hidden on the recap, so Done is on
    // screen and tappable without scrolling, at the top of the page and with nothing over it.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.getByRole("navigation", { name: "Tabs" })).toBeHidden();
    const doneBox = (await done(page).boundingBox())!;
    expect(doneBox.y + doneBox.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    const doneHit = await done(page).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return at !== null && (at === el || el.contains(at));
    });
    expect(doneHit, "Done is covered (by the tab bar?) at the top of the recap").toBe(true);
    const open = await withDb(
      async (db) =>
        (await db.query("select count(*)::int as n from public.swipe_batches where user_id = $1 and completed_at is null", [userId]))
          .rows[0].n as number,
    );
    expect(open).toBe(1);

    // Card 1 to Crave by its star; card 6 to Would order by its menu; Don't show again on card 7; Too spicy on card 8;
    // + Want to eat on card 9.
    await page.getByRole("button", { name: `Move ${names[0]} to Crave` }).click();
    await page.getByRole("button", { name: `${names[5]}, Wouldn't order`, exact: true }).click();
    await page.getByRole("menu").getByRole("menuitem", { name: WOULD }).click();
    const rowOf = (name: string) => pile(page, WOULDNT).getByRole("listitem").filter({ has: row(page, `${name}, Wouldn't order`) });
    await rowOf(names[6]!).getByRole("button", { name: "Don't show again" }).click();
    await rowOf(names[7]!).getByRole("button", { name: "Too spicy" }).click();
    await pile(page, NONE)
      .getByRole("listitem")
      .filter({ has: row(page, `${names[8]}, No impression`) })
      .getByRole("button", { name: /Want to eat/ })
      .click();
    await done(page).click();
    await expect(page.getByRole("dialog", { name: "Picks refreshed" })).toBeVisible({ timeout: 1500 });
    // The recap is dismissed: the tab bar is back with the next Swipe state (AC-03-17; DESIGN 5.8a Bars).
    await expect(page.getByRole("navigation", { name: "Tabs" })).toBeAttached();

    const stored = await withDb(
      async (db) =>
        (
          await db.query<{ position: number; action: string; reasons: string[] | null; completed: boolean }>(
            `select a.position, a.action, a.reasons, b.completed_at is not null as completed
               from public.swipe_actions a join public.swipe_batches b on b.id = a.batch_id
              where a.user_id = $1 and a.undone_at is null order by a.position`,
            [userId],
          )
        ).rows,
    );
    expect(stored.map((r) => r.action)).toEqual([
      "crave",
      "would_order",
      "would_order",
      "would_order",
      "would_order",
      "would_order",
      "wouldnt_order",
      "wouldnt_order",
      "no_impression",
      "no_impression",
      "would_order",
      "would_order",
    ]);
    expect(stored.every((r) => r.completed)).toBe(true);
    expect(stored[6]!.reasons).toEqual(["dont_show"]);
    expect(stored[7]!.reasons).toEqual(["too_spicy"]);
    expect(stored[5]!.reasons ?? []).toEqual([]);

    const lists = await withDb(
      async (db) =>
        (
          await db.query<{ list: string; dish_id: string }>(
            "select list, dish_id from public.user_dish_lists where user_id = $1 and removed_at is null and list in ('want_to_eat', 'not_for_me')",
            [userId],
          )
        ).rows,
    );
    // + Want to eat adds exactly one Want to eat entry (AC-03-34); Too spicy puts nothing on a list.
    expect(lists.filter((l) => l.list === "want_to_eat")).toHaveLength(1);
  });

  test("leaving the recap with browser back shows the tab bar again on the previous tab; on the recap it stays hidden (DESIGN 5.1, 5.8a Bars)", async ({
    page,
  }) => {
    // Round 2, review-design finding R1: with cacheComponents the hidden Swipe route stays in the DOM after
    // navigation, so a static `data-hides-tab-bar` marker kept hiding the bar on Today.
    await newUser(page);
    await page.goto("/today");
    const tabs = page.getByRole("navigation", { name: "Tabs" });
    await expect(tabs).toBeVisible();
    // Wait for hydration, then mark the window: the bug only shows on client-side navigations (a full reload drops
    // the cached Swipe route), so the marker proves Swipe and back stayed in the same document.
    await page.waitForLoadState("networkidle");
    const sameDocument = () => page.evaluate(() => (window as unknown as { __fhSameDoc?: boolean }).__fhSameDoc === true);
    await page.evaluate(() => ((window as unknown as { __fhSameDoc?: boolean }).__fhSameDoc = true));
    // Client-side navigation to Swipe through the tab bar (the way a user gets there).
    await tabs.getByRole("link", { name: /^Swipe/ }).click();
    await expect(page).toHaveURL(/\/swipe$/);
    const progress = page.getByRole("progressbar", { name: "Batch progress" });
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    for (let i = 1; i <= 10; i += 1) {
      await page.getByRole("group", { name: "Swipe actions" }).getByRole("button", { name: "Would order" }).click();
      if (i < 10) await expect(progress).toHaveAttribute("aria-valuenow", String(i));
    }
    await expect(done(page)).toBeVisible();
    await expect(tabs).toBeHidden();

    await page.goBack();
    await expect(page).toHaveURL(/\/today$/);
    expect(await sameDocument(), "back reloaded the page; the test needs a client-side back").toBe(true);
    await expect(tabs, "Today has no tab bar after leaving the recap with back").toBeVisible();
    await expect(tabs.getByRole("link", { name: /^Today/ })).toHaveAttribute("aria-current", "page");

    // Forward to the recap again: the bar hides again while the recap shows.
    await page.goForward();
    await expect(page).toHaveURL(/\/swipe$/);
    await expect(done(page)).toBeVisible();
    await expect(tabs).toBeHidden();
  });
});
