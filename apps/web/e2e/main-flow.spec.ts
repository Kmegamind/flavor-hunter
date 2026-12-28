/**
 * The main flow, end to end (issue #110): sign up with the email link, the four onboarding steps and the reveal,
 * Today's real picks, Eat this and its Passport stamp, a Recipe, a whole Swipe batch and Picks refreshed, then My
 * Taste (the tab dot, Your lists, the Food passport) and "How was it?" on Recently eaten the next day.
 *
 * Everything is the real app on the local Supabase stack: real routes, real database, the catalog dishes the global
 * setup adds (e2e/study-annotation-seed.ts). Only the AI routes are answered in the browser (the AI is never called
 * from tests): the recipe stands in for a checked DeepSeek answer; reasons, lookup and the Swipe cards' enrichment
 * answer "nothing". The only clock moved is the meal's own time: "the next day" sets the logged meal a day back in
 * the database, as the server's clock cannot be faked from the browser. ("How was it?" waits in Recently eaten for 7
 * days and is never asked on its own: owner decision of 2026-12-19, AC-04-01 to AC-04-04.)
 *
 * A second test guards a bug this flow found (AC-03-18, issue 206): see its comment.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { annotationTestName } from "./study-annotation-seed";
import { finishOnboardingStack, REVEAL_TITLE } from "./helpers/onboarding-stack";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-main-flow.flavor-hunter.test";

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

/** Sends the sign-in link to `email` and opens it from Mailpit. */
async function signIn(page: Page, email: string): Promise<void> {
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
}

/**
 * The AI routes, answered in the browser so no test reaches DeepSeek: no reasons (the cards keep their template
 * lines), the lookup finds nothing, the Swipe cards get no enrichment, and every recipe is a made-up checked answer.
 */
async function mockAi(page: Page): Promise<{ recipeRequests: { dishId: string }[] }> {
  const recipeRequests: { dishId: string }[] = [];
  await page.route("**/api/reasons", (route) => route.fulfill({ json: { reasons: [] } }));
  await page.route("**/api/lookup", (route) => route.fulfill({ json: { status: "not_found" } }));
  await page.route("**/api/enrich", (route) => route.fulfill({ json: { enrichment: [] } }));
  await page.route("**/api/recipe", async (route) => {
    const body = route.request().postDataJSON() as { dishId: string };
    recipeRequests.push(body);
    const name = await withDb(
      async (db) =>
        (await db.query("select canonical_name from public.dishes where dish_id = $1", [body.dishId])).rows[0]
          ?.canonical_name as string | undefined,
    );
    await route.fulfill({
      json: {
        status: "ok",
        dish: { dishId: body.dishId, name: name ?? body.dishId },
        recipe: {
          totalMin: 30,
          handsOnMin: 15,
          difficulty: "Easy",
          servings: 2,
          tweaks: [],
          ingredients: [
            { part: "base", name: "onion", amount: 200, unit: "g", usAmount: 7, usUnit: "oz", checkLabel: false },
            { part: "star", name: "rice", amount: 300, unit: "g", usAmount: 11, usUnit: "oz", checkLabel: false },
          ],
          steps: [
            { text: "Soften the onion.", minutes: 5, cue: "until glossy" },
            { text: "Stir in the rice.", minutes: 20, cue: "until tender" },
          ],
          tip: "Rest it for five minutes.",
          serveWith: "A green salad",
        },
      },
    });
  });
  return { recipeRequests };
}

/** Catalog names of the first `n` main dishes the global setup adds (ANNOTATION_SET order). */
function seededMains(n: number): string[] {
  // study-annotation-seed.ts: every fourth dish (i % 4 === 3) is a dessert, the rest are mains.
  return ANNOTATION_SET.map((_, i) => i)
    .filter((i) => i % 4 !== 3)
    .slice(0, n)
    .map(annotationTestName);
}

const progress = (page: Page) => page.getByRole("progressbar");
const cards = (page: Page) => page.getByRole("region", { name: "Your picks" }).getByRole("article");
const toast = (page: Page) => page.locator("[data-toast]");
const refreshedSheet = (page: Page) => page.getByRole("dialog", { name: "Picks refreshed" });

const rowsOf = (sql: string, params: unknown[]) => withDb(async (db) => (await db.query(sql, params)).rows);

test.describe("main flow", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  test.use({ deviceScaleFactor: 1 });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("sign up -> onboarding -> Today -> Eat this -> stamp -> Recipe -> Swipe batch -> Picks refreshed -> My Taste -> How was it?", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const ai = await mockAi(page);
    const email = `e2e-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;
    createdEmails.push(email);

    // 1. Sign up: a new email opens onboarding at step 1.
    await signIn(page, email);
    await expect(page).toHaveURL(/\/onboarding$/);
    const userId = (await rowsOf("select id from auth.users where email = $1", [email]))[0].id as string;

    // 2. Onboarding step 1: home.
    await expect(page.getByRole("heading", { level: 1, name: "Where's home?" })).toBeVisible();
    await expect(progress(page)).toHaveAttribute("aria-label", "Step 1 of 5");
    await page.getByRole("list", { name: "Places" }).getByRole("checkbox", { name: "Japan" }).click();
    await page.getByRole("button", { name: "Continue" }).click();

    // Step 2: three favourites found with the real catalog search.
    await expect(page.getByRole("heading", { level: 1, name: "Your top 3 dishes" })).toBeVisible();
    const favourites = seededMains(3);
    for (const name of favourites) {
      await page.getByRole("searchbox", { name: "Search dishes" }).fill(name);
      await page
        .getByRole("list", { name: "Suggestions" })
        .getByRole("button", { name: new RegExp(`^${name}`) })
        .click();
    }
    await expect(page.getByRole("list", { name: "Your dishes" }).getByRole("listitem")).toHaveCount(3);
    await page.getByRole("button", { name: "Continue" }).click();

    // Step 3: one rule.
    await expect(page.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeVisible();
    await page.getByRole("checkbox", { name: /^No pork/ }).click();
    await page.getByRole("button", { name: "Continue" }).click();

    // Step 4: heat (the default Medium), then the reveal.
    await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Medium" })).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Build my taste" }).click();
    // Step 5: the 10-card stack and its recap; Done opens the reveal "Your starting dishes", never Picks Refreshed
    // (AC-01-21, AC-01-24, AC-01-25, issue #330).
    const stackLiked = await finishOnboardingStack(page);
    await expect(page.getByRole("heading", { level: 1, name: REVEAL_TITLE })).toBeVisible();
    // The three favourites are starting dishes, as rows (AC-01-21, DESIGN 6.2; no "Your favorites" list any more).
    for (const name of favourites) await expect(page.getByText(name, { exact: true }).first()).toBeVisible();

    const saved = await rowsOf(
      `select (select array_agg(place_code order by position) from public.user_homes where user_id = $1) as homes,
              (select count(*)::int from public.user_favourites where user_id = $1) as favourites,
              (select pork_free from public.user_rules where user_id = $1) as pork_free`,
      [userId],
    );
    expect(saved[0]).toEqual({ homes: ["JP"], favourites: 3, pork_free: true });

    // 3. Show my picks opens Today, which loads real picks from the catalog.
    await page.getByRole("button", { name: "Show my picks" }).click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(cards(page).first().getByRole("heading")).toBeVisible({ timeout: 15_000 });
    expect(await cards(page).count()).toBeGreaterThanOrEqual(1);
    // Rule 2: every shown dish keeps the user's rule (no pork) known to be kept.
    const shownNames = await cards(page).getByRole("heading").allTextContents();
    const unsafe = await rowsOf(
      `select d.canonical_name from public.dishes d join public.dish_dietary r on r.dish_id = d.dish_id
        where d.canonical_name = any ($1::text[]) and r.rule = 'pork_free' and r.status <> 'compatible'`,
      [shownNames],
    );
    expect(unsafe).toEqual([]);

    // 4. Eat this logs the meal and stamps the Passport.
    const first = cards(page).first();
    const eatenName = (await first.getByRole("heading").first().textContent())!.trim();
    await first.getByRole("button", { name: "Eat this" }).click();
    await expect(first.getByRole("button", { name: "Eating this" })).toHaveAttribute("aria-disabled", "true");
    await expect(toast(page)).toContainText(/^Stamped!/);
    await expect(page.getByRole("link", { name: "My Taste, new" })).toBeVisible();
    const meals = await rowsOf(
      `select m.id, d.canonical_name from public.meal_logs m join public.dishes d on d.dish_id = m.dish_id
        where m.user_id = $1 and m.undone_at is null`,
      [userId],
    );
    expect(meals.map((m) => m.canonical_name)).toEqual([eatenName]);
    expect(await rowsOf("select 1 from public.stamps where user_id = $1", [userId])).toHaveLength(1);

    // 5. Recipe from a Cook at home card: the card flips to its recipe back and stays on Today (issue #254, AC-02-29,
    // AC-08-25); a control on the back turns it to its front.
    await page.getByRole("radiogroup", { name: "Cook at home or eat out" }).getByRole("radio", { name: /^Cook at home/ }).click();
    const cookCard = cards(page).first();
    await cookCard.getByRole("button", { name: "Recipe" }).click();
    await expect(page.getByText("30 min total · 15 min hands-on · Easy")).toBeVisible();
    await expect(page).toHaveURL(/\/today$/);
    expect(ai.recipeRequests.length).toBeGreaterThanOrEqual(1);
    await page.getByRole("button", { name: /^(Done|Back to card)$/ }).click();
    await expect(cookCard.getByRole("button", { name: "Recipe" })).toBeVisible();

    // 6. A whole Swipe batch. The onboarding stack was answered in step 5 (issue #330), so this is a later batch of
    // SWIPE_BATCH_SIZE (5) cards (AC-03-30): Would order, except every third Wouldn't order (issue #248 labels); the
    // last card opens the recap.
    await page.getByRole("navigation", { name: "Tabs" }).getByRole("link", { name: /^Swipe/ }).click();
    await expect(page).toHaveURL(/\/swipe$/);
    const batch = page.getByRole("progressbar", { name: "Batch progress" });
    await expect(batch).toHaveAttribute("aria-valuenow", "0");
    const BATCH = 5;
    await expect(batch.locator("[data-segment]")).toHaveCount(BATCH);
    const wanted: string[] = [...stackLiked];
    for (let i = 1; i <= BATCH; i += 1) {
      const top = await page.getByTestId("swipe-top-card").getAttribute("data-dish-name");
      const want = i % 3 !== 0;
      if (want) wanted.push(top!);
      await page.getByRole("button", { name: want ? "Would order" : "Wouldn't order" }).click();
      if (i < BATCH) await expect(batch).toHaveAttribute("aria-valuenow", String(i));
    }

    // 6b. The last card opens the batch recap (issue #249, AC-03-17, AC-03-33); Done applies the batch.
    await page.getByRole("button", { name: "Done", exact: true }).click();

    // 7. Picks refreshed, then See new picks opens Today. Today was first opened from onboarding in this tab, so it
    // does not ask for new picks by itself (the known bug the "See new picks" test below pins); Refresh picks does.
    await expect(refreshedSheet(page)).toBeVisible({ timeout: 5_000 });
    await refreshedSheet(page).getByRole("button", { name: "See new picks" }).click();
    await page.waitForURL(/\/today/);
    const newPicks = page.waitForRequest((r) => r.url().endsWith("/api/today/picks") && r.method() === "POST");
    await page.getByRole("button", { name: "Refresh picks" }).click();
    await newPicks;
    await expect(cards(page).first().getByRole("heading")).toBeVisible({ timeout: 15_000 });
    // Two applied batches: the onboarding stack of step 5 (AC-01-25, issue #330) and this later batch.
    expect(
      await rowsOf("select 1 from public.swipe_batches where user_id = $1 and completed_at is not null", [userId]),
    ).toHaveLength(2);

    // 8. My Taste: the tab dot clears; My dishes and the Food passport show what was done. Swipe Would order answers
    // and the onboarding favourites are on Liked (AC-03-31, AC-05-17); Want to eat holds only Save-to-list dishes.
    await page.getByRole("navigation", { name: "Tabs" }).getByRole("link", { name: /^My Taste/ }).click();
    await expect(page).toHaveURL(/\/my-taste$/);
    await expect(page.getByTestId("tab-badge")).toHaveCount(0);
    const liked = [...new Set([...favourites, ...wanted])];
    const lists = page.getByRole("list", { name: "My dishes" }).getByRole("link");
    await expect(lists.filter({ hasText: "Liked" })).toHaveText(new RegExp(`^\\D*${liked.length}\\D*$`));
    await expect(lists.filter({ hasText: "Want to eat" })).toHaveText(/^\D*0\D*$/);
    const passport = page.getByRole("region", { name: "Food passport" });
    await expect(passport.getByRole("list", { name: "Recent stamps" }).getByRole("listitem")).toHaveCount(1);
    await expect(passport.getByRole("list", { name: "Recent stamps" })).toContainText(eatenName);

    await lists.filter({ hasText: "Liked" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Liked" })).toBeVisible();
    const likedItems = page.getByRole("main").getByRole("listitem");
    await expect(likedItems).toHaveCount(liked.length);
    for (const name of liked) await expect(likedItems.filter({ hasText: name })).toHaveCount(1);

    // 9. The next day: the meal waits in Recently eaten with "How was it?"; Crave puts it on Liked with the star
    // (issue #252, AC-04-16). The Liked list screen itself belongs to #253; here the list row is read back.
    await withDb((db) =>
      db.query("update public.meal_logs set eaten_at = eaten_at - interval '1 day' where user_id = $1", [userId]),
    );
    await page.goto("/my-taste");
    const recent = page.getByRole("list", { name: "Recently eaten" }).getByRole("listitem").filter({ hasText: eatenName });
    await recent.getByRole("button", { name: "How was it?" }).click();
    const sheet = page.getByRole("dialog", { name: `How was the ${eatenName}?` });
    await sheet.getByRole("button", { name: "Crave" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(recent.getByRole("button", { name: "How was it?" })).toHaveCount(0);
    await expect(recent).toContainText("Crave");
    expect(
      await rowsOf("select answer, rating from public.feedback where user_id = $1 and undone_at is null", [userId]),
    ).toEqual([{ answer: "crave", rating: null }]);
    expect(
      await rowsOf(
        "select list, crave from public.user_dish_lists where user_id = $1 and removed_at is null and list = 'liked'",
        [userId],
      ),
    ).toEqual([{ list: "liked", crave: true }]);
  });

  // Bug found by this spec (issue 206; AC-03-18: "See new picks" opens Today and refreshes picks). When Today was
  // first opened at /today?start=1 (as onboarding's "Show my picks" opens it), "See new picks" used to push the same
  // address again; with cacheComponents the router showed the Today screen it kept, whose start-on-open effect had
  // already run, so no picks request was made. "See new picks" now carries a fresh start token.
  test("See new picks refreshes Today's picks when Today was first opened from onboarding (AC-03-18)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await mockAi(page);
    const email = `e2e-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;
    createdEmails.push(email);
    await signIn(page, email);
    await expect(page).toHaveURL(/\/onboarding$/);
    const userId = (await rowsOf("select id from auth.users where email = $1", [email]))[0].id as string;
    // Onboarding is not what this test is about: finish it in the database (heat Medium keeps the seeded dishes).
    await withDb(async (db) => {
      await db.query("update public.profiles set onboarding_completed_at = now() where user_id = $1", [userId]);
      await db.query("insert into public.user_heat (user_id, level, numbing) values ($1, 2, 1)", [userId]);
    });

    // Today as the onboarding reveal opens it ("Show my picks" pushes /today?start=1, AC-01-23): picks load at once.
    await page.goto("/today?start=1");
    await expect(cards(page).first().getByRole("heading")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("navigation", { name: "Tabs" }).getByRole("link", { name: /^Swipe/ }).click();
    const batch = page.getByRole("progressbar", { name: "Batch progress" });
    await expect(batch).toHaveAttribute("aria-valuenow", "0");
    for (let i = 1; i <= 10; i += 1) {
      await page.getByRole("button", { name: "Would order" }).click();
      if (i < 10) await expect(batch).toHaveAttribute("aria-valuenow", String(i));
    }
    // The last card opens the batch recap; Done applies the batch (issue #249, AC-03-17).
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(refreshedSheet(page)).toBeVisible({ timeout: 5_000 });
    const newPicks = page.waitForRequest((r) => r.url().endsWith("/api/today/picks") && r.method() === "POST", {
      timeout: 10_000,
    });
    await refreshedSheet(page).getByRole("button", { name: "See new picks" }).click();
    await page.waitForURL(/\/today/);
    await newPicks;
    await expect(cards(page).first().getByRole("heading")).toBeVisible({ timeout: 15_000 });
  });
});
