/**
 * Eat this on Today (issue #70, features 02 and 06): the button turns into "Eating this" with the stamp toast and
 * Undo (AC-02-23), Undo reverts the button and the badge (AC-02-24), a network failure says "Couldn't save. Try
 * again." with no stamp (AC-02-25), the first stamp from a place and a level-up (AC-06-04, AC-06-15), the My Taste
 * dot (AC-06-05), and a dish eaten earlier today stays "Eating this" after a reload.
 *
 * POST /api/today/picks, POST /api/eat-this and POST /api/eat-this/undo are answered by the test (page.route): the
 * local stack's catalog is empty, so no dish would pass the eligibility check. The server side of Eat this (meal log,
 * stamp, undo, events, badge) is covered against the local stack by tests/db/passport.test.ts. GET /api/eat-this
 * (today's meals) is the real route, read with a meal log the test writes.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, type Route, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-eat-this.flavor-hunter.test";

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

/** A made-up pick as POST /api/today/picks answers it, for a user with No pork (diet tags stay on the card). */
function pick(slot: number) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: slot === 1 ? "taste_of_home" : null,
    isHomePick: slot === 1,
    dietaryRules: ["pork_free"],
    notes: [],
    dish: {
      dishId: `e2e-eat-${slot}`,
      name: `Eat Dish ${slot}`,
      variantLabel: null,
      countryCode: slot === 2 ? "XT" : "JP",
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: slot <= 3 ? 25 : null,
      homeMakeDifficulty: slot <= 3 ? 1 : null,
      eatOutUs: slot > 3 ? 4 : null,
      hiddenIngredientRisks: null,
    },
  };
}

const PICKS = {
  sessionId: randomUUID(),
  hunger: "hungry",
  mode: "cook",
  isRefresh: false,
  picks: [1, 2, 3, 4, 5, 6].map(pick),
  home: { status: "guaranteed", note: null, slot: 1 },
  complete: true,
  partial: false,
  empty: false,
  engineVersion: "e2e",
  latencyMs: 12,
};

const MEAL_ID = "00000000-0000-4000-b000-0000000000e2";

function eatResult(dishId: string, over: Record<string, unknown> = {}) {
  return {
    result: {
      mealLogId: MEAL_ID,
      dishId,
      eatenAt: new Date().toISOString(),
      count: 1,
      newStamp: true,
      firstStamp: false,
      firstForPlace: false,
      place: { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
      levelUp: null,
      ...over,
    },
  };
}

/** Routes the Eat this POSTs; `eat` decides each answer. Returns the request bodies. */
async function routeEatThis(page: Page, eat: (route: Route, body: { dishId: string }) => Promise<void>) {
  const bodies = { eat: [] as Record<string, unknown>[], undo: [] as Record<string, unknown>[] };
  await page.route("**/api/eat-this/undo", async (route) => {
    bodies.undo.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: { result: { mealLogId: MEAL_ID, dishId: "x", count: 0 } } });
  });
  await page.route("**/api/eat-this", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { dishId: string };
    bodies.eat.push(body);
    await eat(route, body);
  });
  return bodies;
}

async function openPicks(page: Page) {
  await page.route("**/api/today/picks", (route) => route.fulfill({ json: PICKS }));
  // A weekday before 19:00, so Cook at home is the default segment whatever the real date (AC-02-09).
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page.getByRole("article")).toHaveCount(3);
}

const card = (page: Page, slot: number) => page.getByRole("article").filter({ hasText: `Eat Dish ${slot}` });
const toast = (page: Page) => page.locator("[data-toast]");
const badge = (page: Page) => page.getByTestId("tab-badge");

test.describe("Eat this", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Eat this: 'Eating this' with the stamp toast, the My Taste dot; Undo reverts button and dot (AC-02-23, AC-02-24, AC-06-05)", async ({
    page,
  }) => {
    await newUser(page);
    const bodies = await routeEatThis(page, (route, body) => route.fulfill({ json: eatResult(body.dishId) }));
    await openPicks(page);

    const first = card(page, 1);
    await first.getByRole("button", { name: "Eat this" }).click();
    await expect(first.getByRole("button", { name: "Eating this" })).toHaveAttribute("aria-disabled", "true");
    await expect(toast(page)).toContainText("Stamped! Eat Dish 1 added to your Passport.");
    await expect(badge(page)).toHaveCount(1);
    await expect(page.getByRole("link", { name: "My Taste, new" })).toBeVisible();
    // Diet tags stay on the card (AC-07-14).
    await expect(first.getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText(["No pork"]);
    expect(bodies.eat[0]).toMatchObject({
      dishId: "e2e-eat-1",
      source: "today",
      today: { segment: "cook", slot: 1, isHomePick: true, tag: "taste_of_home" },
    });

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(first.getByRole("button", { name: "Eat this" })).not.toHaveAttribute("aria-disabled");
    await expect(badge(page)).toHaveCount(0);
    expect(bodies.undo).toEqual([{ mealLogId: MEAL_ID }]);
  });

  test("done state: Matcha fill, on-Matcha check and 'Eating this', aria-disabled, in light and dark (DESIGN 5.2, C15)", async ({
    page,
  }, testInfo) => {
    await newUser(page);
    let release!: () => void;
    const saved = new Promise<void>((resolve) => (release = resolve));
    await routeEatThis(page, async (route, body) => {
      await saved;
      await route.fulfill({ json: eatResult(body.dishId) });
    });
    await openPicks(page);

    const first = card(page, 1);
    await first.getByRole("button", { name: "Eat this" }).click();
    // Saving: disabled "Eating this", not yet the done state (no stamp is shown before it is saved).
    const button = first.getByRole("button", { name: "Eating this" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).not.toHaveAttribute("data-state", "done");
    release();
    await expect(button).toHaveAttribute("data-state", "done");
    await expect(button.locator("svg")).toHaveCount(1);

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      const [bg, fg, matcha, onMatcha] = await button.evaluate((el) => {
        // Resolve the tokens to computed colours through a probe, so the comparison is colour to colour.
        const probe = document.createElement("span");
        document.body.append(probe);
        probe.style.color = "var(--color-matcha)";
        const m = getComputedStyle(probe).color;
        probe.style.color = "var(--color-on-matcha)";
        const o = getComputedStyle(probe).color;
        probe.remove();
        const cs = getComputedStyle(el);
        return [cs.backgroundColor, cs.color, m, o];
      });
      expect(bg).toBe(matcha);
      expect(fg).toBe(onMatcha);
      await first.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`today-eat-this-done-${colorScheme}.png`) });
    }
  });

  test("network failure: back to 'Eat this', 'Couldn't save. Try again.', no stamp (AC-02-25)", async ({ page }) => {
    await newUser(page);
    await routeEatThis(page, (route) => route.abort("internetdisconnected"));
    await openPicks(page);

    const second = card(page, 2);
    await second.getByRole("button", { name: "Eat this" }).click();
    await expect(toast(page)).toHaveText("Couldn't save. Try again.");
    await expect(second.getByRole("button", { name: "Eat this" })).not.toHaveAttribute("aria-disabled");
    await expect(page.getByText(/Stamped!/)).toHaveCount(0);
    await expect(badge(page)).toHaveCount(0);
  });

  test("first stamp from a place, then the level toast once the stamp toast closes (AC-06-04, AC-06-15)", async ({
    page,
  }) => {
    await newUser(page);
    await routeEatThis(page, (route, body) =>
      route.fulfill({
        json: eatResult(body.dishId, {
          firstForPlace: true,
          place: { iso2: "XT", displayName: "Testland, North", flag: null },
          levelUp: { level: 2, name: "Taster" },
        }),
      }),
    );
    await openPicks(page);

    await card(page, 2).getByRole("button", { name: "Eat this" }).click();
    await expect(toast(page)).toContainText("Stamped! First stamp from Testland, North.");
    await expect(page.getByText("You're now a Taster.")).toHaveCount(0);
    // One toast at a time: the level toast comes after the stamp toast's 5 s.
    await expect(toast(page)).toHaveText("You're now a Taster.", { timeout: 8_000 });
  });

  test("a dish eaten earlier today stays 'Eating this' after a reload (AC-02-23)", async ({ page }) => {
    const email = await newUser(page);
    await withDb((db) =>
      db.query(
        `insert into public.meal_logs (user_id, dish_id, source)
         select id, 'e2e-eat-3', 'today' from auth.users where email = $1`,
        [email],
      ),
    );
    await openPicks(page);
    await expect(card(page, 3).getByRole("button", { name: "Eating this" })).toHaveAttribute("aria-disabled", "true");
    await expect(card(page, 1).getByRole("button", { name: "Eat this" })).not.toHaveAttribute("aria-disabled");
  });
});
