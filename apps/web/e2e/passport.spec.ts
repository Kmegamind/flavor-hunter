/**
 * The Passport (issue #91; docs/features/06-passport.md AC-06-07 to AC-06-11): the Food passport grid on My Taste,
 * the empty state, the full Passport grouped by place (most stamps first, then by name) with a dish of no known
 * country grouped under its region, `passport_opened`, and Want to try outline stamps that open the dish with Eat this,
 * offered only when the dish fits the user's rules.
 *
 * The test writes real meal logs and signals for dishes the global setup puts in the catalog
 * (e2e/study-annotation-seed.ts), and one copy of such a dish with no country; everything else is the real app on the
 * local stack. Expected place names come from the stack's places table, never from this file.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { FALLBACK_INCOMPLETE_RULES } from "../src/features/rules/rules";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-passport.flavor-hunter.test";
/**
 * A copy of a catalog dish with no country, so its stamp is grouped by region (AC-06-11). One per worker: each
 * Playwright worker runs beforeAll and afterAll on its own.
 */
const REGION_DISH = `E2E-PASSPORT-REGION-${randomUUID().slice(0, 8)}/ref`;
const REGION_NAME = "E2E Passport Region";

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

/** `meals` meals of `dishId`, the first `minutesAgo` minutes ago (as Eat this would log them). */
async function eat(userId: string, dishId: string, minutesAgo: number, meals = 1): Promise<void> {
  await withDb(async (db) => {
    for (let i = 0; i < meals; i++) {
      await db.query(
        `insert into public.meal_logs (user_id, dish_id, source, eaten_at)
         values ($1, $2, 'today', now() - make_interval(mins => $3))`,
        [userId, dishId, minutesAgo + i],
      );
    }
  });
}

/** Puts dishes on the Want to try list, as a right swipe does (a standing positive swipe signal). */
async function wantToTry(userId: string, dishIds: readonly string[]): Promise<void> {
  await withDb(async (db) => {
    // Medium heat: the seeded dishes' heat is above the default "Not spicy" ceiling, so only the rule under test
    // decides whether they are offered.
    await db.query("insert into public.user_heat (user_id, level, numbing) values ($1, 2, 1)", [userId]);
    for (const dishId of dishIds) {
      await db.query(
        `insert into public.user_signals (user_id, kind, dish_id, source) values ($1, 'positive', $2, 'swipe')`,
        [userId, dishId],
      );
    }
  });
}

interface CatalogDish {
  readonly name: string;
  /** From the places table; null when the dish has no country the table knows. */
  readonly place: string | null;
}

async function catalog(dishIds: readonly string[]): Promise<Map<string, CatalogDish>> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ dish_id: string; canonical_name: string; display_name: string | null }>(
      `select d.dish_id, d.canonical_name, p.display_name
         from public.dishes d left join public.places p on p.iso2 = d.country_code
        where d.dish_id = any ($1::text[])`,
      [dishIds],
    );
    return new Map(rows.map((r) => [r.dish_id, { name: r.canonical_name, place: r.display_name }]));
  });
}

const eventsOf = (userId: string, name: string) =>
  withDb(
    async (db) =>
      (await db.query("select props from public.app_events where user_id = $1 and event_name = $2", [userId, name]))
        .rows,
  );

const passportSection = (page: Page) => page.getByRole("region", { name: "Food passport" });

test.describe("Passport", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(async () => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
    // A copy of a seeded dish with no country (stamps are read from the dishes table, not the eligibility snapshot).
    await withDb(async (db) => {
      await db.query("begin");
      await db.query(
        "create temp table passport_dish on commit drop as select * from public.dishes where dish_id = $1",
        [ANNOTATION_SET[0].dishId],
      );
      await db.query("update passport_dish set dish_id = $1, concept_id = $1, country_code = null, region = $2", [
        REGION_DISH,
        REGION_NAME,
      ]);
      await db.query("insert into public.dishes select * from passport_dish on conflict do nothing");
      await db.query("commit");
    });
  });

  test.afterAll(async () => {
    await withDb(async (db) => {
      if (createdEmails.length > 0)
        await db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]);
      await db.query("delete from public.dishes where dish_id = $1", [REGION_DISH]);
    });
  });

  test("no stamps: one line and one row of empty slots, no See all (AC-06-08)", async ({ page }) => {
    await newUser(page);
    await page.goto("/my-taste");
    const section = passportSection(page);
    await expect(section.getByText("Tap Eat this on a pick to collect your first stamp.")).toBeVisible();
    await expect(section.locator("[data-part=empty-slot]")).toHaveCount(4);
    await expect(section.getByRole("link", { name: "See all" })).toHaveCount(0);
  });

  test("the grid shows the 8 latest stamps; See all opens the Passport grouped by place (AC-06-07, AC-06-09, AC-06-11)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    const ids = ANNOTATION_SET.slice(0, 9).map((d) => d.dishId);
    // The newest first: dish i eaten i hours ago; dish 0 three times; the region dish the oldest.
    for (const [i, id] of ids.entries()) await eat(userId, id, 60 * (i + 1), i === 0 ? 3 : 1);
    await eat(userId, REGION_DISH, 60 * 24);
    const dishes = await catalog([...ids, REGION_DISH]);

    await page.goto("/my-taste");
    const grid = passportSection(page).getByRole("list", { name: "Recent stamps" });
    await expect(grid.getByRole("listitem")).toHaveCount(8);
    const first = dishes.get(ids[0])!;
    await expect(grid.getByRole("listitem").first()).toContainText(first.name);
    await expect(grid.getByRole("listitem").first()).toContainText("×3");
    await expect(grid.getByRole("img", { name: `${first.name}, ${first.place}, eaten 3 times` })).toBeVisible();

    await passportSection(page).getByRole("link", { name: "See all" }).click();
    await expect(page).toHaveURL(/\/my-taste\/passport$/);
    await expect(page.getByRole("heading", { level: 1, name: "Passport" })).toBeVisible();

    // Expected sections from the catalog and the places table: most stamps first, then by name; the region dish
    // is grouped under its region and does not count as a place.
    const byPlace = new Map<string, number>();
    for (const id of ids) {
      const place = dishes.get(id)!.place ?? "";
      byPlace.set(place, (byPlace.get(place) ?? 0) + 1);
    }
    const places = [...byPlace.keys()].filter((p) => p !== "").length;
    const expected = [...byPlace.entries(), [REGION_NAME, 1] as const]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"))
      .map(([name, n]) => `${name} (${n})`);
    await expect(page.getByText(`10 dishes from ${places} ${places === 1 ? "place" : "places"}`)).toBeVisible();
    const headings = page.getByRole("heading", { level: 2 });
    await expect(headings).toHaveText(expected.map((e) => new RegExp(`${e.replace(/[()]/g, "\\$&")}$`)));
    const region = page.getByRole("list", { name: REGION_NAME });
    await expect(
      region.getByRole("img", { name: `${dishes.get(REGION_DISH)!.name}, ${REGION_NAME}, eaten once` }),
    ).toBeVisible();

    await expect
      .poll(() => eventsOf(userId, "passport_opened"))
      .toEqual([{ props: { n_stamps: 10, n_places: places } }]);
  });

  test("a stamp first earned since the last My Taste visit fades in; under Reduce Motion it is simply there (AC-06-05, A16)", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    const [a, b] = ANNOTATION_SET.slice(0, 2).map((d) => d.dishId);
    await eat(userId, a, 60);
    const grid = passportSection(page).getByRole("list", { name: "Recent stamps" });

    // First visit ever: the stamp is new to the user and fades in over --duration-base.
    await page.goto("/my-taste");
    await expect(grid.locator("li[data-new=true]")).toHaveCount(1);
    expect(await grid.locator("li[data-new=true]").evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0.2s");
    await page.screenshot({ path: testInfo.outputPath("my-taste-new-stamp-light.png") });

    // Seen: the next visit draws it without the fade.
    await page.goto("/my-taste");
    await expect(grid.getByRole("listitem")).toHaveCount(1);
    await expect(grid.locator("li[data-new]")).toHaveCount(0);

    // A new stamp since then fades in; the older one does not; a repeat meal of the older one is not a new stamp.
    await eat(userId, b, 0);
    await eat(userId, a, 0);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.goto("/my-taste");
    await expect(grid.getByRole("listitem")).toHaveCount(2);
    const fresh = grid.locator("li[data-new=true]");
    await expect(fresh).toHaveCount(1);
    const names = await catalog([b]);
    await expect(fresh).toContainText(names.get(b)!.name);
    // Reduce Motion: the global rule cuts the fade to 1 ms.
    expect(await fresh.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0.001s");
    await expect(fresh).toHaveCSS("opacity", "1");
    await page.screenshot({ path: testInfo.outputPath("my-taste-new-stamp-dark.png") });
  });

  test("Want to eat dishes are outline stamps; tapping one opens the dish with Eat this (AC-06-10)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    const want = ANNOTATION_SET[20].dishId;
    await wantToTry(userId, [want]);
    const dish = (await catalog([want])).get(want)!;

    await page.goto("/my-taste/passport");
    const outline = page
      .getByRole("list", { name: "Want to eat" })
      .getByRole("button", { name: `${dish.name}, ${dish.place}, want to eat` });
    await expect(outline).toBeVisible();
    await outline.click();
    const sheet = page.getByRole("dialog", { name: dish.name });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Eat this" }).click();
    await expect(page.getByText(/^Stamped!/)).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Eating this" })).toBeDisabled();
    await expect
      .poll(() =>
        withDb(
          async (db) =>
            (await db.query("select source from public.meal_logs where user_id = $1 and dish_id = $2", [userId, want]))
              .rows,
        ),
      )
      .toEqual([{ source: "want_to_try" }]);
  });

  test("a Want to eat dish whose composition is unknown for one of the user's rules is never offered (AC-07-17)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    // The seeded dishes are `unknown` for these rules (e2e/study-annotation-seed.ts): with one on, none may show.
    await withDb((db) =>
      db.query(`insert into public.user_rules (user_id, ${FALLBACK_INCOMPLETE_RULES[0]}) values ($1, true)`, [userId]),
    );
    await wantToTry(userId, [ANNOTATION_SET[20].dishId]);
    const dish = (await catalog([ANNOTATION_SET[20].dishId])).get(ANNOTATION_SET[20].dishId)!;

    await page.goto("/my-taste/passport");
    await expect(page.getByRole("heading", { level: 1, name: "Passport" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Want to eat" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Want to try" })).toHaveCount(0);
    await expect(page.getByText(dish.name)).toHaveCount(0);
  });
});
