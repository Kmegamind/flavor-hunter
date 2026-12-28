/**
 * Accessibility pass (issue #111; docs/features/02-today.md AC-02-32; docs/DESIGN.md section 8): every screen of the
 * main flow in light and dark has no axe violations (WCAG 2.2 AA, so contrast, names and target sizes included), no
 * icon-only control without a name, and no control with a hit area under 44 x 44 (DESIGN 8); the main flow works with
 * the keyboard alone, with a visible focus ring on every stop; and under Reduce Motion nothing slides, scales or
 * rotates (fades only, DESIGN 7).
 *
 * Screens: welcome and email sign-in, onboarding (steps 1 to 4 and the reveal), Today (first open, picks, Eat out, card
 * menu, Eat this toast), Recipe, Swipe (the real tab and the dev-only /dev/swipe stack with cards, plus the detail
 * sheet), My Taste, Flavors, the three lists, Passport, My rules, Settings and Account. The local stack's catalog holds only the e2e seed dishes, so Today picks, recipes and the onboarding
 * favourites' rows are answered by the test (page.route), as in the feature specs; the AI is never called.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`); without one
 * only the /dev/swipe tests run, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import pg from "pg";

import { snapshot } from "../src/engine/bands/test-fixtures";
import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { answerOnboardingStack, REVEAL_TITLE, stepFiveBar } from "./helpers/onboarding-stack";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-a11y.flavor-hunter.test";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SCHEMES = ["light", "dark"] as const;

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

/**
 * A finished onboarding: a name, one home (a made-up place with no flag), Medium heat, a profile snapshot, meals and
 * a Want to try signal on e2e seed dishes (so My Taste, its lists and the Passport have rows), and a badge.
 */
async function seedOnboardedUser(userId: string): Promise<void> {
  await withDb(async (db) => {
    await db.query(
      `update public.profiles set display_name = 'Maya', onboarding_completed_at = now(), my_taste_badge = true
        where user_id = $1`,
      [userId],
    );
    await db.query("insert into public.user_homes (user_id, place_code, position) values ($1, 'XT', 1)", [userId]);
    await db.query("insert into public.user_heat (user_id, level, numbing) values ($1, 2, 1)", [userId]);
    const snap = snapshot({ sour_ferment: { sweetSpot: 0.95 }, allium_pungent: { sweetSpot: 0.9 } });
    await db.query(
      `insert into public.taste_profile_snapshots (user_id, engine_version, trigger, snapshot)
       values ($1, $2, 'onboarding', $3)`,
      [userId, snap.engineVersion, JSON.stringify(snap)],
    );
    for (const { dishId } of ANNOTATION_SET.slice(0, 3)) {
      await db.query("insert into public.meal_logs (user_id, dish_id, source) values ($1, $2, 'today')", [
        userId,
        dishId,
      ]);
    }
    await db.query(
      "insert into public.user_signals (user_id, kind, dish_id, source) values ($1, 'positive', $2, 'swipe')",
      [userId, ANNOTATION_SET[20].dishId],
    );
  });
}

// ------------------------------------------------------------------------------------------------ made-up answers

const DISH_ID = "e2e-a11y-1/ref";
const MEAL_ID = "00000000-0000-4000-b000-0000000000a1";

function pick(slot: number) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: slot === 1 ? "taste_of_home" : null,
    isHomePick: slot === 1,
    dietaryRules: ["pork_free"],
    notes: slot === 2 ? [{ rule: "pork_free", text: "Ask for it without the pork." }] : [],
    dish: {
      dishId: slot === 1 ? DISH_ID : `e2e-a11y-${slot}/ref`,
      name: `Dish ${slot}`,
      variantLabel: null,
      countryCode: slot === 3 ? "XT" : "JP",
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: slot <= 3 ? 25 : null,
      homeMakeDifficulty: slot <= 3 ? 1 : null,
      eatOutUs: slot > 3 ? 4 : null,
      hiddenIngredientRisks: slot === 2 ? "Broth may be made with pork bones" : null,
    },
    reasonFacts: { texture: "tender", ingredient: "chickpeas", flavor: "deep savory flavors", stillLearning: true },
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
  latencyMs: 5,
};

const RECIPE = {
  status: "ok",
  dish: { dishId: DISH_ID, name: "Dish 1" },
  recipe: {
    totalMin: 45,
    handsOnMin: 20,
    difficulty: "Easy",
    servings: 2,
    tweaks: ["Toned to Medium · 1 chili instead of 3"],
    ingredients: [
      { part: "base", name: "onion", amount: 200, unit: "g", usAmount: 7, usUnit: "oz", checkLabel: false },
      { part: "base", name: "red curry paste", amount: 30, unit: "g", usAmount: 2, usUnit: "tbsp", checkLabel: true },
      { part: "star", name: "chickpeas", amount: 400, unit: "g", usAmount: 14, usUnit: "oz", checkLabel: false },
    ],
    steps: [
      { text: "Soften the onion.", minutes: 5, cue: "until glossy" },
      { text: "Simmer the chickpeas.", minutes: 20, cue: "sauce coats a spoon" },
    ],
    tip: "Mash a few chickpeas to thicken it.",
    serveWith: "Steamed rice",
  },
};

/** Answers every AI-backed or catalog-backed request the screens make on their own with made-up data. */
async function mockApis(page: Page) {
  await page.route("**/api/today/picks", (route) => route.fulfill({ json: { ...PICKS, sessionId: randomUUID() } }));
  await page.route("**/api/reasons", (route) => route.fulfill({ json: { reasons: [] } }));
  await page.route("**/api/recipe", (route) => route.fulfill({ json: RECIPE }));
  // The card back asks for a saved My version first (issue #254, AC-08-26); the made-up picks have none.
  await page.route("**/api/recipe/my-version**", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { status: "none" } }) : route.fulfill({ json: { ok: true } }),
  );
  // Eat this: the made-up picks are not in the catalog, so the meal log is answered too (as in e2e/eat-this.spec.ts).
  await page.route("**/api/eat-this/undo", (route) =>
    route.fulfill({ json: { result: { mealLogId: MEAL_ID, dishId: DISH_ID, count: 0 } } }),
  );
  await page.route("**/api/eat-this", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({
      json: {
        result: {
          mealLogId: MEAL_ID,
          dishId: DISH_ID,
          eatenAt: new Date().toISOString(),
          count: 1,
          newStamp: true,
          firstStamp: false,
          firstForPlace: false,
          place: { iso2: "JP", displayName: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
          levelUp: null,
        },
      },
    });
  });
  await page.route("**/api/favourites/cards", async (route) => {
    const { favourites } = route.request().postDataJSON() as { favourites: { dishId: string }[] };
    const cards = favourites.map((f, i) => ({
      favourite: f,
      name: `Test dish ${i + 1}`,
      variantLabel: null,
      place: i === 0 ? { iso2: "XT", displayName: "Testland, North", flag: null } : null,
      tileHue: 40 * i,
      words: [],
    }));
    await route.fulfill({ json: { cards } });
  });
}

// ------------------------------------------------------------------------------------------------ checks

/** Lets entrance fades and scale-ins finish: axe would otherwise measure half-faded text. */
const settle = (page: Page) => page.waitForTimeout(500);

/** Every axe violation (WCAG 2.2 A and AA) on the page, as "rule: targets", plus icon-only controls with no name. */
async function a11yProblems(page: Page): Promise<string[]> {
  await settle(page);
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  const axe = violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  // Belt and braces for AC-02-32: a visible button or link with no text must carry a name of its own.
  const unnamed = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, a[href], [role="button"], [role="link"], [role="menuitem"]')]
      .filter((el) => el.getClientRects().length > 0 && !el.closest("[hidden], [inert], [aria-hidden='true']"))
      .filter((el) => (el.innerText ?? "").trim() === "")
      .filter((el) => !el.getAttribute("aria-label")?.trim() && !el.getAttribute("aria-labelledby") && !el.title)
      .map((el) => `unnamed icon-only control: ${el.outerHTML.slice(0, 120)}`),
  );
  // DESIGN 5 and 8: every control has a 44 x 44 hit area (stricter than the 24 px of WCAG 2.5.8). A small visible
  // shape may get it from an invisible absolutely placed ::before or ::after. Exempt: links inside a sentence (as in
  // WCAG 2.5.8), and text and search fields, which are 36 high by design (DESIGN 5.5).
  const small = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        'button, a[href], input[type="checkbox"], input[type="radio"], [role="button"], [role="link"], [role="menuitem"], [role="radio"], [role="checkbox"], [role="switch"], [role="tab"]',
      ),
    ]
      .filter((el) => el.getClientRects().length > 0 && !el.closest("[hidden], [inert], [aria-hidden='true'], p"))
      .map((el) => {
        const r = el.getBoundingClientRect();
        let [w, h] = [r.width, r.height];
        for (const pseudo of ["::before", "::after"]) {
          const ps = getComputedStyle(el, pseudo);
          if (ps.content === "none" || ps.position !== "absolute") continue;
          w = Math.max(w, parseFloat(ps.width) || 0);
          h = Math.max(h, parseFloat(ps.height) || 0);
        }
        return { el, w: Math.round(w), h: Math.round(h) };
      })
      .filter(({ w, h }) => w < 44 || h < 44)
      .map(
        ({ el, w, h }) =>
          `target under 44 x 44: ${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.innerText || "").trim().slice(0, 30)}" ${w} x ${h}`,
      ),
  );
  return [...axe, ...unnamed, ...small];
}

/** Scans the page and records any problem under the screen's name, so one run lists every screen at once. */
function scanner(page: Page, colorScheme: string) {
  const found: string[] = [];
  return {
    found,
    async scan(screen: string) {
      for (const p of await a11yProblems(page)) found.push(`[${screen}, ${colorScheme}] ${p}`);
      const shot = await page.screenshot({ path: test.info().outputPath(`${screen}-${colorScheme}.png`) });
      await test.info().attach(`${screen}-${colorScheme}`, { body: shot, contentType: "image/png" });
    },
  };
}

/** Whether the focused element shows a focus indicator: an outline, a ring (box shadow) or a filled background. */
async function focusIndicator(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const s = getComputedStyle(el);
    const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
    // A ring is a box shadow that is both visible (not a transparent colour) and has some size.
    const ring = s.boxShadow
      .split(/,(?![^(]*\))/)
      .some((sh) => sh.trim() !== "none" && !/rgba\([^)]*,\s*0\)/.test(sh) && /[1-9]/.test(sh.replace(/rgba?\([^)]*\)/g, "")));
    // Menu items use a filled row instead of a ring (DESIGN 5.10).
    const filled = el.getAttribute("role") === "menuitem" && s.backgroundColor !== "rgba(0, 0, 0, 0)";
    if (outline || ring || filled) return null;
    return `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""} "${(
      el.getAttribute("aria-label") ||
      el.innerText ||
      ""
    )
      .trim()
      .slice(0, 40)}"`;
  });
}

/**
 * Presses Tab until `target` has focus (at most `max` presses), checking at every stop that the focused control
 * shows a focus indicator; returns the stops that showed none.
 */
async function tabTo(page: Page, target: Locator, max = 60): Promise<string[]> {
  const missing: string[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const lost = await focusIndicator(page);
    if (lost) missing.push(lost);
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return missing;
  }
  throw new Error(`Tab never reached ${target}`);
}

/**
 * Records, on every animation frame from page load on, the running animations and transitions that move, scale or
 * rotate something for longer than 1 ms (Reduce Motion allows fades only, DESIGN 7).
 */
async function watchMotion(page: Page) {
  await page.addInitScript(() => {
    // Kept in sessionStorage, so the record survives a full page load (this script runs again on every load).
    const STORAGE_NAME = "e2e-a11y-moving";
    const seen = new Set<string>(JSON.parse(sessionStorage.getItem(STORAGE_NAME) ?? "[]") as string[]);
    const MOVING = /transform|translate|scale|rotate|^top$|^left$|^right$|^bottom$|^inset/;
    const tick = () => {
      for (const a of document.getAnimations()) {
        const effect = a.effect as KeyframeEffect | null;
        if (!effect) continue;
        const duration = Number(effect.getComputedTiming().duration) || 0;
        if (duration <= 1) continue;
        const props = new Set<string>();
        const transition = (a as unknown as { transitionProperty?: string }).transitionProperty;
        if (transition) props.add(transition);
        for (const k of effect.getKeyframes()) {
          for (const p of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(p)) props.add(p);
        }
        const moving = [...props].filter((p) => MOVING.test(p));
        if (moving.length === 0) continue;
        const target = effect.target as HTMLElement | null;
        const name =
          (a as unknown as { animationName?: string }).animationName ?? transition ?? a.constructor.name ?? "animation";
        const entry = `${name} on ${target?.tagName.toLowerCase()}.${target?.className?.toString().slice(0, 60)} (${moving.join(", ")}, ${duration} ms)`;
        if (!seen.has(entry)) {
          seen.add(entry);
          sessionStorage.setItem(STORAGE_NAME, JSON.stringify([...seen]));
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const moving = (page: Page) =>
  page.evaluate(() => JSON.parse(sessionStorage.getItem("e2e-a11y-moving") ?? "[]") as string[]);

// ------------------------------------------------------------------------------------------------ tests

test.describe("accessibility: screens without a stack", () => {
  for (const colorScheme of SCHEMES) {
    test(`${colorScheme}: the Swipe stack and its detail sheet (/dev/swipe) have no axe violations (AC-02-32)`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      const { found, scan } = scanner(page, colorScheme);
      await page.goto("/dev/swipe");
      await expect(page.getByTestId("swipe-top-card")).toHaveAttribute("data-dish-name", "Oyakodon");
      await scan("swipe-stack");
      await page.getByRole("button", { name: "Details for Oyakodon" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await scan("swipe-detail");
      expect(found).toEqual([]);
    });
  }

  test("keyboard only: swipe with the arrow keys, open details with Enter, close with Escape, undo (AC-02-32)", async ({
    page,
  }) => {
    await page.goto("/dev/swipe");
    const top = page.getByTestId("swipe-top-card");
    await expect(top).toHaveAttribute("data-dish-name", "Oyakodon");
    const actions = page.getByRole("group", { name: "Swipe actions" });

    // The action buttons are reachable with Tab and work with Enter and Space (issue #248: new answer labels).
    expect(await tabTo(page, actions.getByRole("button", { name: "Wouldn't order" }))).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(top).toHaveAttribute("data-dish-name", "Stamppot");
    expect(await tabTo(page, actions.getByRole("button", { name: "No impression" }))).toEqual([]);
    await page.keyboard.press(" ");
    await expect(top).toHaveAttribute("data-dish-name", "Test stew");
    // The Crave star on the card is its own tab stop and works with Enter (AC-03-08; DESIGN 5.8).
    expect(await tabTo(page, top.getByRole("button", { name: "Crave" }))).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(top).toHaveAttribute("data-dish-name", "Test pie");
    expect(await tabTo(page, page.getByRole("button", { name: "Undo" }))).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(top).toHaveAttribute("data-dish-name", "Test stew");

    // Undo with its button, from the keyboard.
    expect(await tabTo(page, page.getByRole("button", { name: "Undo" }))).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(top).toHaveAttribute("data-dish-name", "Stamppot");

    // The details button opens the sheet; Escape closes it and gives focus back.
    const details = page.getByRole("button", { name: "Details for Stamppot" });
    expect(await tabTo(page, details)).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(details).toBeFocused();

    // Arrow keys swipe.
    await page.keyboard.press("ArrowRight");
    await expect(top).toHaveAttribute("data-dish-name", "Test stew");
  });

  test("Reduce Motion: a swipe fades, nothing slides, scales or rotates (AC-03-10, DESIGN 7)", async ({ page }) => {
    await watchMotion(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/dev/swipe");
    const top = page.getByTestId("swipe-top-card");
    await expect(top).toHaveAttribute("data-dish-name", "Oyakodon");
    await page.getByRole("button", { name: "Would order" }).click();
    await expect(top).toHaveAttribute("data-dish-name", "Stamppot");
    await page.keyboard.press("ArrowLeft");
    await expect(top).toHaveAttribute("data-dish-name", "Test stew");
    await page.getByRole("button", { name: "Details for Test stew" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await settle(page);
    expect(await moving(page)).toEqual([]);
  });
});

test.describe("accessibility: the main flow", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");
  // Reference screenshots are 390 x 844 at 1x (DESIGN 10).
  test.use({ deviceScaleFactor: 1 });

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  for (const colorScheme of SCHEMES) {
    test(`${colorScheme}: welcome, onboarding steps 1 to 4 and the reveal have no axe violations (AC-02-32)`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await mockApis(page);
      const { found, scan } = scanner(page, colorScheme);
      // Signed out: the welcome and email sign-in screens.
      for (const [name, url] of [
        ["welcome", "/welcome"],
        ["welcome-email", "/welcome/email"],
      ]) {
        await page.goto(url);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await scan(name);
      }
      const userId = await newUser(page);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await scan("onboarding-1");

      await withDb(async (db) => {
        await db.query("insert into public.user_homes (user_id, position, place_code) values ($1, 1, 'NL')", [userId]);
        await db.query(
          `insert into public.user_favourites (user_id, position, dish_id)
           select $1, p.position, p.dish_id from (values (1, 'E2E-1'), (2, 'E2E-2'), (3, 'E2E-3')) as p (position, dish_id)`,
          [userId],
        );
      });
      for (const step of [2, 3, 4]) {
        await withDb((db) => db.query("update public.profiles set onboarding_step = $2 where user_id = $1", [userId, step]));
        await page.reload();
        await expect(page.getByRole("progressbar")).toBeVisible();
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await scan(`onboarding-${step}`);
      }

      await page.getByRole("button", { name: "Build my taste" }).click();
      // Step 5 (AC-01-24, issue #330): the 10-card stack and its recap are scanned too.
      await expect(stepFiveBar(page)).toBeVisible({ timeout: 15_000 });
      await scan("onboarding-step5");
      await answerOnboardingStack(page);
      await scan("onboarding-step5-recap");
      await page.getByRole("button", { name: "Done" }).click();
      await expect(page.getByRole("heading", { level: 1, name: REVEAL_TITLE })).toBeVisible();
      await scan("onboarding-reveal");
      expect(found).toEqual([]);
    });

    test(`${colorScheme}: Today, the card menu and Recipe have no axe violations (AC-02-32)`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      // A weekday before 19:00, so Cook at home is the default segment (AC-02-09).
      await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
      await mockApis(page);
      const { found, scan } = scanner(page, colorScheme);
      await seedOnboardedUser(await newUser(page));

      await page.goto("/today");
      await expect(page.getByRole("button", { name: "Show my picks" })).toBeVisible();
      await scan("today-first-open");
      await page.getByRole("button", { name: "Show my picks" }).click();
      await expect(page.getByRole("article")).toHaveCount(3);
      await scan("today-picks");
      await page.getByRole("radio", { name: "Eat out" }).click();
      await expect(page.getByRole("article").getByRole("heading")).toHaveText(["Dish 4", "Dish 5", "Dish 6"]);
      await scan("today-eat-out");
      await page.getByRole("button", { name: "More for Dish 5" }).click();
      await expect(page.getByRole("menu")).toBeVisible();
      await scan("today-card-menu");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await page.getByRole("article").filter({ hasText: "Dish 4" }).getByRole("button", { name: "Eat this" }).click();
      await expect(page.locator("[data-toast]")).toBeVisible();
      await scan("today-eat-this-toast");

      await page.clock.setFixedTime(new Date());
      await page.goto(`/recipe/${encodeURIComponent(DISH_ID)}`);
      await expect(page.getByRole("heading", { level: 1, name: "Dish 1" })).toBeVisible();
      await scan("recipe");
      expect(found).toEqual([]);
    });

    test(`${colorScheme}: Swipe, My Taste, Flavors, a list, Passport, My rules and Settings have no axe violations (AC-02-32)`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await mockApis(page);
      const { found, scan } = scanner(page, colorScheme);
      await seedOnboardedUser(await newUser(page));

      await page.goto("/swipe");
      await expect(page.getByRole("heading", { level: 1, name: "Swipe" })).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await scan("swipe");

      const screens: [string, string, RegExp | string][] = [
        ["my-taste", "/my-taste", "My Taste"],
        // #253: All flavors is retired (AC-05-11, retired 2026-12-23); the lists are Liked and Want to eat (AC-05-17).
        ["list-liked", "/my-taste/lists/liked", /./],
        ["list-want-to-eat", "/my-taste/lists/want-to-eat", /./],
        ["list-not-for-me", "/my-taste/lists/not-for-me", /./],
        ["passport", "/my-taste/passport", /./],
        ["my-rules", "/my-taste/rules", /./],
        ["settings", "/settings", /./],
        ["settings-account", "/settings/account", /./],
      ];
      for (const [name, url, heading] of screens) {
        const response = await page.goto(url);
        expect(response?.status(), url).toBe(200);
        await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
        await scan(name);
      }
      expect(found).toEqual([]);
    });
  }

  test("keyboard only: Today picks, the card menu, Eat this and Undo, Recipe, and the tab bar (AC-02-32)", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
    await mockApis(page);
    await seedOnboardedUser(await newUser(page));
    await page.goto("/today");
    const noRing: string[] = [];

    // Hunger: the radio group takes focus and the arrow keys change the level.
    const hungry = page.getByRole("radio", { name: "Hungry" });
    noRing.push(...(await tabTo(page, hungry)));
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Starving" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: "Starving" })).toBeFocused();

    // Show my picks with Enter.
    noRing.push(...(await tabTo(page, page.getByRole("button", { name: "Show my picks" }))));
    await page.keyboard.press("Enter");
    await expect(page.getByRole("article")).toHaveCount(3);

    // The card menu opens with Enter, the arrow keys move, Escape closes and focus goes back to its button.
    const more = page.getByRole("button", { name: "More for Dish 2" });
    noRing.push(...(await tabTo(page, more)));
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByRole("menuitem").first()).toBeFocused();
    noRing.push(...((await focusIndicator(page)) ? [String(await focusIndicator(page))] : []));
    await page.keyboard.press("ArrowDown");
    noRing.push(...((await focusIndicator(page)) ? [String(await focusIndicator(page))] : []));
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(more).toBeFocused();

    // Eat this logs the meal; the toast's Undo is reachable from the keyboard.
    const card = page.getByRole("article").filter({ hasText: "Dish 1" });
    noRing.push(...(await tabTo(page, card.getByRole("button", { name: "Eat this" }))));
    await page.keyboard.press("Enter");
    const undo = page.locator("[data-toast]").getByRole("button", { name: "Undo" });
    await expect(undo).toBeVisible();
    noRing.push(...(await tabTo(page, undo)));
    await page.keyboard.press("Enter");
    await expect(undo).toHaveCount(0);

    // Recipe flips the card to its recipe back with Enter (issue #254, AC-02-29, AC-08-25).
    noRing.push(...(await tabTo(page, card.getByRole("button", { name: "Recipe" }))));
    await page.clock.setFixedTime(new Date());
    await page.keyboard.press("Enter");
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();
    noRing.push(...(await tabTo(page, page.getByRole("checkbox", { name: /^onion/ }))));
    await page.keyboard.press(" ");
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toHaveAttribute("aria-checked", "true");
    noRing.push(...(await tabTo(page, page.getByRole("button", { name: "More servings" }))));
    await page.keyboard.press("Enter");
    await expect(page.getByText("300 g · 10 ½ oz")).toBeVisible();

    // The tab bar: Swipe and My Taste open with Enter.
    await page.goto("/today");
    const tabs = page.getByRole("navigation", { name: "Tabs" });
    noRing.push(...(await tabTo(page, tabs.getByRole("link", { name: /^Swipe/ }))));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/swipe$/);
    noRing.push(...(await tabTo(page, tabs.getByRole("link", { name: /^My Taste/ }))));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/my-taste$/);

    expect(noRing).toEqual([]);
  });

  test("Reduce Motion: Today picks, the card menu, the Eat this toast and a pushed screen do not move (DESIGN 7)", async ({
    page,
  }) => {
    // No fake clock here: it would stand in for requestAnimationFrame, which the motion watcher runs on.
    await watchMotion(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockApis(page);
    await seedOnboardedUser(await newUser(page));
    await page.goto("/today");
    await page.getByRole("button", { name: "Show my picks" }).click();
    await expect(page.getByRole("article")).toHaveCount(3);
    await page.getByRole("radio", { name: "Eat out" }).click();
    await page.getByRole("radio", { name: "Cook at home" }).click();
    await page.getByRole("button", { name: "More for Dish 2" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    const card = page.getByRole("article").filter({ hasText: "Dish 1" });
    await card.getByRole("button", { name: "Eat this" }).click();
    await expect(page.locator("[data-toast]").getByRole("button", { name: "Undo" })).toBeVisible();
    // The card flips to its recipe back (issue #254, AC-02-29): under Reduce Motion nothing moves.
    await card.getByRole("button", { name: "Recipe" }).click();
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();
    await page.goto("/my-taste");
    await expect(page.getByRole("heading", { level: 1, name: "My Taste" })).toBeVisible();
    await settle(page);
    expect(await moving(page)).toEqual([]);
  });
});
