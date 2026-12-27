/**
 * Cook at home / Eat out toggle on Today (issue #68, feature 02): the default by day and time and the remembered
 * choice with mode_switched (AC-02-09), the accent marker "has your taste of home pick" on the other segment
 * (AC-02-10), and nothing home-related for a user with no home (AC-02-13).
 *
 * POST /api/today/picks is answered by the test (page.route) with made-up picks, as in e2e/today.spec.ts (the local
 * stack's catalog is empty; the API is covered by src/server/today/picks.test.ts). PUT /api/today/mode is the real
 * route, writing profiles.today_mode and app_events in the local stack.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-today-mode.flavor-hunter.test";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const MARKER_LABEL = "has your taste of home pick";

// Device local times. 2026-12-18 is a Friday, 2026-12-19 a Saturday.
const FRIDAY_NOON = new Date(2026, 11, 18, 12, 0);
const SATURDAY_NOON = new Date(2026, 11, 19, 12, 0);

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

/** A made-up pick as POST /api/today/picks answers it (src/server/today/picks.ts TodayPickView). */
function pick(slot: number, homeSlot: number | null) {
  const isHomePick = slot === homeSlot;
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: isHomePick ? "taste_of_home" : null,
    isHomePick,
    dietaryRules: ["dairy_free"],
    notes: [],
    dish: {
      dishId: `e2e-mode-dish-${slot}`,
      name: `Dish ${slot}`,
      variantLabel: null,
      countryCode: "JP",
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: slot <= 3 ? 30 : null,
      homeMakeDifficulty: slot <= 3 ? 1 : null,
      eatOutUs: slot > 3 ? 4 : null,
      hiddenIngredientRisks: null,
    },
  };
}

/** Six picks; `homeSlot` null answers as for a user with no home (AC-02-13). */
function answer(homeSlot: number | null) {
  return {
    sessionId: randomUUID(),
    hunger: "hungry",
    mode: "cook",
    isRefresh: false,
    picks: [1, 2, 3, 4, 5, 6].map((s) => pick(s, homeSlot)),
    home: homeSlot ? { status: "guaranteed", note: null, slot: homeSlot } : { status: "no_home", note: null, slot: null },
    complete: true,
    partial: false,
    empty: false,
    engineVersion: "e2e",
    latencyMs: 9,
  };
}

/** Answers every POST /api/today/picks with `body`; returns the request bodies. */
async function answerPicks(page: Page, body: ReturnType<typeof answer>) {
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/today/picks", async (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: body });
  });
  return bodies;
}

const toggle = (page: Page) => page.getByRole("radiogroup", { name: "Cook at home or eat out" });
const headings = (page: Page) => page.getByRole("article").getByRole("heading");

async function showPicks(page: Page) {
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page.getByRole("article")).toHaveCount(3);
}

async function storedMode(email: string): Promise<string | null> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ today_mode: string | null }>(
      "select p.today_mode from public.profiles p join auth.users u on u.id = p.user_id where u.email = $1",
      [email],
    );
    return rows[0]?.today_mode ?? null;
  });
}

async function modeEvents(email: string): Promise<Record<string, unknown>[]> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ props: Record<string, unknown> }>(
      `select e.props from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name = 'mode_switched' order by e.server_ts`,
      [email],
    );
    return rows.map((r) => r.props);
  });
}

test.describe("Today mode toggle", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("defaults to Eat out on a Saturday; a tapped segment is remembered across sessions and logs mode_switched (AC-02-09)", async ({
    page,
  }) => {
    const email = await newUser(page);
    await page.clock.setFixedTime(SATURDAY_NOON);
    const bodies = await answerPicks(page, answer(null));

    await showPicks(page);
    await expect(toggle(page).getByRole("radio")).toHaveText(["Cook at home", "Eat out"]);
    await expect(toggle(page).getByRole("radio", { name: "Eat out" })).toHaveAttribute("aria-checked", "true");
    await expect(headings(page)).toHaveText(["Dish 4", "Dish 5", "Dish 6"]);
    expect(bodies[0]).toMatchObject({ mode: "eat_out" });
    expect(await storedMode(email)).toBeNull();

    const saved = page.waitForResponse((r) => r.url().endsWith("/api/today/mode") && r.request().method() === "PUT");
    await toggle(page).getByRole("radio", { name: "Cook at home" }).click();
    expect((await saved).status()).toBe(200);
    await expect(headings(page)).toHaveText(["Dish 1", "Dish 2", "Dish 3"]);
    expect(await storedMode(email)).toBe("cook");
    expect(await modeEvents(email)).toEqual([{ to: "cook" }]);

    // A later session on a Saturday still starts on the remembered Cook at home.
    await showPicks(page);
    await expect(toggle(page).getByRole("radio", { name: "Cook at home" })).toHaveAttribute("aria-checked", "true");
    await expect(headings(page)).toHaveText(["Dish 1", "Dish 2", "Dish 3"]);
    expect(bodies[1]).toMatchObject({ mode: "cook" });
  });

  test("defaults to Cook at home on a weekday before 19:00 (AC-02-09)", async ({ page }) => {
    await newUser(page);
    await page.clock.setFixedTime(FRIDAY_NOON);
    await answerPicks(page, answer(null));
    await showPicks(page);
    await expect(toggle(page).getByRole("radio", { name: "Cook at home" })).toHaveAttribute("aria-checked", "true");
    await expect(headings(page)).toHaveText(["Dish 1", "Dish 2", "Dish 3"]);
  });

  test("no home: no Taste of home tag or marker in either segment (AC-02-13)", async ({ page }) => {
    await newUser(page);
    await page.clock.setFixedTime(FRIDAY_NOON);
    await answerPicks(page, answer(null));
    await showPicks(page);
    for (const segment of ["Eat out", "Cook at home"]) {
      await toggle(page).getByRole("radio", { name: segment }).click();
      await expect(page.getByRole("article")).toHaveCount(3);
      await expect(page.getByRole("radio", { name: new RegExp(MARKER_LABEL) })).toHaveCount(0);
      await expect(page.getByTestId("segment-marker")).toHaveCount(0);
      await expect(page.getByText("Taste of home")).toHaveCount(0);
    }
  });

  test.describe("light and dark", () => {
    test.use({ deviceScaleFactor: 1 });

    for (const colorScheme of ["light", "dark"] as const) {
      test(`${colorScheme}: the marker on the other segment says "${MARKER_LABEL}" (AC-02-10); no axe violations`, async ({
        page,
      }, testInfo) => {
        await newUser(page);
        await page.clock.setFixedTime(FRIDAY_NOON);
        await page.emulateMedia({ colorScheme });
        await answerPicks(page, answer(5));
        await showPicks(page);

        // Cook at home is shown; the home pick (slot 5) is in Eat out, which carries the marker.
        const eatOut = toggle(page).getByRole("radio", { name: `Eat out, ${MARKER_LABEL}` });
        await expect(eatOut).toBeVisible();
        await expect(toggle(page).getByTestId("segment-marker")).toHaveCount(1);
        await expect(page.getByText("Taste of home")).toHaveCount(0);
        await page.waitForTimeout(400); // let the cards finish fading in
        const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
        expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
        await toggle(page).scrollIntoViewIfNeeded();
        const shot = await page.screenshot({ path: testInfo.outputPath(`today-mode-marker-${colorScheme}.png`) });
        await testInfo.attach(`today-mode-marker-${colorScheme}`, { body: shot, contentType: "image/png" });

        // Selecting Eat out shows the home pick with its tag; the marker goes.
        await eatOut.click();
        await expect(headings(page)).toHaveText(["Dish 4", "Dish 5", "Dish 6"]);
        await expect(toggle(page).getByTestId("segment-marker")).toHaveCount(0);
        await expect(page.getByRole("radio", { name: new RegExp(MARKER_LABEL) })).toHaveCount(0);
        await expect(page.getByRole("article").nth(1).locator('[data-part="tag"]')).toHaveText("Taste of home");
      });
    }
  });
});
