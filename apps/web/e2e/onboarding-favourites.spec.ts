/**
 * Onboarding step 2 "Your top 3 dishes" (issue #56, feature 01 AC-01-10..15). The dish search, the AI lookup and the
 * favourites routes are stood in for in the browser (page.route), so the local stack needs no catalog and no AI key:
 * found, Which one?, not found and error outcomes; Continue enabled at 3 and saving the three; the search hidden
 * at 3; swipe-to-delete. Saving step 2 and the resume path run against the real server and database.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`), as
 * e2e/onboarding-flow.spec.ts. Without a stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI).
 */
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-favourites.flavor-hunter.test";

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

/** Signs a new user in through the email link in Mailpit and opens onboarding at step 2. */
async function newUserAtStep2(page: Page): Promise<string> {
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
  await withDb((db) =>
    db.query(
      `update public.profiles set onboarding_step = 2 where user_id = (select id from auth.users where email = $1)`,
      [email],
    ),
  );
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Your top 3 dishes" })).toBeVisible();
  return email;
}

// ------------------------------------------------------------------------------------------------ stand-in routes

const PH = { iso2: "PH", displayName: "Philippines", flag: "\u{1F1F5}\u{1F1ED}" };
const CATALOG = [
  { dishId: "SEA-PH-001", name: "Adobo", words: ["Tangy", "Garlicky", "Salty"] },
  { dishId: "SEA-PH-002", name: "Sinigang", words: ["Tangy", "Savory"] },
  { dishId: "SEA-PH-003", name: "Sisig", words: ["Rich", "Salty"] },
  { dishId: "SEA-PH-004", name: "Silog", words: ["Salty"] },
  { dishId: "SEA-PH-005", name: "Siopao", words: ["Sweet"] },
  { dishId: "SEA-PH-006", name: "Sinangag", words: ["Garlicky"] },
];
const cardOf = (d: (typeof CATALOG)[number]) => ({
  favourite: { dishId: d.dishId },
  name: d.name,
  variantLabel: null,
  place: PH,
  tileHue: 20,
  words: d.words,
});
const GRANDMA_ID = randomUUID();
const BIHON_ID = randomUUID();

interface Calls {
  lookups: { text: string; pick?: { name: string } }[];
  added: string[];
}

async function standIns(page: Page): Promise<Calls> {
  const calls: Calls = { lookups: [], added: [] };
  await page.route("**/api/search/dishes?*", async (route) => {
    const q = (new URL(route.request().url()).searchParams.get("q") ?? "").toLowerCase();
    const results = CATALOG.filter((d) => d.name.toLowerCase().startsWith(q))
      .slice(0, 5)
      .map((d) => ({
        dishId: d.dishId,
        name: d.name,
        variantLabel: null,
        place: PH,
        tier: d.name.toLowerCase() === q ? "exact" : "partial",
      }));
    await route.fulfill({ json: { query: q, confident: results.some((r) => r.tier === "exact"), results } });
  });
  await page.route("**/api/lookup", async (route) => {
    const body = route.request().postDataJSON() as Calls["lookups"][number];
    calls.lookups.push(body);
    const text = body.text.toLowerCase();
    if (text === "grandma soup") {
      return route.fulfill({
        json: { outcome: "found", customDish: { id: GRANDMA_ID, name: "Grandma soup", countryCode: null } },
      });
    }
    if (text === "pancit") {
      if (body.pick) {
        return route.fulfill({
          json: { outcome: "found", customDish: { id: BIHON_ID, name: body.pick.name, countryCode: "PH" } },
        });
      }
      return route.fulfill({
        json: {
          outcome: "choice",
          candidates: [
            { name: "Pancit canton", nativeName: null, countryCode: "PH", description: "Stir-fried egg noodles." },
            { name: "Pancit bihon", nativeName: null, countryCode: "PH", description: "Stir-fried rice noodles." },
          ],
        },
      });
    }
    if (text === "boom") return route.fulfill({ status: 503, json: { error: "lookup_unavailable" } });
    return route.fulfill({ json: { outcome: "not_found" } });
  });
  await page.route("**/api/favourites", async (route) => {
    const { dishId } = route.request().postDataJSON() as { dishId: string };
    calls.added.push(dishId);
    const dish = CATALOG.find((d) => d.dishId === dishId);
    return dish ? route.fulfill({ json: { card: cardOf(dish) } }) : route.fulfill({ status: 404, json: {} });
  });
  await page.route("**/api/favourites/cards", async (route) => {
    const { favourites } = route.request().postDataJSON() as {
      favourites: ({ dishId: string } | { customDishId: string })[];
    };
    const cards = favourites.map((f) => {
      if ("dishId" in f) {
        const dish = CATALOG.find((d) => d.dishId === f.dishId);
        return dish ? cardOf(dish) : null;
      }
      const name = f.customDishId === GRANDMA_ID ? "Grandma soup" : "Pancit bihon";
      return { favourite: f, name, variantLabel: null, place: null, tileHue: 200, words: ["Rich"] };
    });
    return route.fulfill({ json: { cards } });
  });
  return calls;
}

// ------------------------------------------------------------------------------------------------ helpers

const searchBox = (page: Page) => page.getByRole("searchbox", { name: "Search dishes" });
const chosen = (page: Page) => page.getByRole("list", { name: "Your dishes" });
const continueButton = (page: Page) => page.getByRole("button", { name: "Continue" });

async function addSuggestion(page: Page, typed: string, name: string) {
  await searchBox(page).fill(typed);
  await page.getByRole("list", { name: "Suggestions" }).getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(chosen(page).getByText(name, { exact: true })).toBeVisible();
}

async function findTyped(page: Page, typed: string) {
  await searchBox(page).fill(typed);
  await page.getByRole("button", { name: `Find “${typed}”` }).click();
}

test.describe("onboarding favourites", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("suggestions, rows with flavour words, Continue at 3, search hidden at 3, saved and resumed (AC-01-10, -11, -15)", async ({
    page,
  }) => {
    const calls = await standIns(page);
    const email = await newUserAtStep2(page);
    await expect(continueButton(page)).toHaveAttribute("aria-disabled", "true");

    // AC-01-10: 1 letter shows nothing; 2 letters show up to 5 suggestions and a Find row.
    await searchBox(page).fill("s");
    await expect(page.getByRole("list", { name: "Suggestions" })).toHaveCount(0);
    await searchBox(page).fill("si");
    const suggestions = page.getByRole("list", { name: "Suggestions" });
    await expect(suggestions.getByRole("button")).toHaveCount(6);
    await expect(suggestions.getByRole("button").first()).toContainText("Philippines");
    await expect(suggestions.getByRole("button", { name: "Find “si”" })).toBeVisible();
    // An exact match has no Find row.
    await searchBox(page).fill("adobo");
    await expect(suggestions.getByRole("button", { name: /^Adobo/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Find/ })).toHaveCount(0);

    // AC-01-11: a tapped suggestion is a row with up to 3 flavour words and a Remove button.
    await suggestions.getByRole("button", { name: /^Adobo/ }).click();
    await expect(chosen(page).getByText("Garlicky")).toBeVisible();
    expect(calls.added).toEqual(["SEA-PH-001"]);
    await addSuggestion(page, "sin", "Sinigang");
    await expect(continueButton(page)).toHaveAttribute("aria-disabled", "true");
    await expect(searchBox(page)).toBeVisible();
    await addSuggestion(page, "sis", "Sisig");

    // AC-01-15: 3 dishes enable Continue and hide the search; a 4th cannot be added.
    await expect(searchBox(page)).toHaveCount(0);
    await expect(continueButton(page)).not.toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("button", { name: /^Find/ })).toHaveCount(0);

    // Removing one shows the search again and disables Continue.
    await chosen(page).getByRole("button", { name: "Remove Sisig" }).click();
    await expect(searchBox(page)).toBeVisible();
    await expect(continueButton(page)).toHaveAttribute("aria-disabled", "true");
    await addSuggestion(page, "sil", "Silog");

    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => v.id)).toEqual([]);

    await continueButton(page).click();
    await expect(page.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeVisible();
    const saved = await withDb(async (db) => {
      const { rows } = await db.query(
        `select f.position, f.dish_id from public.user_favourites f join auth.users u on u.id = f.user_id
          where u.email = $1 order by f.position`,
        [email],
      );
      return rows;
    });
    expect(saved).toEqual([
      { position: 1, dish_id: "SEA-PH-001" },
      { position: 2, dish_id: "SEA-PH-002" },
      { position: 3, dish_id: "SEA-PH-004" },
    ]);

    // Back shows the three again (read back through the rows route).
    await page.getByRole("button", { name: "Back" }).click();
    await expect(chosen(page).getByText("Silog", { exact: true })).toBeVisible();
    await expect(continueButton(page)).not.toHaveAttribute("aria-disabled", "true");
  });

  test("Find this dish: found, Which one?, not found and error; lookups never block (AC-01-12..14)", async ({ page }) => {
    const calls = await standIns(page);
    await newUserAtStep2(page);
    // Slow the found answer down so the pending row can be seen while another dish is added.
    await page.route("**/api/lookup", async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.fallback();
    });

    // AC-01-12: pending row, and the user keeps adding dishes meanwhile.
    await findTyped(page, "Grandma soup");
    await expect(chosen(page).getByText("Looking it up…")).toBeVisible();
    await expect(searchBox(page)).toBeVisible();
    await addSuggestion(page, "ado", "Adobo");
    await expect(chosen(page).getByText("Looking it up…")).toHaveCount(0);
    await expect(chosen(page).getByText("Grandma soup", { exact: true })).toBeVisible();
    await expect(chosen(page).getByText("Rich")).toBeVisible();

    // AC-01-13: Which one? with a button per candidate; tapping one resolves the row.
    await findTyped(page, "pancit");
    await expect(chosen(page).getByText("Which one?")).toBeVisible();
    await expect(chosen(page).getByRole("button", { name: "Pancit canton" })).toBeVisible();
    await chosen(page).getByRole("button", { name: "Pancit bihon" }).click();
    await expect(chosen(page).getByText("Which one?")).toHaveCount(0);
    await expect(chosen(page).getByText("Pancit bihon", { exact: true })).toBeVisible();
    expect(calls.lookups.at(-1)).toEqual({ text: "pancit", pick: { name: "Pancit bihon", countryCode: "PH" } });
    await expect(continueButton(page)).not.toHaveAttribute("aria-disabled", "true");

    // AC-01-14: not found and error both show the failure row with Try again and Remove.
    await chosen(page).getByRole("button", { name: "Remove Pancit bihon" }).click();
    await findTyped(page, "zzzz");
    await expect(chosen(page).getByText("We couldn't find this dish")).toBeVisible();
    await expect(continueButton(page)).toHaveAttribute("aria-disabled", "true");
    const before = calls.lookups.length;
    await chosen(page).getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => calls.lookups.length).toBe(before + 1);
    await expect(chosen(page).getByText("We couldn't find this dish")).toBeVisible();
    await chosen(page).getByRole("button", { name: "Remove zzzz" }).click();
    await expect(chosen(page).getByText("We couldn't find this dish")).toHaveCount(0);

    await findTyped(page, "boom");
    await expect(chosen(page).getByText("We couldn't find this dish")).toBeVisible();
    // A failed row takes a place (the search hides at 3 rows) and never blocks: Remove frees it.
    await expect(searchBox(page)).toHaveCount(0);
    await chosen(page).getByRole("button", { name: "Remove boom" }).click();
    await expect(searchBox(page)).toBeVisible();
    await addSuggestion(page, "sis", "Sisig");
    await expect(continueButton(page)).not.toHaveAttribute("aria-disabled", "true");
  });

  test("swipe left on a row removes it (AC-01-11)", async ({ page }) => {
    await standIns(page);
    await newUserAtStep2(page);
    await addSuggestion(page, "ado", "Adobo");
    const row = chosen(page).getByRole("listitem").first();
    const box = (await row.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width - 20, y);
    await page.mouse.down();
    for (let x = box.x + box.width - 40; x >= box.x + 40; x -= 30) await page.mouse.move(x, y);
    await page.mouse.up();
    await expect(chosen(page)).toHaveCount(0);
  });
});
