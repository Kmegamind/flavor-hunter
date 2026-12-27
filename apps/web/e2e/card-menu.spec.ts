/**
 * Today card menu (issue #71; docs/features/02-today.md AC-02-26 to AC-02-28, 04-feedback.md AC-04-10, AC-04-11,
 * AC-04-13): each action and its Undo, Not for me replacing the card with the Taste of home guarantee kept, and Share
 * sending the dish name and place only.
 *
 * POST /api/today/picks is answered by the test with made-up picks (the local stack's catalog is empty). Too spicy,
 * Too mild, Too heavy and Save for later go to the real POST /api/signals and /api/signals/undo, and the test reads
 * user_signals and app_events back. Not for me's replacement needs eligible catalog dishes, so its answer is made up
 * here; the server side (re-check, guarantee, eligibility) is covered by src/server/signals/card-signals.test.ts.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-card-menu.flavor-hunter.test";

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

/** A made-up pick as POST /api/today/picks answers it; slot 1 is the Taste of home pick (JP). */
function pick(slot: number, name: string, home = false) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: home ? "taste_of_home" : null,
    isHomePick: home,
    dietaryRules: ["dairy_free"],
    notes: [],
    dish: {
      dishId: `e2e-menu-${slot}-${name.toLowerCase().replace(/\W+/g, "-")}`,
      name,
      variantLabel: null,
      countryCode: home ? "JP" : "XT",
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
  };
}

const SESSION = randomUUID();
const PICKS = [
  pick(1, "Home noodles", true),
  pick(2, "Dish two"),
  pick(3, "Dish three"),
  pick(4, "Dish four"),
  pick(5, "Dish five"),
  pick(6, "Dish six"),
];

async function showPicks(page: Page) {
  await page.route("**/api/today/picks", (route) =>
    route.fulfill({
      json: {
        sessionId: SESSION,
        hunger: "hungry",
        mode: "cook",
        isRefresh: false,
        picks: PICKS,
        home: { status: "guaranteed", note: null, slot: 1 },
        complete: true,
        partial: false,
        empty: false,
        engineVersion: "e2e",
        latencyMs: 5,
      },
    }),
  );
  // A weekday before 19:00, so Cook at home is the default segment whatever the real date (AC-02-09).
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(cards(page)).toHaveCount(3);
}

const cards = (page: Page) => page.getByRole("article");
const toast = (page: Page) => page.locator("[data-toast]");

async function choose(page: Page, dish: string, action: string) {
  await page.getByRole("button", { name: `More for ${dish}` }).click();
  await page.getByRole("menuitem", { name: action }).click();
}

async function signalsOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{
      kind: string;
      dish_id: string;
      dimension: string | null;
      source: string;
      undone: boolean;
    }>(
      `select s.kind, s.dish_id, s.dimension, s.source, s.undone_at is not null as undone
         from public.user_signals s join auth.users u on u.id = s.user_id
        where u.email = $1 order by s.created_at`,
      [email],
    );
    return rows;
  });
}

async function eventsOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ event_name: string; props: Record<string, unknown> }>(
      `select e.event_name, e.props from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name like 'card_signal%' order by e.server_ts`,
      [email],
    );
    return rows;
  });
}

test.describe("Today card menu", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  // The groups and items this batch needs (AC-02-26 revised 2026-12-23, DESIGN 5.10); the rest of the list is #251's.
  // Round 2 (coordinator 2026-12-27): no "Has something I don't eat" or "Not the version I know" in the Today menu yet.
  test("the menu offers the AC-02-26 actions; Escape closes it (AC-02-26)", async ({ page }) => {
    await newUser(page);
    await showPicks(page);
    const button = page.getByRole("button", { name: "More for Dish two" });
    await button.click();
    const groups = page.getByRole("menu").getByRole("group");
    await expect(groups).toHaveCount(4);
    await expect(groups.nth(0).getByRole("menuitem")).toHaveText(["Not for me"]);
    const chips = await groups.nth(1).getByRole("menuitem").allTextContents();
    expect(chips.slice(0, 2)).toEqual(["Too spicy", "Too sweet"]);
    await expect(page.getByRole("menuitem", { name: "Has something I don't eat" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Not the version I know" })).toHaveCount(0);
    await expect(groups.nth(2).getByRole("menuitem", { name: "Share" })).toHaveCount(1);
    await expect(groups.nth(3).getByRole("menuitem")).toHaveText(["Report this reason"]);
    await expect(page.getByRole("menuitem", { name: "Not for me" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Too spicy" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test("Too spicy, Too mild, Too heavy and Save for later store a card signal, keep the card, and Undo undoes it (AC-04-10)", async ({
    page,
  }) => {
    const email = await newUser(page);
    await showPicks(page);
    const dish = PICKS[1].dish;
    const steps = [
      // AC-02-36: exactly "Noted: {chip}." (checked below: no longer sentence after it).
      ["Too spicy", "Noted: too spicy.", "too_spicy"],
      ["Too mild", "Noted: too mild. We'll bring more heat.", "too_mild"],
      ["Too heavy", "Noted: too heavy. We'll keep it lighter.", "too_heavy"],
      ["Save for later", "Saved to Want to try.", "save"],
    ] as const;
    for (const [action, message] of steps) {
      await choose(page, dish.name, action);
      await expect(toast(page)).toContainText(message);
      if (action === "Too spicy") await expect(toast(page)).not.toContainText("keep the heat lower");
      await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Dish two", "Dish three"]);
      const undone = page.waitForResponse((r) => r.url().endsWith("/api/signals/undo") && r.ok());
      await toast(page).getByRole("button", { name: "Undo" }).click();
      await undone;
      await expect(toast(page)).toHaveCount(0);
    }

    expect(await signalsOf(email)).toEqual([
      { kind: "too_much", dish_id: dish.dishId, dimension: "chili_heat", source: "card", undone: true },
      { kind: "too_little", dish_id: dish.dishId, dimension: "chili_heat", source: "card", undone: true },
      { kind: "too_much", dish_id: dish.dishId, dimension: "richness", source: "card", undone: true },
      { kind: "positive", dish_id: dish.dishId, dimension: null, source: "card", undone: true },
    ]);
    expect(await eventsOf(email)).toEqual(
      steps.flatMap(([, , signal]) => [
        { event_name: "card_signal", props: { dish_id: dish.dishId, signal, segment: "cook" } },
        { event_name: "card_signal_undone", props: { dish_id: dish.dishId, signal } },
      ]),
    );
  });

  test("Not for me replaces the card in the same segment, keeps the Taste of home pick, and Undo brings the dish back (AC-02-27, AC-04-11)", async ({
    page,
  }) => {
    await newUser(page);
    const sent: Record<string, unknown>[] = [];
    // The only home pick (slot 1) is replaced by another home dish, as the server's re-check guarantees.
    const replacement = pick(1, "Other home dish", true);
    await page.route("**/api/signals", async (route) => {
      sent.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { signalId: "e2e-signal", replacement } });
    });
    // Issue #227 (AC-02-36): Undo shows the old dish as the server re-checked it (`restored`), never the remembered copy.
    await page.route("**/api/signals/undo", (route) => route.fulfill({ json: { signalId: "e2e-signal", restored: PICKS[0] } }));
    await showPicks(page);

    await choose(page, "Home noodles", "Not for me");
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.");
    await expect(cards(page).getByRole("heading")).toHaveText(["Other home dish", "Dish two", "Dish three"]);
    await expect(cards(page).first().locator('[data-part="tag"]')).toHaveText("Taste of home");
    // Diet tags stay on the replacement card (AC-07-14).
    await expect(cards(page).first().getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText([
      "No dairy",
    ]);
    expect(sent).toEqual([
      { signal: "not_for_me", dishId: PICKS[0].dish.dishId, segment: "cook", slot: 1, sessionId: SESSION },
    ]);

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Dish two", "Dish three"]);
  });

  test("Too mild at the heat ceiling points to My rules (AC-04-13)", async ({ page }) => {
    await newUser(page);
    await page.route("**/api/signals", (route) => route.fulfill({ json: { signalId: "e2e-signal", heatHint: true } }));
    await showPicks(page);
    await choose(page, "Dish two", "Too mild");
    await expect(toast(page)).toContainText("Noted: too mild. We'll bring more heat.");
    await expect(toast(page)).toContainText("Want more heat? Change it in My rules.", { timeout: 8_000 });
    await expect(toast(page).getByRole("button", { name: "My rules" })).toBeVisible();
  });

  test("Share opens the share sheet with the dish name and place only (AC-02-28, AC-09-10)", async ({ page }) => {
    const email = await newUser(page);
    await page.addInitScript(() => {
      const shared: unknown[] = [];
      (window as unknown as { __shared: unknown[] }).__shared = shared;
      Object.defineProperty(navigator, "share", {
        value: async (data: unknown) => void shared.push(data),
        configurable: true,
      });
    });
    await showPicks(page);
    await choose(page, "Dish two", "Share");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared))
      .toEqual([{ title: "Dish two", text: "Dish two, from Testland, North." }]);
    const text = JSON.stringify(await page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared));
    expect(text).not.toContain(email);
    expect(text).not.toContain("dairy");
    expect(await signalsOf(email)).toEqual([]);
  });
});
