/**
 * Issue #254: the Today card's recipe back, "Tweak it" and "My version" (docs/features/08-ai.md AC-08-25, AC-08-26,
 * with the AC-08-17 revise flow; 02-today.md AC-02-29).
 *
 * Flow: Recipe flips the card to its back (no navigation), Tweak it applies a quick change, Save as My version stores
 * it, and after a reload the back reopens on My version.
 *
 * POST /api/today/picks, POST /api/recipe and /api/recipe/my-version are answered by the test (page.route): the local
 * stack's catalog is empty, so the real routes would answer 404 for these made-up dishes, and the AI is never called
 * from tests (the made-up recipe stands in for a checked DeepSeek answer). The My version stub keeps what was saved, so
 * the reopen reads back exactly what the card sent. The server side (rule re-check, per-user storage, row level
 * security) is covered by src/server/recipe/my-version.test.ts and tests/db/my-version.test.ts.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Locator, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-recipe-back.flavor-hunter.test";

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

/** Signs a new user in through the email link in Mailpit. */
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

const DISH_ID = "e2e-recipe-back-1/ref";
const DISH = { dishId: DISH_ID, name: "Flip Stew" };

function pick(slot: number) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: slot === 1 ? DISH_ID : `e2e-recipe-back-${slot}/ref`,
      name: slot === 1 ? DISH.name : `Back Dish ${slot}`,
      variantLabel: null,
      countryCode: null,
      region: "Testland",
      mealRole: "main",
      makeTimeMin: 30,
      homeMakeDifficulty: 1,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
  };
}

type Change = { kind: "chip"; chip: string } | { kind: "text"; text: string };

/** A recipe whose first ingredient shows which changes it was written with ("onion" for none). */
function recipeFor(adjustments: Change[]) {
  const first = adjustments.length === 0 ? "onion" : adjustments.map((a) => (a.kind === "chip" ? a.chip : a.text)).join(" and ");
  return {
    totalMin: 40,
    handsOnMin: 15,
    difficulty: "Easy",
    servings: 2,
    tweaks: [],
    ingredients: [
      { part: "base", name: first, amount: 200, unit: "g", usAmount: 7, usUnit: "oz", checkLabel: false },
      { part: "star", name: "chickpeas", amount: 400, unit: "g", usAmount: 14, usUnit: "oz", checkLabel: false },
    ],
    steps: [{ text: "Cook until tender.", minutes: 20, cue: "sauce coats a spoon" }],
    tip: "",
    serveWith: "Steamed rice",
  };
}

/** Routes the recipe calls; the My version stub stores what the card PUTs and answers it on the next GET. */
async function mockRecipeBack(page: Page) {
  const recipePosts: { dishId: string; adjustments?: Change[] }[] = [];
  const savedBodies: { dishId: string; adjustments: Change[]; recipe: ReturnType<typeof recipeFor> }[] = [];
  await page.route("**/api/today/picks", (route) =>
    route.fulfill({
      json: {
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
        latencyMs: 5,
      },
    }),
  );
  await page.route("**/api/reasons", (route) => route.fulfill({ json: { reasons: [] } }));
  await page.route("**/api/recipe", async (route) => {
    const body = route.request().postDataJSON() as { dishId: string; adjustments?: Change[] };
    recipePosts.push(body);
    await route.fulfill({ json: { status: "ok", dish: DISH, adjustments: body.adjustments ?? [], recipe: recipeFor(body.adjustments ?? []) } });
  });
  await page.route("**/api/recipe/my-version**", async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      savedBodies.push(request.postDataJSON());
      await route.fulfill({ json: { ok: true } });
      return;
    }
    const asked = new URL(request.url()).searchParams.get("dishId");
    const saved = savedBodies.at(-1);
    if (!saved || asked !== saved.dishId) {
      await route.fulfill({ json: { status: "none" } });
      return;
    }
    await route.fulfill({
      json: { status: "ok", myVersion: true, dish: DISH, adjustments: saved.adjustments, recipe: saved.recipe },
    });
  });
  return { recipePosts, savedBodies };
}

async function openPicks(page: Page) {
  // A weekday before 19:00, so Cook at home is the default segment whatever the real date (AC-02-09).
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page.getByRole("article").filter({ hasText: DISH.name })).toBeVisible();
  // Back to the real date: the server accepts a recipe_state day only within a day of its own.
  await page.clock.setFixedTime(new Date());
}

const card = (page: Page) => page.getByRole("article").filter({ hasText: DISH.name });

test.describe("Recipe back: flip, Tweak it, Save as My version, reopen", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("the card flips to its recipe, a tweak is saved as My version, and the back reopens on it (AC-08-25, AC-08-26)", async ({
    page,
  }) => {
    await newUser(page);
    const mock = await mockRecipeBack(page);
    await openPicks(page);

    // Flip (AC-08-25, AC-02-29): the back shows the recipe for this version; Today stays.
    await card(page).getByRole("button", { name: "Recipe" }).click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();
    await expect(page.getByText("40 min total · 15 min hands-on · Easy")).toBeVisible();
    expect(mock.recipePosts.map((b) => b.dishId)).toEqual([DISH_ID]);

    // Tweak it, with the AC-08-17 revise flow.
    await page.getByRole("button", { name: "Tweak it" }).click();
    await page.getByRole("group", { name: "Quick changes" }).getByRole("button", { name: "Air fryer", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: /^air_fryer/ })).toBeVisible();
    expect(mock.recipePosts.at(-1)).toMatchObject({ dishId: DISH_ID, adjustments: [{ kind: "chip", chip: "air_fryer" }] });

    // Save as My version (AC-08-26).
    await page.getByRole("button", { name: "Save as My version" }).click();
    await expect.poll(() => mock.savedBodies.length).toBe(1);
    expect(mock.savedBodies[0]).toMatchObject({ dishId: DISH_ID, adjustments: [{ kind: "chip", chip: "air_fryer" }] });
    expect(mock.savedBodies[0].recipe.ingredients.map((i) => i.name)).toEqual(["air_fryer", "chickpeas"]);

    // Reopen after a reload: the back shows My version, without writing a new recipe.
    const postsBefore = mock.recipePosts.length;
    await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
    await page.reload();
    // Today may come back on its picks or on the start screen; either way, open the same card.
    const show = page.getByRole("button", { name: "Show my picks" });
    await expect(show.or(card(page)).first()).toBeVisible();
    if (await show.isVisible()) await show.click();
    await expect(card(page)).toBeVisible();
    await page.clock.setFixedTime(new Date());
    await card(page).getByRole("button", { name: "Recipe" }).click();
    await expect(page.getByText("My version", { exact: true })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /^air_fryer/ })).toBeVisible();
    expect(mock.recipePosts.length).toBe(postsBefore);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Owner decision 2026-12-27 (#254, items 2 and 3; DESIGN 5.7a "Frame and size", "Action row"):
// - the back is at least about 70% of the viewport tall (never more than the visible area between the navigation bar
//   and the tab bar for that minimum), may be taller than the front, and the cards below move down;
// - at 375x667 with Tweak it open, every quick-change chip can be scrolled to and is fully visible (the back scrolls
//   inside);
// - "Back to card" sits where the front's Recipe button sits (same left offset from the card's left edge and same
//   distance from the card's bottom edge, within 1 px; both in the bottom action row), and
//   Eat this does not overlap it.
// Light mode only; Reduce Motion so the turn is instant and the boxes are measured after it.

/** DESIGN tokens `--spacing-navbar` and `--spacing-tabbar` (tokens.css); no safe-area insets in Chromium. */
const NAVBAR = 44;
const TABBAR = 49;

/**
 * The back's own region, named by its heading "Recipe, {dish}" (not the Today section that contains it). Chromium may
 * compute the name with a space before the comma ("Recipe , Flip Stew"), so spaces around the comma are optional.
 */
const back = (page: Page) => page.getByRole("region", { name: new RegExp(`^Recipe\\s*,\\s*${DISH.name}`) });

/** Flips the card under Reduce Motion and waits for the recipe. */
async function openBack(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await card(page).getByRole("button", { name: "Recipe" }).click();
  await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeVisible();
}

/** True when every corner (1 px in) and the centre of the element is the element itself, not something over it. */
async function fullyShown(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > window.innerHeight || r.right > window.innerWidth) return false;
    const points: [number, number][] = [
      [r.left + 1, r.top + 1],
      [r.right - 1, r.top + 1],
      [r.left + 1, r.bottom - 1],
      [r.right - 1, r.bottom - 1],
      [r.left + r.width / 2, r.top + r.height / 2],
    ];
    return points.every(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && (hit === node || node.contains(hit));
    });
  });
}

for (const viewport of [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
]) {
  test.describe(`Recipe back size and controls at ${viewport.width}x${viewport.height} (owner decision 2026-12-27)`, () => {
    test.skip(!hasStack && !required, "local Supabase stack not configured");
    test.use({ viewport, deviceScaleFactor: 1 });

    test.afterAll(async () => {
      if (createdEmails.length === 0) return;
      await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
    });

    test("the back is at least about 70% of the viewport tall and the cards below move down", async ({ page }) => {
      await newUser(page);
      await mockRecipeBack(page);
      await openPicks(page);
      await openBack(page);

      const box = (await back(page).boundingBox())!;
      const visible = viewport.height - NAVBAR - TABBAR;
      const minimum = Math.min(0.7 * viewport.height, visible);
      expect(box.height, `back ${box.height}px, minimum ${minimum}px`).toBeGreaterThanOrEqual(minimum - 1);
      expect(box.height).toBeLessThanOrEqual(viewport.height);

      // The next card starts below the back, not under it.
      const next = page.getByRole("article").filter({ hasText: "Back Dish 2" });
      const nextBox = (await next.boundingBox())!;
      expect(nextBox.y).toBeGreaterThanOrEqual(box.y + box.height - 1);
    });

    test("'Back to card' sits where the front's Recipe button sits, and Eat this does not overlap it", async ({ page }) => {
      await newUser(page);
      await mockRecipeBack(page);
      await openPicks(page);
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });

      const front = card(page);
      await front.scrollIntoViewIfNeeded();
      const frontBox = (await front.boundingBox())!;
      const recipeBox = (await front.getByRole("button", { name: "Recipe" }).boundingBox())!;
      // Offsets from the card's bottom-left: both buttons sit in the bottom action row.
      const recipeAt = { bottom: frontBox.y + frontBox.height - (recipeBox.y + recipeBox.height), left: recipeBox.x - frontBox.x };

      await openBack(page);
      const backBox = (await back(page).boundingBox())!;
      const doneBox = (await back(page).getByRole("button", { name: "Back to card" }).boundingBox())!;
      const doneAt = { bottom: backBox.y + backBox.height - (doneBox.y + doneBox.height), left: doneBox.x - backBox.x };
      expect(Math.abs(doneAt.left - recipeAt.left), `left ${doneAt.left} vs Recipe ${recipeAt.left}`).toBeLessThanOrEqual(1);
      expect(Math.abs(doneAt.bottom - recipeAt.bottom), `bottom ${doneAt.bottom} vs Recipe ${recipeAt.bottom}`).toBeLessThanOrEqual(1);

      const eatBox = (await back(page).getByRole("button", { name: /^(Eat this|Eating this)$/ }).boundingBox())!;
      const overlap =
        eatBox.x < doneBox.x + doneBox.width &&
        doneBox.x < eatBox.x + eatBox.width &&
        eatBox.y < doneBox.y + doneBox.height &&
        doneBox.y < eatBox.y + eatBox.height;
      expect(overlap, `Eat this ${JSON.stringify(eatBox)} overlaps Back to card ${JSON.stringify(doneBox)}`).toBe(false);
    });

    test("not shown: no Eat this on the back, and 'Back to card' stays in the Recipe button's place", async ({ page }) => {
      await newUser(page);
      await mockRecipeBack(page);
      // Registered last, so it wins: the server no longer hands the dish out (AC-08-26).
      await page.route("**/api/recipe/my-version**", (route) =>
        route.fulfill({ status: 404, json: { status: "not_eligible" } }),
      );
      await openPicks(page);
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });

      const front = card(page);
      await front.scrollIntoViewIfNeeded();
      const frontBox = (await front.boundingBox())!;
      const recipeBox = (await front.getByRole("button", { name: "Recipe" }).boundingBox())!;
      const recipeAt = { bottom: frontBox.y + frontBox.height - (recipeBox.y + recipeBox.height), left: recipeBox.x - frontBox.x };

      await front.getByRole("button", { name: "Recipe" }).click();
      await expect(page.getByText("Nothing fits all your rules right now")).toBeVisible();
      await expect(back(page).getByRole("button", { name: /^(Eat this|Eating this|Eaten)/ })).toHaveCount(0);

      const backBox = (await back(page).boundingBox())!;
      const doneBox = (await back(page).getByRole("button", { name: "Back to card" }).boundingBox())!;
      const doneAt = { bottom: backBox.y + backBox.height - (doneBox.y + doneBox.height), left: doneBox.x - backBox.x };
      expect(Math.abs(doneAt.left - recipeAt.left), `left ${doneAt.left} vs Recipe ${recipeAt.left}`).toBeLessThanOrEqual(1);
      expect(Math.abs(doneAt.bottom - recipeAt.bottom), `bottom ${doneAt.bottom} vs Recipe ${recipeAt.bottom}`).toBeLessThanOrEqual(1);
    });

    // DESIGN 5.7a "Frame and size": on turning, if the back's top is above the visible area or its bottom below it, the
    // page scrolls the card's top to the top of the content area. The card stays where Today puts it (no scrolling
    // before the tap), and the checks read raw boxes, so Playwright's auto-scroll cannot hide a missing page scroll.
    test("after a tap on Recipe, 'Back to card' and the back's bottom are in view above the tab bar", async ({ page }) => {
      await newUser(page);
      await mockRecipeBack(page);
      await openPicks(page);
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });

      await card(page).getByRole("button", { name: "Recipe" }).tap();
      await expect(page.getByRole("checkbox", { name: /^onion/ })).toBeAttached();

      const done = back(page).getByRole("button", { name: "Back to card" });
      const measure = async () => {
        const doneBox = (await done.boundingBox())!;
        const backBox = (await back(page).boundingBox())!;
        const tabBox = (await page.getByRole("navigation", { name: "Tabs" }).boundingBox())!;
        const innerHeight = await page.evaluate(() => window.innerHeight);
        const limit = innerHeight - tabBox.height;
        return {
          limit,
          doneTop: doneBox.y,
          doneBottom: doneBox.y + doneBox.height,
          backBottom: backBox.y + backBox.height,
        };
      };
      // Reduce Motion: the turn is instant; give the page scroll a moment to land, then check the final boxes.
      await expect
        .poll(async () => {
          const m = await measure();
          return m.doneTop >= 0 && m.doneBottom <= m.limit + 1 && m.backBottom <= m.limit + 1;
        }, { timeout: 3_000 })
        .toBe(true)
        .catch(() => undefined);
      const m = await measure();
      const where = `Back to card ${m.doneTop}-${m.doneBottom}, back bottom ${m.backBottom}, tab bar starts at ${m.limit}`;
      expect(m.doneTop, where).toBeGreaterThanOrEqual(0);
      expect(m.doneBottom, where).toBeLessThanOrEqual(m.limit + 1);
      expect(m.backBottom, where).toBeLessThanOrEqual(m.limit + 1);
    });

    test("with Tweak it open, every quick-change chip can be reached and is fully visible", async ({ page }) => {
      await newUser(page);
      await mockRecipeBack(page);
      await openPicks(page);
      await openBack(page);

      await back(page).getByRole("button", { name: "Tweak it" }).click();
      const chips = back(page).getByRole("group", { name: "Quick changes" }).getByRole("button");
      const count = await chips.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        const chip = chips.nth(i);
        await chip.scrollIntoViewIfNeeded();
        const name = (await chip.textContent())?.trim();
        expect(await fullyShown(chip), `chip "${name}" is cut off or covered`).toBe(true);
        // It sits inside the back's frame, above the tab bar.
        const chipBox = (await chip.boundingBox())!;
        const backBox = (await back(page).boundingBox())!;
        expect(chipBox.y).toBeGreaterThanOrEqual(Math.max(backBox.y, NAVBAR) - 1);
        expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(Math.min(backBox.y + backBox.height, viewport.height - TABBAR) + 1);
      }
    });
  });
}
