/**
 * Today states (issue #67, features 02 and 07): the empty state when nothing fits the user's rules (AC-02-30,
 * AC-07-16), the no-home-dish note (AC-02-12) and the error state with Try again while the hunger control stays usable
 * (AC-02-31).
 *
 * The empty state goes through the real POST /api/today/picks for a user with all 13 dietary rules: every dish in
 * the local stack's catalog (empty, or the rating study's seeded dishes, whose egg, shellfish and soy statuses are
 * unknown) is hidden, so the answer is empty and the screen shows no dish, and the server logs today_empty and
 * rules_empty_state. The catalog is not seeded here: the server's catalog snapshot is shared by the specs running in
 * parallel. The rule itself (a catalog where every dish breaks a rule yields no pick) is tested on a fixture catalog
 * in src/server/today/states.test.ts. The note and error states answer the route in the test (page.route).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { DIETARY_RULES } from "../src/engine/types";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-today-states.flavor-hunter.test";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const EMPTY_TITLE = "Nothing fits all your rules right now";
const HOME_NOTE = "No dishes from home fit your rules right now.";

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

/** Gives the user every one of the 13 dietary rules. */
async function setAllRules(email: string): Promise<void> {
  await withDb((db) =>
    db.query(
      `insert into public.user_rules (user_id, ${DIETARY_RULES.join(", ")})
       select id, ${DIETARY_RULES.map(() => "true").join(", ")} from auth.users where email = $1`,
      [email],
    ),
  );
}

async function eventProps(email: string, name: string): Promise<Record<string, unknown>[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ props: Record<string, unknown> }>(
      `select e.props from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name = $2`,
      [email, name],
    );
    return rows.map((r) => r.props);
  });
}

function pick(slot: number, name: string) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: ["peanut_free"],
    notes: [],
    dish: {
      dishId: `e2e-states-${slot}`,
      name,
      variantLabel: null,
      countryCode: "JP",
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
  };
}

function answer(home: { status: string; note: string | null; slot: number | null }) {
  const picks = [1, 2, 3, 4, 5, 6].map((s) => pick(s, `Dish ${s}`));
  return {
    sessionId: randomUUID(),
    hunger: "hungry",
    mode: "cook",
    isRefresh: false,
    picks,
    home,
    complete: true,
    partial: false,
    empty: false,
    engineVersion: "e2e",
    latencyMs: 9,
  };
}

const cards = (page: Page) => page.getByRole("article");
const placeholders = (page: Page) => page.locator('[aria-busy="true"]');

test.describe("Today states", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("all 13 rules: the empty state with Review my rules and no dish; today_empty and rules_empty_state logged (AC-02-30, AC-07-16)", async ({
    page,
  }) => {
    const email = await newUser(page);
    await setAllRules(email);
    await page.goto("/today");

    const answered = page.waitForResponse("**/api/today/picks");
    await page.getByRole("button", { name: "Show my picks" }).click();
    const response = await answered;
    expect(response.status()).toBe(200);
    const body = (await response.json()) as { empty: boolean; picks: unknown[] };
    expect(body).toMatchObject({ empty: true, picks: [] });

    await expect(page.getByRole("heading", { name: EMPTY_TITLE })).toBeVisible();
    await expect(page.getByRole("link", { name: "Review my rules" })).toHaveAttribute("href", "/my-taste/rules");
    await expect(cards(page)).toHaveCount(0);
    await expect(placeholders(page)).toHaveCount(0);
    await expect(page.getByRole("radiogroup", { name: "How hungry are you?" })).toBeVisible();

    await expect.poll(() => eventProps(email, "today_empty")).toEqual([{ reason: "no_eligible_dish" }]);
    await expect.poll(() => eventProps(email, "rules_empty_state")).toEqual([{ surface: "today", n_rules: 13 }]);
  });

  test("no home dish fits: the one-line note and no Taste of home tag (AC-02-12)", async ({ page }) => {
    await newUser(page);
    await page.route("**/api/today/picks", (route) =>
      route.fulfill({ json: answer({ status: "no_eligible_home_dish", note: HOME_NOTE, slot: null }) }),
    );
    await page.goto("/today");
    await page.getByRole("button", { name: "Show my picks" }).click();
    await expect(cards(page)).toHaveCount(3);
    await expect(page.getByText(HOME_NOTE)).toBeVisible();
    await expect(page.getByText("Taste of home")).toHaveCount(0);
  });

  test("load error: the error state, the hunger control stays usable, Try again loads the picks (AC-02-31)", async ({
    page,
  }) => {
    await newUser(page);
    const bodies: Record<string, unknown>[] = [];
    await page.route("**/api/today/picks", async (route) => {
      bodies.push(route.request().postDataJSON() as Record<string, unknown>);
      if (bodies.length === 1) await route.abort("internetdisconnected");
      else await route.fulfill({ json: answer({ status: "no_home", note: null, slot: null }) });
    });
    await page.goto("/today");
    await page.getByRole("button", { name: "Show my picks" }).click();

    await expect(page.getByRole("heading", { name: "Couldn't load picks" })).toBeVisible();
    await expect(page.getByText("Check your connection and try again.")).toBeVisible();
    await expect(cards(page)).toHaveCount(0);

    const hunger = page.getByRole("radiogroup", { name: "How hungry are you?" });
    await hunger.getByRole("radio", { name: "Peckish" }).click();
    await expect(hunger.getByRole("radio", { name: "Peckish" })).toHaveAttribute("aria-checked", "true");

    await page.getByRole("button", { name: "Try again" }).click();
    await expect(cards(page)).toHaveCount(3);
    await expect(page.getByRole("heading", { name: "Couldn't load picks" })).toHaveCount(0);
    expect(bodies.map((b) => b.hunger)).toEqual(["hungry", "peckish"]);
  });

  test("a 503 answer also shows the error state", async ({ page }) => {
    await newUser(page);
    await page.route("**/api/today/picks", (route) =>
      route.fulfill({ status: 503, json: { error: "picks_unavailable" } }),
    );
    await page.goto("/today");
    await page.getByRole("button", { name: "Show my picks" }).click();
    await expect(page.getByRole("heading", { name: "Couldn't load picks" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test.describe("light and dark", () => {
    test.use({ deviceScaleFactor: 1 });

    for (const colorScheme of ["light", "dark"] as const) {
      test(`${colorScheme}: empty and error states; no axe violations`, async ({ page }, testInfo) => {
        await newUser(page);
        await page.emulateMedia({ colorScheme });
        let fail = false;
        await page.route("**/api/today/picks", (route) =>
          fail
            ? route.fulfill({ status: 503, json: { error: "picks_unavailable" } })
            : route.fulfill({
                json: { ...answer({ status: "no_home", note: null, slot: null }), picks: [], empty: true, complete: false, partial: true },
              }),
        );
        const shoot = async (name: string) => {
          const shot = await page.screenshot({ path: testInfo.outputPath(`${name}-${colorScheme}.png`) });
          await testInfo.attach(`${name}-${colorScheme}`, { body: shot, contentType: "image/png" });
        };
        const axe = async () => {
          const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
          expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
        };

        await page.goto("/today");
        await page.getByRole("button", { name: "Show my picks" }).click();
        await expect(page.getByRole("heading", { name: EMPTY_TITLE })).toBeVisible();
        await axe();
        await shoot("today-no-picks");

        fail = true;
        await page.getByRole("button", { name: "Refresh picks" }).click();
        await expect(page.getByRole("heading", { name: "Couldn't load picks" })).toBeVisible();
        await axe();
        await shoot("today-error");
      });
    }
  });
});
