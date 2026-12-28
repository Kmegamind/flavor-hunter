/**
 * Issue #309: editing onboarding favourites from My Taste (docs/features/05-my-taste.md AC-05-41 to AC-05-43;
 * DESIGN 6.8 row 2 "Favourites part", 6.9b). The user flow: the Favourites row sits under the Home row and lists the
 * favourites in position order, opens the Favourites screen, a favourite is removed in Edit mode and put back with
 * Undo, one is added from the search at the lowest free position, the list survives a reload, and removing every
 * favourite leaves "No favourites". Copy as written in the ACs (coordinator default pending, 05 open question 8).
 * Written before the code (test writer, issue #309).
 *
 * Dishes are existing catalog rows of the local stack (the annotation set, as e2e/passport.spec.ts uses), read here,
 * never written. The dish search is stood in for in the browser (as e2e/onboarding-favourites.spec.ts) so the test
 * does not depend on search ranking; the save goes to the real server.
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-my-taste-favourites.flavor-hunter.test";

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

type Dish = { dishId: string; name: string };

/** Four distinct catalog dishes of the stack, with their catalog names. */
async function catalogDishes(): Promise<Dish[]> {
  const ids = [...new Set(ANNOTATION_SET.map((d) => d.dishId))];
  const rows = await withDb(
    async (db) =>
      (
        await db.query<{ dish_id: string; canonical_name: string }>(
          "select dish_id, canonical_name from public.dishes where dish_id = any ($1::text[]) and source = 'catalog'",
          [ids],
        )
      ).rows,
  );
  const byId = new Map(rows.map((r) => [r.dish_id, r.canonical_name]));
  const names = new Set<string>();
  const out: Dish[] = [];
  for (const id of ids) {
    const name = byId.get(id);
    if (!name || names.has(name)) continue;
    names.add(name);
    out.push({ dishId: id, name });
    if (out.length === 4) break;
  }
  expect(out, "the stack needs 4 catalog dishes of the annotation set").toHaveLength(4);
  return out;
}

/** Finished onboarding with favourites at positions 1..n. */
async function seedFavourites(userId: string, dishes: readonly Dish[]): Promise<void> {
  await withDb(async (db) => {
    await db.query("update public.profiles set onboarding_completed_at = now() where user_id = $1", [userId]);
    for (const [i, d] of dishes.entries()) {
      await db.query("insert into public.user_favourites (user_id, position, dish_id) values ($1, $2, $3)", [
        userId,
        i + 1,
        d.dishId,
      ]);
    }
  });
}

const storedFavourites = (userId: string) =>
  withDb(async (db) =>
    (
      await db.query<{ position: number; dish_id: string }>(
        "select position, dish_id from public.user_favourites where user_id = $1 order by position",
        [userId],
      )
    ).rows.map((r) => [r.position, r.dish_id]),
  );

/** Stands in for the catalog search: every query returns `dishes` as suggestions. */
async function searchReturns(page: Page, dishes: readonly Dish[]): Promise<void> {
  await page.route("**/api/search/dishes?*", async (route) => {
    const results = dishes.map((d) => ({ dishId: d.dishId, name: d.name, variantLabel: null, place: null, tier: "partial" }));
    await route.fulfill({ json: { query: "x", confident: false, results } });
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.describe("Edit favourites (issue #309)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1 });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Favourites row -> screen: remove + Undo, add at the lowest free position, survives a reload; light and dark (AC-05-41, AC-05-42)", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    const [d1, d2, d3, d4] = await catalogDishes();
    await seedFavourites(userId, [d1, d2, d3]);

    await page.goto("/my-taste");
    const homeRow = page.getByRole("link", { name: /^Home: / });
    const row = page.getByRole("link", { name: /^Favourites:/ });
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("aria-label", `Favourites: ${d1.name} · ${d2.name} · ${d3.name}`);
    // Under the Home row (AC-05-41).
    const [homeBox, favBox] = [await homeRow.boundingBox(), await row.boundingBox()];
    expect(favBox!.y).toBeGreaterThan(homeBox!.y);

    await row.click();
    await expect(page).toHaveURL(/\/my-taste\/favourites$/);
    await expect(page.getByRole("heading", { level: 1, name: "Favourites" })).toBeVisible();
    const list = page.getByRole("list", { name: "Your favourites" });
    await expect(list.getByRole("listitem")).toHaveCount(3);
    await expect(list.getByRole("listitem").first()).toContainText(d1.name);
    // With 3 favourites the search is hidden (AC-01-15).
    await expect(page.getByRole("searchbox", { name: "Search dishes" })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("favourites-screen-light.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: testInfo.outputPath("favourites-screen-dark.png") });
    await page.emulateMedia({ colorScheme: "light" });

    // Remove the middle one in Edit mode: at once, no confirmation, toast with Undo (AC-05-42).
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("button", { name: `Remove ${d2.name}` }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.locator("[data-toast]")).toContainText(`Removed ${d2.name} from favourites.`);
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expect.poll(() => storedFavourites(userId)).toEqual([
      [1, d1.dishId],
      [3, d3.dishId],
    ]);
    await page.locator("[data-toast]").getByRole("button", { name: "Undo" }).click();
    await expect(list.getByRole("listitem")).toHaveCount(3);
    await expect.poll(() => storedFavourites(userId)).toEqual([
      [1, d1.dishId],
      [2, d2.dishId],
      [3, d3.dishId],
    ]);

    // Replace = Remove then add: the new dish takes the lowest free position (AC-05-42).
    await page.getByRole("button", { name: `Remove ${d1.name}` }).click();
    await expect.poll(() => storedFavourites(userId)).toEqual([
      [2, d2.dishId],
      [3, d3.dishId],
    ]);
    await searchReturns(page, [d4]);
    await page.getByRole("searchbox", { name: "Search dishes" }).fill("zz");
    await page
      .getByRole("list", { name: "Suggestions" })
      .getByRole("button", { name: new RegExp(`^${escape(d4.name)}`) })
      .click();
    await expect(page.locator("[data-toast]")).toContainText("Saved. Your picks update on the next refresh.");
    await expect.poll(() => storedFavourites(userId)).toEqual([
      [1, d4.dishId],
      [2, d2.dishId],
      [3, d3.dishId],
    ]);

    // The list survives a reload, in position order, and the row on My Taste follows (AC-05-41, AC-05-43).
    await page.reload();
    await expect(list.getByRole("listitem").first()).toContainText(d4.name);
    await page.goto("/my-taste");
    await expect(page.getByRole("link", { name: /^Favourites:/ })).toHaveAttribute(
      "aria-label",
      `Favourites: ${d4.name} · ${d2.name} · ${d3.name}`,
    );
  });

  test("removing every favourite: 'No favourites' on the screen and on My Taste (AC-05-41, AC-05-42)", async ({ page }) => {
    const userId = await newUser(page);
    const [d1] = await catalogDishes();
    await seedFavourites(userId, [d1]);
    await page.goto("/my-taste/favourites");
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("button", { name: `Remove ${d1.name}` }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByText("No favourites")).toBeVisible();
    await expect.poll(() => storedFavourites(userId)).toEqual([]);
    await page.goto("/my-taste");
    await expect(page.getByRole("link", { name: "Favourites: No favourites" })).toBeVisible();
  });

  test("a failed save returns the list to its stored state with 'Couldn't save. Try again.' (AC-05-42)", async ({ page }) => {
    const userId = await newUser(page);
    const [d1, d2] = await catalogDishes();
    await seedFavourites(userId, [d1, d2]);
    await page.goto("/my-taste/favourites");
    // Make the save fail, whether it is a server action (a POST to this page) or a route under /api/favourites.
    await page.route(
      (url) => url.pathname === "/my-taste/favourites" || url.pathname.startsWith("/api/favourites"),
      (route) => (route.request().method() === "GET" ? route.continue() : route.fulfill({ status: 500, body: "" })),
    );
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("button", { name: `Remove ${d1.name}` }).click();
    await expect(page.getByText("Couldn't save. Try again.")).toBeVisible();
    const list = page.getByRole("list", { name: "Your favourites" });
    await expect(list.getByRole("listitem")).toHaveCount(2);
    expect(await storedFavourites(userId)).toEqual([
      [1, d1.dishId],
      [2, d2.dishId],
    ]);
  });
});
