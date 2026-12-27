/**
 * Issue #288: editing home countries from My Taste (docs/features/05-my-taste.md AC-05-31 to AC-05-36; DESIGN 6.8
 * row 2 "Home part", 6.9a; 06 AC-06-12). The user flow: the Home row shows the homes in stored order, opens the Home
 * screen, a home is removed and put back with Undo, two homes are reordered with Move up, the order survives a reload
 * and is stored as user_homes.position 1..n, and removing every home leaves "No home set". Copy as written in the ACs
 * (proposed defaults of 05 open question 7). Written before the code (test writer, issue #288).
 *
 * Place names come from the stack's places table (seeded by e2e/global-setup.ts), read here, never written (AC-06-12).
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-my-taste-home.flavor-hunter.test";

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

/** Finished onboarding with homes JP then XT (XT: a made-up place with no flag). */
async function seedHomes(userId: string): Promise<void> {
  await withDb(async (db) => {
    await db.query("update public.profiles set onboarding_completed_at = now() where user_id = $1", [userId]);
    await db.query(
      "insert into public.user_homes (user_id, place_code, position) values ($1, 'JP', 1), ($1, 'XT', 2)",
      [userId],
    );
  });
}

const placeName = (iso2: string) =>
  withDb(async (db) => {
    const { rows } = await db.query<{ display_name: string }>("select display_name from public.places where iso2 = $1", [
      iso2,
    ]);
    expect(rows, `places table has no ${iso2} row (e2e/global-setup.ts)`).toHaveLength(1);
    return rows[0].display_name;
  });

const storedHomes = (userId: string) =>
  withDb(async (db) =>
    (
      await db.query<{ place_code: string; position: number }>(
        "select place_code, position from public.user_homes where user_id = $1 order by position",
        [userId],
      )
    ).rows,
  );

test.describe("Edit home countries (issue #288)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1 });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Home row -> Home screen: remove + Undo, Move up, order stored as position 1..n; light and dark (AC-05-31 to AC-05-35)", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    await seedHomes(userId);
    const [jp, xt] = [await placeName("JP"), await placeName("XT")];

    await page.goto("/my-taste");
    const row = page.getByRole("link", { name: /^Home: / });
    await expect(row).toBeVisible();
    const label = (await row.getAttribute("aria-label")) ?? "";
    expect(label.indexOf(jp)).toBeLessThan(label.indexOf(xt));
    await row.click();
    await expect(page).toHaveURL(/\/my-taste\/home$/);
    await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
    const homes = page.getByRole("list", { name: "Your homes" });
    await expect(homes.getByRole("listitem")).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath("home-screen-light.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: testInfo.outputPath("home-screen-dark.png") });
    await page.emulateMedia({ colorScheme: "light" });

    // Remove XT from the place list: at once, no confirmation, "Removed {place}." with Undo (AC-05-33).
    await page.getByRole("list", { name: "Places" }).getByRole("checkbox", { name: xt }).click();
    await expect(page.locator("[data-toast]")).toContainText(`Removed ${xt}.`);
    await expect(homes.getByRole("listitem")).toHaveCount(1);
    await expect.poll(() => storedHomes(userId)).toEqual([{ place_code: "JP", position: 1 }]);
    await page.locator("[data-toast]").getByRole("button", { name: "Undo" }).click();
    await expect(homes.getByRole("listitem")).toHaveCount(2);
    await expect.poll(() => storedHomes(userId)).toEqual([
      { place_code: "JP", position: 1 },
      { place_code: "XT", position: 2 },
    ]);

    // Reorder without drag: Edit -> "Reorder {place}" -> Move up (AC-05-34, DESIGN 6.9a).
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("button", { name: `Reorder ${xt}` }).click();
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect(page.locator("[data-toast]")).toContainText("Saved. Your picks update on the next refresh.");
    await expect.poll(() => storedHomes(userId)).toEqual([
      { place_code: "XT", position: 1 },
      { place_code: "JP", position: 2 },
    ]);

    // The new order survives a reload and sets the Home row's order (AC-05-31, AC-05-34).
    await page.reload();
    await expect(homes.getByRole("listitem").first()).toContainText(xt);
    await page.goto("/my-taste");
    const after = (await page.getByRole("link", { name: /^Home: / }).getAttribute("aria-label")) ?? "";
    expect(after.indexOf(xt)).toBeLessThan(after.indexOf(jp));
  });

  test("the Reorder menu of the last row is fully visible and the first home stays in view (AC-05-34; round 2)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await seedHomes(userId);
    const [jp, xt] = [await placeName("JP"), await placeName("XT")];
    await page.goto("/my-taste/home");
    const homes = page.getByRole("list", { name: "Your homes" });
    await expect(homes.getByRole("listitem")).toHaveCount(2);
    await page.getByRole("button", { name: "Edit" }).click();
    const first = homes.getByRole("listitem").first();
    await expect(first).toContainText(jp);
    const firstBefore = await first.boundingBox();

    await page.getByRole("button", { name: `Reorder ${xt}` }).click();
    const items = page.getByRole("menuitem");
    await expect(items).toHaveCount(1); // the last row: Move up only
    const viewport = page.viewportSize()!;

    /** True when the element is the topmost thing at points inset from its corners and at its centre (not clipped). */
    const fullyShown = (loc: typeof first) =>
      loc.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const pts = [
          [r.left + 3, r.top + 3],
          [r.right - 3, r.top + 3],
          [r.left + 3, r.bottom - 3],
          [r.right - 3, r.bottom - 3],
          [(r.left + r.right) / 2, (r.top + r.bottom) / 2],
        ];
        return pts.every(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          return !!hit && (hit === el || el.contains(hit));
        });
      });

    for (const item of await items.all()) {
      await expect(item).toBeVisible();
      const box = (await item.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(await fullyShown(item), "a menu item is clipped by the list group").toBe(true);
    }

    // Opening the menu does not scroll the list group: the first home is still there, where it was.
    await expect(first).toContainText(jp);
    const firstAfter = (await first.boundingBox())!;
    expect(Math.abs(firstAfter.y - firstBefore!.y)).toBeLessThanOrEqual(1);
    expect(firstAfter.y).toBeGreaterThanOrEqual(0);
    const name = first.getByText(jp);
    expect(await fullyShown(name), "the first home is hidden while the menu is open").toBe(true);
  });

  test("removing every home: the AC-01-09 note on the Home screen and 'No home set' on My Taste (AC-05-33, AC-05-36)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await seedHomes(userId);
    const [jp, xt] = [await placeName("JP"), await placeName("XT")];
    await page.goto("/my-taste/home");
    const places = page.getByRole("list", { name: "Places" });
    await places.getByRole("checkbox", { name: jp }).click();
    await places.getByRole("checkbox", { name: xt }).click();
    await expect(page.getByText("No home set, so we won't promise a taste of home.")).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect.poll(() => storedHomes(userId)).toEqual([]);
    await page.goto("/my-taste");
    await expect(page.getByRole("link", { name: /No home set/ })).toBeVisible();
  });
});
