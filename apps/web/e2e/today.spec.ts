/**
 * Today screen (issue #66, feature 02): the first-open screen and helper lines (AC-02-01, AC-02-02), placeholders at
 * once then the picks, with a placeholder kept for a slot the answer leaves empty (AC-02-03), and a hunger change
 * that does not change the picks until Refresh picks (AC-02-08); today_opened is logged.
 *
 * POST /api/today/picks is answered by the test (page.route) with made-up picks: the local stack's catalog is empty,
 * and the API itself is covered by src/server/today/picks.test.ts. Place names come from the places rows that
 * e2e/global-setup.ts seeds (JP, and XT "Testland, North" with no flag).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`): each test
 * signs a new user in through the email link in Mailpit. Without a stack the tests are skipped, unless
 * FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-today.flavor-hunter.test";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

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

/**
 * A made-up pick as POST /api/today/picks answers it (src/server/today/picks.ts TodayPickView), for a user with No pork
 * and No dairy. Slot 2 is eligible only because the pork can be left out, so it carries the eligibility note and a
 * hidden-ingredient risk (AC-07-14, AC-07-15).
 */
function pick(slot: number, name: string, countryCode: string | null = "JP") {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: slot === 1 ? "taste_of_home" : null,
    isHomePick: slot === 1,
    dietaryRules: ["pork_free", "dairy_free"],
    notes: slot === 2 ? [{ rule: "pork_free", text: "Ask for it without the pork." }] : [],
    dish: {
      dishId: `e2e-dish-${slot}-${name.toLowerCase().replace(/\W+/g, "-")}`,
      name,
      variantLabel: null,
      countryCode,
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: slot <= 3 ? 20 + slot * 5 : null,
      homeMakeDifficulty: slot <= 3 ? 1 : null,
      eatOutUs: slot > 3 ? 4 : null,
      hiddenIngredientRisks: slot === 2 ? "Broth may be made with pork bones" : null,
    },
  };
}

function answer(picks: ReturnType<typeof pick>[], hunger = "hungry", isRefresh = false) {
  return {
    sessionId: randomUUID(),
    hunger,
    mode: "cook",
    isRefresh,
    picks,
    home: { status: "guaranteed", note: null, slot: 1 },
    complete: picks.length === 6,
    partial: picks.length < 6,
    empty: false,
    engineVersion: "e2e",
    latencyMs: 12,
  };
}

const SIX = (prefix: string) => [1, 2, 3, 4, 5, 6].map((s) => pick(s, `${prefix} ${s}`, s === 3 ? "XT" : "JP"));

/** Answers POST /api/today/picks with `answers` in turn, each only after the test calls the returned release(). */
async function holdPicks(page: Page, answers: ReturnType<typeof answer>[]) {
  const bodies: Record<string, unknown>[] = [];
  const waiting: (() => void)[] = [];
  await page.route("**/api/today/picks", async (route: Route) => {
    const n = bodies.length;
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await new Promise<void>((resolve) => waiting.push(resolve));
    await route.fulfill({ json: answers[Math.min(n, answers.length - 1)] });
  });
  const release = async () => {
    await expect.poll(() => waiting.length).toBeGreaterThan(0);
    waiting.shift()!();
  };
  return { bodies, release };
}

const cards = (page: Page) => page.getByRole("article");
const placeholders = (page: Page) => page.locator('[aria-busy="true"]');

test.describe("Today screen", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("first open: title, day/time line, Hungry selected, helper lines per level, Show my picks and the hint; logs today_opened (AC-02-01, AC-02-02)", async ({
    page,
  }) => {
    const email = await newUser(page);
    await page.goto("/today");

    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
    await expect(page.getByText(/^(Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day (morning|afternoon|evening|night)$/)).toBeVisible();
    const hunger = page.getByRole("radiogroup", { name: "How hungry are you?" });
    await expect(hunger.getByRole("radio")).toHaveText(["Peckish", "Hungry", "Starving"]);
    await expect(hunger.getByRole("radio", { name: "Hungry" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText("A proper meal, nothing too heavy")).toBeVisible();
    await expect(page.getByRole("button", { name: "Show my picks" })).toBeVisible();
    await expect(page.getByText("Tell us how hungry you are and we'll pick 6 dishes.")).toBeVisible();

    await hunger.getByRole("radio", { name: "Peckish" }).click();
    await expect(page.getByText("Something small to tide you over")).toBeVisible();
    await hunger.getByRole("radio", { name: "Starving" }).click();
    await expect(page.getByText("Big, filling and fast")).toBeVisible();
    await expect(hunger.getByRole("radio", { name: "Starving" })).toHaveAttribute("aria-checked", "true");

    const events = await withDb(async (db) => {
      const { rows } = await db.query<{ props: Record<string, unknown> }>(
        `select e.props from public.app_events e join auth.users u on u.id = e.user_id
          where u.email = $1 and e.event_name = 'today_opened'`,
        [email],
      );
      return rows;
    });
    expect(events.map((e) => e.props)).toEqual([{ has_picks: false }]);
  });

  test("Show my picks: placeholders at once, then the cards; Refresh picks; an empty slot keeps its placeholder (AC-02-03)", async ({
    page,
  }) => {
    await newUser(page);
    // A weekday before 19:00, so Cook at home is the default segment (AC-02-09).
    await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
    const { bodies, release } = await holdPicks(page, [
      answer(SIX("Dish")),
      answer([pick(1, "Partial 1"), pick(2, "Partial 2"), pick(4, "Partial 4")], "hungry", true),
    ]);
    await page.goto("/today");

    await page.getByRole("button", { name: "Show my picks" }).click();
    // Placeholders show before any answer arrives.
    await expect(placeholders(page)).toHaveCount(3);
    await expect(cards(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Your picks" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh picks" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Show my picks" })).toHaveCount(0);
    await expect(page.getByText("Tell us how hungry you are and we'll pick 6 dishes.")).toHaveCount(0);
    expect(bodies[0]).toMatchObject({ hunger: "hungry", mode: "cook", isRefresh: false });

    await release();
    await expect(cards(page)).toHaveCount(3);
    await expect(placeholders(page)).toHaveCount(0);
    await expect(cards(page).getByRole("heading")).toHaveText(["Dish 1", "Dish 2", "Dish 3"]);
    await expect(cards(page).first().locator('[data-part="origin"]')).toHaveText(/Origin: .+ Japan$/);
    await expect(cards(page).first().locator('[data-part="tag"]')).toHaveText("Taste of home");
    await expect(cards(page).first().locator('[data-part="meta"]')).toHaveText("25 min · Easy");
    // Diet tags and safety notes on every card (AC-07-14, AC-07-15): "No ..." tags; the ask tag and notes on slot 2.
    await expect(cards(page).first().getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText([
      "No pork",
      "No dairy",
    ]);
    const second = cards(page).nth(1);
    await expect(second.getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText([
      "Ask without the pork",
      "No dairy",
    ]);
    await expect(second.getByText("Ask for it without the pork.")).toBeVisible();
    await expect(second.getByText("Check with the cook: broth may be made with pork bones.")).toBeVisible();
    // A place with no flag: the name from the places table and the map-pin mark.
    await expect(cards(page).nth(2).locator('[data-part="origin"]')).toHaveText(/Testland, North$/);

    // Refresh: the second answer has no pick for slot 3, which keeps its placeholder.
    await page.getByRole("button", { name: "Refresh picks" }).click();
    await expect(placeholders(page)).toHaveCount(3);
    await release();
    await expect(cards(page).getByRole("heading")).toHaveText(["Partial 1", "Partial 2"]);
    await expect(placeholders(page)).toHaveCount(1);
    expect(bodies[1]).toMatchObject({ isRefresh: true });
  });

  test("changing the hunger level does not change the picks until Refresh picks (AC-02-08)", async ({ page }) => {
    await newUser(page);
    // A weekday before 19:00, so Cook at home is the default segment (AC-02-09).
    await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
    const { bodies, release } = await holdPicks(page, [answer(SIX("Hungry")), answer(SIX("Starving"), "starving", true)]);
    await page.goto("/today");

    await page.getByRole("button", { name: "Show my picks" }).click();
    await release();
    await expect(cards(page).getByRole("heading")).toHaveText(["Hungry 1", "Hungry 2", "Hungry 3"]);

    await page.getByRole("radio", { name: "Starving" }).click();
    await expect(page.getByText("Big, filling and fast")).toBeVisible();
    await page.waitForTimeout(300);
    expect(bodies).toHaveLength(1);
    await expect(cards(page).getByRole("heading")).toHaveText(["Hungry 1", "Hungry 2", "Hungry 3"]);

    await page.getByRole("button", { name: "Refresh picks" }).click();
    await release();
    await expect(cards(page).getByRole("heading")).toHaveText(["Starving 1", "Starving 2", "Starving 3"]);
    expect(bodies[1]).toMatchObject({ hunger: "starving", isRefresh: true });
  });

  // Issue #285 (takes over #233's icon half): the wide Today tile, AC-02-38, DESIGN 4.6 (tile sizes, step 1), 5.7 item 1.
  test.describe("wide tile with the dish-form icon (#285, AC-02-38)", () => {
    test.use({ deviceScaleFactor: 1 });
    const FORMATS = ["noodle_soup", "skewer_handheld", null] as const;

    for (const colorScheme of ["light", "dark"] as const) {
      test(`${colorScheme}: full card width, tile-lg high, icon 55 % and centred, origin 12 below, region tint from tokens`, async ({
        page,
      }, testInfo) => {
        await newUser(page);
        await page.clock.setFixedTime(new Date(2026, 11, 18, 18, 30));
        await page.emulateMedia({ colorScheme });
        const picks = SIX("Wide").map((p, i) => ({ ...p, dish: { ...p.dish, eatFormat: FORMATS[i % 3] } }));
        const { release } = await holdPicks(page, [answer(picks as ReturnType<typeof pick>[])]);
        await page.goto("/today");
        await page.getByRole("button", { name: "Show my picks" }).click();
        await release();
        await expect(cards(page)).toHaveCount(3);
        await page.waitForTimeout(400); // let the cards finish fading in

        const tokens = await page.evaluate(() => {
          const root = getComputedStyle(document.documentElement);
          const px = (name: string) => {
            const probe = document.createElement("div");
            probe.style.width = `var(${name})`;
            document.body.append(probe);
            const w = probe.getBoundingClientRect().width;
            probe.remove();
            return w;
          };
          return {
            tileLg: px("--spacing-tile-lg"),
            saturation: root.getPropertyValue("--tile-saturation").trim(),
            lightness: root.getPropertyValue("--tile-lightness").trim(),
          };
        });
        // DESIGN 4.6 token table: light 92 % / 95 %, dark 24 % / 17 %.
        expect([tokens.saturation, tokens.lightness]).toEqual(colorScheme === "light" ? ["92%", "95%"] : ["24%", "17%"]);

        for (const [i, file] of ["steaming_bowl_flat.svg", "oden_flat.svg", "fork_and_knife_with_plate_flat.svg"].entries()) {
          const card = cards(page).nth(i);
          const tile = card.locator('[data-part="tile"]');
          const img = tile.locator("img");
          await expect(tile).toHaveAttribute("aria-hidden", "true");
          await expect(img, `no icon on card ${i + 1}`).toHaveCount(1);
          expect(decodeURIComponent((await img.getAttribute("src")) ?? "")).toContain(`/dish-forms/${file}`);
          expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), `${file} did not load`).toBe(true);

          const [c, t, p, o] = await Promise.all([
            card.boundingBox(),
            tile.boundingBox(),
            img.boundingBox(),
            card.locator('[data-part="origin"]').boundingBox(),
          ]);
          // Full card width inside the card's 16 padding (DESIGN 5.7), --spacing-tile-lg high.
          expect(Math.abs(t!.width - (c!.width - 32)), "tile width = card width - padding").toBeLessThanOrEqual(1);
          expect(Math.abs(t!.height - tokens.tileLg), "tile height = --spacing-tile-lg").toBeLessThanOrEqual(1);
          // Picture: 55 % of the tile's shorter side, centred, upright.
          const side = Math.min(t!.width, t!.height) * 0.55;
          expect(Math.abs(p!.width - side), `icon width ${p!.width} vs ${side}`).toBeLessThanOrEqual(1);
          expect(Math.abs(p!.height - side), `icon height ${p!.height} vs ${side}`).toBeLessThanOrEqual(1);
          expect(Math.abs(p!.x + p!.width / 2 - (t!.x + t!.width / 2)), "icon centred across").toBeLessThanOrEqual(1);
          expect(Math.abs(p!.y + p!.height / 2 - (t!.y + t!.height / 2)), "icon centred down").toBeLessThanOrEqual(1);
          // The origin line sits under the tile, 12 below (DESIGN 5.7 item 1).
          expect(Math.abs(o!.y - (t!.y + t!.height) - 12), "origin line 12 below the tile").toBeLessThanOrEqual(1);

          // The tile's colour is the softened region hue from the theme's tokens, never a fixed colour.
          const [actual, expected] = await tile.evaluate((el) => {
            const hue = getComputedStyle(el).getPropertyValue("--tile-hue").trim();
            const probe = document.createElement("div");
            probe.style.background = `hsl(${hue} var(--tile-saturation) var(--tile-lightness))`;
            document.body.append(probe);
            const want = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return [getComputedStyle(el).backgroundColor, want];
          });
          expect(actual).toBe(expected);
        }

        // Screen readers: the tile adds nothing; the first card reads its name and the origin line.
        await expect(cards(page).first().getByRole("img")).toHaveCount(0);
        await expect(cards(page).first().getByRole("heading")).toHaveText("Wide 1");
        const shot = await page.screenshot({ path: testInfo.outputPath(`today-wide-tile-${colorScheme}.png`) });
        await testInfo.attach(`today-wide-tile-${colorScheme}`, { body: shot, contentType: "image/png" });
      });
    }
  });

  test.describe("light and dark", () => {
    // Reference screenshots are 390 x 844 at 1x (DESIGN 10); a fixed Friday evening for the day/time line.
    test.use({ deviceScaleFactor: 1 });

    for (const colorScheme of ["light", "dark"] as const) {
      test(`${colorScheme}: first open, loading and picks; no axe violations`, async ({ page }, testInfo) => {
        await newUser(page);
        // Before 19:00, so the Cook at home segment is shown (AC-02-09).
        await page.clock.setFixedTime(new Date(2026, 11, 18, 18, 30));
        await page.emulateMedia({ colorScheme });
        const { release } = await holdPicks(page, [answer(SIX("Dish"))]);
        await page.goto("/today");
        await expect(page.getByText("Friday evening")).toBeVisible();

        const shoot = async (name: string) => {
          const shot = await page.screenshot({ path: testInfo.outputPath(`${name}-${colorScheme}.png`) });
          await testInfo.attach(`${name}-${colorScheme}`, { body: shot, contentType: "image/png" });
        };
        const axe = async () => {
          const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
          expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
        };

        await axe();
        await shoot("today-first-open");
        await page.getByRole("button", { name: "Show my picks" }).click();
        await expect(placeholders(page)).toHaveCount(3);
        await shoot("today-loading");
        await release();
        await expect(cards(page)).toHaveCount(3);
        await page.waitForTimeout(400); // let the cards finish fading in
        await axe();
        await shoot("today-cook");
      });
    }
  });
});
