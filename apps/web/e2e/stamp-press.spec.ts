/**
 * Issue #230: the stamp press on the Today card's Stamped line and Share on the level-up toast (06 AC-06-18,
 * AC-06-15; 05 AC-05-04; DESIGN 5.11, 5.14, 7 motion 11 `stamp-press`, token `--duration-press`). Written before the
 * code (test writer, issue #230).
 *
 * - A saved Eat this that is the first stamp from a new place plays one press on the stamp mark, over
 *   `--duration-press` (400 ms) / `--ease-emphasized`, once; an ordinary Eat this plays none; under Reduce Motion the
 *   mark appears still (nothing runs longer than the global 1 ms cut). The press is found by
 *   `data-motion="stamp-press"` (the hook the Vitest test src/features/eat-this/stamp-press.test.tsx shares).
 * - A level-up shows "You're now a {level}." with a Share button after the stamp toast; Share sends exactly the
 *   identity-card text the eat answer carries (`levelUp.shareText`; built on the server, eat-this.test.ts).
 *
 * POST /api/today/picks and POST /api/eat-this are answered by the test (page.route), as in e2e/stamped-line.spec.ts.
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-stamp-press.flavor-hunter.test";
const SHARE_TEXT = "My taste: Hot & sour broth. Level 2 \u00b7 Taster on Flavor Hunter.";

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

async function newUser(page: Page): Promise<void> {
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
}

function pick(slot: number) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: `e2e-press-${slot}`,
      name: `Press Dish ${slot}`,
      variantLabel: null,
      countryCode: "JP",
      region: "E2E Press Region",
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
  home: { status: "no_home", note: null, slot: null },
  complete: true,
  partial: false,
  empty: false,
  engineVersion: "e2e",
  latencyMs: 12,
};

type Facts = { firstForPlace: boolean; levelUp: boolean };

/** Answers each Eat this with `facts(n)` for the n-th eat (0-based). */
async function routeEatThis(page: Page, facts: (n: number) => Facts) {
  let n = 0;
  await page.route("**/api/eat-this/undo", (route) =>
    route.fulfill({ json: { result: { mealLogId: randomUUID(), dishId: "x", count: 0 } } }),
  );
  await page.route("**/api/eat-this", async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { dishId: string };
    const f = facts(n++);
    await route.fulfill({
      json: {
        result: {
          mealLogId: randomUUID(),
          dishId: body.dishId,
          eatenAt: new Date().toISOString(),
          count: 1,
          newStamp: true,
          firstStamp: false,
          firstForPlace: f.firstForPlace,
          place: { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
          levelUp: f.levelUp ? { level: 2, name: "Taster", shareText: SHARE_TEXT } : null,
        },
      },
    });
  });
}

async function openPicks(page: Page) {
  await page.route("**/api/today/picks", (route) => route.fulfill({ json: PICKS }));
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page.getByRole("article")).toHaveCount(3);
}

const card = (page: Page, slot: number) => page.getByRole("article").filter({ hasText: `Press Dish ${slot}` });
const press = (scope: Locator | Page) => scope.locator('[data-motion="stamp-press"]');

/** Durations (ms) of animations / transitions that run on the element, and the resolved token values. */
const motionTiming = (el: Locator) =>
  el.evaluate((node) => {
    const ms = (s: string) => (s.trim().endsWith("ms") ? parseFloat(s) : parseFloat(s) * 1000);
    const list = (s: string) => s.split(/,(?![^(]*\))/).map((x) => x.trim());
    const cs = getComputedStyle(node);
    const durations: number[] = [];
    const easings: string[] = [];
    const names = list(cs.animationName);
    list(cs.animationDuration).forEach((d, i) => {
      if ((names[i] ?? names[0]) !== "none") {
        durations.push(ms(d));
        easings.push(list(cs.animationTimingFunction)[i] ?? list(cs.animationTimingFunction)[0]);
      }
    });
    const props = list(cs.transitionProperty);
    list(cs.transitionDuration).forEach((d, i) => {
      if (ms(d) > 0 && (props[i] ?? props[0]) !== "none") {
        durations.push(ms(d));
        easings.push(list(cs.transitionTimingFunction)[i] ?? list(cs.transitionTimingFunction)[0]);
      }
    });
    const iterations = list(cs.animationIterationCount);
    const probe = document.createElement("span");
    probe.style.transitionDuration = "var(--duration-press)";
    probe.style.transitionTimingFunction = "var(--ease-emphasized)";
    document.body.append(probe);
    const p = getComputedStyle(probe);
    const tokenDuration = ms(p.transitionDuration);
    const tokenEasing = p.transitionTimingFunction;
    probe.remove();
    return { durations, easings, iterations, tokenDuration, tokenEasing };
  });

test.describe("stamp press and level-up Share (issue #230)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("first stamp from a new place: one press over --duration-press (<= 400 ms); an ordinary eat: none (AC-06-18)", async ({
    page,
  }, testInfo) => {
    await newUser(page);
    await routeEatThis(page, (n) => ({ firstForPlace: n === 0, levelUp: false }));
    await openPicks(page);

    const first = card(page, 1);
    await first.getByRole("button", { name: "Eat this" }).click();
    await expect(first.getByRole("button", { name: "Eating this" })).toHaveAttribute("data-state", "done");
    await expect(press(page)).toHaveCount(1);
    await expect(press(first)).toHaveCount(1);
    const t = await motionTiming(press(first));
    expect(t.tokenDuration, "--duration-press is not 400 ms (DESIGN 7)").toBe(400);
    expect(t.tokenEasing).toBe("cubic-bezier(0.2, 0, 0, 1)");
    expect(t.durations, "the stamp mark has no press motion").toEqual([t.tokenDuration]);
    expect(t.durations[0]).toBeLessThanOrEqual(400);
    expect(t.easings).toEqual([t.tokenEasing]);
    // Once: the animation runs a single iteration.
    for (const it of t.iterations) expect(it === "1" || it === "").toBe(true);
    await page.screenshot({ path: testInfo.outputPath("today-stamp-press-light.png") });

    // An ordinary Eat this (no new place, no level-up): the line shows, no press.
    const second = card(page, 2);
    await second.getByRole("button", { name: "Eat this" }).click();
    await expect(second.getByRole("button", { name: "Eating this" })).toHaveAttribute("data-state", "done");
    await expect(press(second)).toHaveCount(0);
  });

  test("Reduce Motion: the mark appears still (AC-06-18, DESIGN 7)", async ({ page }) => {
    await newUser(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await routeEatThis(page, () => ({ firstForPlace: true, levelUp: false }));
    await openPicks(page);
    const first = card(page, 1);
    await first.getByRole("button", { name: "Eat this" }).click();
    await expect(first.getByRole("button", { name: "Eating this" })).toHaveAttribute("data-state", "done");
    // Either no press is marked, or whatever is marked runs no longer than the global 1 ms cut.
    if ((await press(first).count()) > 0) {
      for (const d of (await motionTiming(press(first))).durations) expect(d).toBeLessThanOrEqual(1);
    }
  });

  test("level-up: the toast 'You're now a Taster.' has Share, which shares exactly the identity text (AC-06-15, AC-05-04)", async ({
    page,
  }, testInfo) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __shared: ShareData[] };
      w.__shared = [];
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async (data: ShareData) => {
          w.__shared.push(data);
        },
      });
    });
    await newUser(page);
    await routeEatThis(page, () => ({ firstForPlace: true, levelUp: true }));
    await openPicks(page);
    const first = card(page, 1);
    await first.getByRole("button", { name: "Eat this" }).click();
    // A level-up also presses (AC-06-18).
    await expect(press(first)).toHaveCount(1);

    const toast = page.locator("[data-toast]");
    await expect(toast).toContainText("You're now a Taster.", { timeout: 10_000 });
    const share = toast.getByRole("button", { name: "Share" });
    await expect(share).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("level-up-share-light.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: testInfo.outputPath("level-up-share-dark.png") });
    await share.click();
    const shared = await page.evaluate(() => (window as unknown as { __shared: ShareData[] }).__shared);
    expect(shared).toEqual([{ title: "My taste on Flavor Hunter", text: SHARE_TEXT }]);
  });
});
