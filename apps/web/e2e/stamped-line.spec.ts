/**
 * Issue #226: the Today card's "Stamped · {place}" line and the Eat this checkmark draw-on (AC-02-35, AC-02-24;
 * DESIGN 5.2, 5.7 item 8, 7 motion 9 `confirm`), and the new stamp's ring draw-on on My Taste (AC-06-05; DESIGN 5.14,
 * 7 motion 10 `stamp-in`). Both motions use their DESIGN tokens (read from the page, never a number in this file
 * except the DESIGN values the tokens must hold), and under Reduce Motion they end at once with the end state shown
 * (DESIGN 7 rule 2). The motions are found by `data-motion="confirm"` / `data-motion="stamp-in"` (the hook the Vitest
 * tests share).
 *
 * POST /api/today/picks, POST /api/eat-this and POST /api/eat-this/undo are answered by the test (page.route), as in
 * e2e/eat-this.spec.ts; GET /api/eat-this (today's meals) is the real route. Place names come from the stack's places
 * table (seeded by e2e/global-setup.ts), read here from the database, never written in this file (AC-06-12).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-stamped-line.flavor-hunter.test";
const DOT = "\u00b7";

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

/** The places-table display name of `iso2`. */
const placeName = (iso2: string) =>
  withDb(async (db) => {
    const { rows } = await db.query<{ display_name: string }>("select display_name from public.places where iso2 = $1", [
      iso2,
    ]);
    expect(rows, `places table has no ${iso2} row (e2e/global-setup.ts)`).toHaveLength(1);
    return rows[0].display_name;
  });

/** A made-up pick: slot 1 is from JP (a flag), slot 2 from XT (no flag), slot 3 has no country. */
function pick(slot: number) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: `e2e-stamped-${slot}`,
      name: `Line Dish ${slot}`,
      variantLabel: null,
      countryCode: slot === 1 ? "JP" : slot === 2 ? "XT" : null,
      region: "E2E Stamped Region",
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

const MEAL_ID = "00000000-0000-4000-b000-000000000226";

/** Routes the Eat this POSTs; each eat waits for `gate` (if given). The answer carries no place on purpose. */
async function routeEatThis(page: Page, gate?: Promise<void>) {
  await page.route("**/api/eat-this/undo", (route) =>
    route.fulfill({ json: { result: { mealLogId: MEAL_ID, dishId: "x", count: 0 } } }),
  );
  await page.route("**/api/eat-this", async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { dishId: string };
    await gate;
    await route.fulfill({
      json: {
        result: {
          mealLogId: MEAL_ID,
          dishId: body.dishId,
          eatenAt: new Date().toISOString(),
          count: 1,
          newStamp: false,
          firstStamp: false,
          firstForPlace: false,
          place: null,
          levelUp: null,
        },
      },
    });
  });
}

async function openPicks(page: Page) {
  await page.route("**/api/today/picks", (route) => route.fulfill({ json: PICKS }));
  // A weekday before 19:00, so Cook at home is the default segment whatever the real date (AC-02-09).
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page.getByRole("article")).toHaveCount(3);
}

const card = (page: Page, slot: number) => page.getByRole("article").filter({ hasText: `Line Dish ${slot}` });

/** The spoken text (aria-hidden parts removed) of the card's "Stamped" line, or null when there is none. */
const stampedLine = (article: Locator) =>
  article.evaluate((root) => {
    const spoken = (el: Element) => {
      const copy = el.cloneNode(true) as Element;
      for (const h of copy.querySelectorAll('[aria-hidden="true"]')) h.remove();
      return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
    };
    const hits = [...root.querySelectorAll("*")].filter((el) => /^Stamped\b/.test(spoken(el)));
    const lines = hits.filter((el) => !hits.some((o) => o !== el && el.contains(o)));
    return lines.length === 1 ? spoken(lines[0]) : lines.length === 0 ? null : `${lines.length} lines`;
  });

interface Timing {
  /** Animation or transition durations in ms that actually run on the element (named animation / real property). */
  readonly durations: number[];
  readonly easings: string[];
  /** The token values the motion must use, resolved on the page. */
  readonly tokenDuration: number;
  readonly tokenEasing: string;
}

/** How the element moves, read from its computed style, and the resolved values of the two tokens. */
const motionTiming = (el: Locator, durationToken: string) =>
  el.evaluate((node, token): Timing => {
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
    // Resolve the tokens through a probe, so the comparison is computed value to computed value.
    const probe = document.createElement("span");
    probe.style.transitionDuration = `var(${token})`;
    probe.style.transitionTimingFunction = "var(--ease-emphasized)";
    document.body.append(probe);
    const p = getComputedStyle(probe);
    const tokenDuration = ms(p.transitionDuration);
    const tokenEasing = p.transitionTimingFunction;
    probe.remove();
    return { durations, easings, tokenDuration, tokenEasing };
  }, durationToken);

const check = (article: Locator) => article.getByRole("button", { name: "Eating this" }).locator('[data-motion="confirm"]');

test.describe("Stamped line and check draw-on on Today (AC-02-35)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("saved Eat this: the check draws on over --duration-confirm / --ease-emphasized, then 'Stamped · {place}'; Undo removes it (AC-02-35, AC-02-24)", async ({
    page,
  }, testInfo) => {
    await newUser(page);
    const xt = await placeName("XT");
    let release!: () => void;
    await routeEatThis(page, new Promise<void>((r) => (release = r)));
    await openPicks(page);

    const second = card(page, 2);
    await second.getByRole("button", { name: "Eat this" }).click();
    // Saving: no line, no check yet.
    await expect(second.getByRole("button", { name: "Eating this" })).not.toHaveAttribute("data-state", "done");
    expect(await stampedLine(second)).toBeNull();
    release();

    await expect(second.getByRole("button", { name: "Eating this" })).toHaveAttribute("data-state", "done");
    await expect(check(second)).toHaveCount(1);
    const t = await motionTiming(check(second), "--duration-confirm");
    expect(t.tokenDuration, "--duration-confirm is not 300 ms (DESIGN 7)").toBe(300);
    expect(t.tokenEasing).toBe("cubic-bezier(0.2, 0, 0, 1)");
    expect(t.durations, "the check has no draw-on motion").toEqual([t.tokenDuration]);
    expect(t.easings).toEqual([t.tokenEasing]);
    await expect(check(second)).toBeVisible();

    // The line: exact DESIGN wording with the places-table name (XT has no flag: the map-pin mark).
    await expect.poll(() => stampedLine(second)).toBe(`Stamped ${DOT} ${xt}`);
    await second.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("today-stamped-line-light.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: testInfo.outputPath("today-stamped-line-dark.png") });

    await page.locator("[data-toast]").getByRole("button", { name: "Undo" }).click();
    await expect(second.getByRole("button", { name: "Eat this" })).not.toHaveAttribute("aria-disabled");
    await expect.poll(() => stampedLine(second)).toBeNull();
  });

  test("a dish eaten earlier today (a fresh page load): the line and a complete check, no draw-on (AC-02-35)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    const jp = await placeName("JP");
    await withDb((db) =>
      db.query(`insert into public.meal_logs (user_id, dish_id, source) values ($1, 'e2e-stamped-1', 'today')`, [userId]),
    );
    // openPicks loads /today afresh: the meal is known only from the server's read of today's meals.
    await openPicks(page);
    const first = card(page, 1);
    await expect(first.getByRole("button", { name: "Eating this" })).toHaveAttribute("data-state", "done");
    await expect.poll(() => stampedLine(first)).toBe(`Stamped ${DOT} ${jp}`);
    await expect(first.getByRole("button", { name: "Eating this" }).locator("svg")).toBeVisible();
    await expect(check(first)).toHaveCount(0);
  });

  test("Reduce Motion: the check and the line appear complete at once (DESIGN 7 motion 9 fallback)", async ({
    page,
  }, testInfo) => {
    await newUser(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await routeEatThis(page);
    await openPicks(page);

    const third = card(page, 3);
    await third.getByRole("button", { name: "Eat this" }).click();
    await expect(third.getByRole("button", { name: "Eating this" })).toHaveAttribute("data-state", "done");
    await expect(third.getByRole("button", { name: "Eating this" }).locator("svg")).toBeVisible();
    // No country: the line names the dish's region (AC-06-11).
    await expect.poll(() => stampedLine(third)).toBe(`Stamped ${DOT} E2E Stamped Region`);
    // Whatever the check carries, nothing runs longer than the global 1 ms cut.
    const marked = await check(third).count();
    if (marked > 0) {
      const t = await motionTiming(check(third), "--duration-confirm");
      for (const d of t.durations) expect(d).toBeLessThanOrEqual(1);
    }
    await page.screenshot({ path: testInfo.outputPath("today-stamped-line-reduce-motion.png") });
  });
});

test.describe("stamp-in on My Taste (AC-06-05, DESIGN 5.14)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  const ring = (page: Page) =>
    page.getByRole("list", { name: "Recent stamps" }).locator('li[data-new=true] [data-motion="stamp-in"]');

  test("a new stamp's accent ring draws on once over --duration-stamp / --ease-emphasized; under Reduce Motion it is complete at once", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    const [a, b] = ANNOTATION_SET.slice(0, 2).map((d) => d.dishId);
    const eat = (dishId: string) =>
      withDb((db) =>
        db.query(`insert into public.meal_logs (user_id, dish_id, source) values ($1, $2, 'today')`, [userId, dishId]),
      );
    await eat(a);

    await page.goto("/my-taste");
    await expect(ring(page)).toHaveCount(1);
    const t = await motionTiming(ring(page), "--duration-stamp");
    expect(t.tokenDuration, "--duration-stamp is not 450 ms (DESIGN 7)").toBe(450);
    expect(t.tokenEasing).toBe("cubic-bezier(0.2, 0, 0, 1)");
    expect(t.durations, "the ring has no draw-on motion").toEqual([t.tokenDuration]);
    expect(t.easings).toEqual([t.tokenEasing]);
    await expect(ring(page)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("my-taste-stamp-in-light.png") });

    // Once: the next visit draws no ring.
    await page.goto("/my-taste");
    await expect(page.getByRole("list", { name: "Recent stamps" }).getByRole("listitem")).toHaveCount(1);
    await expect(page.locator('[data-motion="stamp-in"]')).toHaveCount(0);

    // Reduce Motion: the ring is there complete, nothing runs longer than the global 1 ms cut.
    await eat(b);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.goto("/my-taste");
    await expect(ring(page)).toHaveCount(1);
    await expect(ring(page)).toBeVisible();
    for (const d of (await motionTiming(ring(page), "--duration-stamp")).durations) expect(d).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath("my-taste-stamp-in-reduce-motion-dark.png") });
  });
});

/**
 * Owner answer #226 Q2 (coordinator default 2026-12-26; AC-06-05): the first visit to either My Taste or the full
 * Passport marks a new stamp seen. The ring plays once, on whichever of the two is visited first; the other does not
 * play it again. Under Reduce Motion the Passport shows the final ring with no animation. Same `data-motion="stamp-in"`
 * contract as above.
 */
test.describe("stamp-in on the first visit to My Taste or Passport (AC-06-05)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  const myTasteRing = (page: Page) =>
    page.getByRole("list", { name: "Recent stamps" }).locator('li[data-new=true] [data-motion="stamp-in"]');
  const passportRing = (page: Page) => page.locator('li[data-new=true] [data-motion="stamp-in"]');
  const anyRing = (page: Page) => page.locator('[data-motion="stamp-in"]');

  const eat = (userId: string, dishId: string) =>
    withDb((db) =>
      db.query(`insert into public.meal_logs (user_id, dish_id, source) values ($1, $2, 'today')`, [userId, dishId]),
    );

  /** Opens the full Passport and waits until its stamps are drawn. */
  async function openPassport(page: Page, stamps: number) {
    await page.goto("/my-taste/passport");
    await expect(page.getByRole("heading", { level: 1, name: "Passport" })).toBeVisible();
    await expect(page.locator("main li").filter({ has: page.getByRole("img") })).toHaveCount(stamps);
  }

  /** Opens My Taste and waits until its recent stamps are drawn. */
  async function openMyTaste(page: Page, stamps: number) {
    await page.goto("/my-taste");
    await expect(page.getByRole("list", { name: "Recent stamps" }).getByRole("listitem")).toHaveCount(stamps);
  }

  test("Passport first: the ring plays there once over --duration-stamp; a later My Taste or Passport visit plays none", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    await eat(userId, ANNOTATION_SET[0].dishId);

    await openPassport(page, 1);
    await expect(passportRing(page), "the first Passport visit after a new stamp draws no ring").toHaveCount(1);
    const t = await motionTiming(passportRing(page), "--duration-stamp");
    expect(t.durations, "the Passport ring has no draw-on motion").toEqual([t.tokenDuration]);
    expect(t.easings).toEqual([t.tokenEasing]);
    await expect(passportRing(page)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("passport-stamp-in-light.png") });

    await openMyTaste(page, 1);
    await expect(anyRing(page), "My Taste plays the ring again after the Passport visit marked the stamp seen").toHaveCount(0);

    await openPassport(page, 1);
    await expect(anyRing(page), "the Passport plays the ring a second time").toHaveCount(0);
  });

  test("My Taste first: the ring plays there once; a later Passport visit plays none", async ({ page }) => {
    const userId = await newUser(page);
    await eat(userId, ANNOTATION_SET[0].dishId);

    await openMyTaste(page, 1);
    await expect(myTasteRing(page)).toHaveCount(1);

    await openPassport(page, 1);
    await expect(anyRing(page), "the Passport plays the ring after My Taste marked the stamp seen").toHaveCount(0);

    await openMyTaste(page, 1);
    await expect(anyRing(page)).toHaveCount(0);
  });

  test("Reduce Motion on the Passport: the new stamp's ring is shown complete, with no animation", async ({
    page,
  }, testInfo) => {
    const userId = await newUser(page);
    await eat(userId, ANNOTATION_SET[0].dishId);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });

    await openPassport(page, 1);
    await expect(passportRing(page), "the first Passport visit after a new stamp draws no ring").toHaveCount(1);
    await expect(passportRing(page)).toBeVisible();
    for (const d of (await motionTiming(passportRing(page), "--duration-stamp")).durations) {
      expect(d, "the Passport ring animates under Reduce Motion").toBeLessThanOrEqual(1);
    }
    await page.screenshot({ path: testInfo.outputPath("passport-stamp-in-reduce-motion-dark.png") });
  });
});
