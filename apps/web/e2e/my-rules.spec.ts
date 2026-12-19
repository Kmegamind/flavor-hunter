/**
 * My rules (issue #89; docs/features/05-my-taste.md AC-05-13, AC-05-14, AC-05-16): the screen shows the onboarding
 * step 3 and 4 controls with the saved rules, saves each change at once (user_rules, user_skip_terms, user_heat) with
 * a toast, says "Your picks update on the next refresh." for a loosening change, logs rules_changed with counts only,
 * and the summary row on My Taste reads the rules in short form and pushes the screen. No axe violations.
 *
 * That a rule added here hides stored Today picks breaking it (AC-05-15) is checked through getEligibleDishes and the
 * re-check in src/server/rules/my-rules.test.ts and tests/db/recheck.test.ts: the local stack's catalog is empty, so
 * Today has no real picks to hide here.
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
const EMAIL_DOMAIN = "e2e-my-rules.flavor-hunter.test";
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

/** Signs a new user in through the email link in Mailpit and gives them Vegan, Medium heat, A little numbing. */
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

  await withDb(async (db) => {
    const user = `(select id from auth.users where email = $1)`;
    await db.query(`update public.profiles set onboarding_completed_at = now() where user_id = ${user}`, [email]);
    await db.query(`insert into public.user_rules (user_id, vegan) select ${user}, true`, [email]);
    await db.query(`insert into public.user_heat (user_id, level, numbing) select ${user}, 2, 1`, [email]);
  });
  return email;
}

async function storedRules(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query(
      `select r.* from public.user_rules r join auth.users u on u.id = r.user_id where u.email = $1`,
      [email],
    );
    return Object.entries(rows[0] as Record<string, unknown>)
      .filter(([, v]) => v === true)
      .map(([k]) => k)
      .sort();
  });
}

async function storedSkips(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ term: string }>(
      `select s.term from public.user_skip_terms s join auth.users u on u.id = s.user_id where u.email = $1
        order by s.term`,
      [email],
    );
    return rows.map((r) => r.term);
  });
}

async function storedHeat(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ level: number; numbing: number }>(
      `select h.level, h.numbing from public.user_heat h join auth.users u on u.id = h.user_id where u.email = $1`,
      [email],
    );
    return rows[0];
  });
}

async function rulesChanged(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ props: Record<string, unknown> }>(
      `select e.props from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name = 'rules_changed' order by e.server_ts`,
      [email],
    );
    return rows.map((r) => r.props);
  });
}

const rule = (page: Page, name: string) => page.getByRole("checkbox", { name: new RegExp(`^${name}`) });
const toast = (page: Page) => page.locator("[data-toast]");

test.describe("My rules", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("shows the saved rules with the onboarding controls and has no axe violations (AC-05-14)", async ({ page }) => {
    await newUser(page);
    await page.goto("/my-taste/rules");
    await expect(page.getByRole("heading", { level: 1, name: "My rules" })).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(13);
    await expect(rule(page, "Vegan")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: /^Medium/ })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: "A little" })).toHaveAttribute("aria-checked", "true");
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });

  test("an added rule and skip save at once with Saved.; rules_changed has counts only (AC-05-14)", async ({ page }) => {
    const email = await newUser(page);
    await page.goto("/my-taste/rules");
    await rule(page, "Peanuts").click();
    await expect(toast(page)).toHaveText("Saved.");
    await expect.poll(() => storedRules(email)).toEqual(["peanut_free", "vegan"]);

    const skip = page.getByRole("textbox", { name: "Skip ingredients" });
    await skip.fill("Cilantro");
    await skip.press("Enter");
    await expect.poll(() => storedSkips(email)).toEqual(["cilantro"]);

    await expect.poll(async () => (await rulesChanged(email)).length).toBe(2);
    const [first] = await rulesChanged(email);
    expect(first).toEqual({
      added: 1,
      removed: 0,
      heat_from: "medium",
      heat_to: "medium",
      numbing_from: "a_little",
      numbing_to: "a_little",
      skips_changed: 0,
    });

    // The saved rule is what the server reads on the next visit.
    await page.reload();
    await expect(rule(page, "Peanuts")).toHaveAttribute("aria-checked", "true");
  });

  test('a removed rule or raised heat says "Your picks update on the next refresh." (AC-05-16)', async ({ page }) => {
    const email = await newUser(page);
    await page.goto("/my-taste/rules");
    await rule(page, "Vegan").click();
    await expect(toast(page)).toHaveText("Saved. Your picks update on the next refresh.");
    await expect.poll(() => storedRules(email)).toEqual([]);

    await page.getByRole("radio", { name: /^Hot/ }).click();
    await expect.poll(() => storedHeat(email)).toEqual({ level: 3, numbing: 1 });
    // Toasts show one at a time (5 s each), so the second waits for the first.
    await expect(toast(page)).toHaveText("Saved. Your picks update on the next refresh.", { timeout: 12_000 });
    await expect.poll(async () => (await rulesChanged(email)).at(-1)).toMatchObject({ heat_from: "medium", heat_to: "hot" });
  });

  test("Back returns to My Taste; the summary row reads the rules and pushes My rules (AC-05-13)", async ({
    page,
  }) => {
    await newUser(page);
    await page.goto("/my-taste/rules");
    await page.getByRole("link", { name: "My Taste" }).first().click();
    await expect(page).toHaveURL(/\/my-taste$/);

    const row = page.getByRole("link", { name: /^My rules/ });
    // My Taste itself is issue #87, which places this row; until it is merged with it the page is a stub.
    const placed = await row.waitFor({ timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    test.skip(!placed, "My Taste does not place the My rules row yet (issue #87)");
    await expect(row).toContainText("Medium heat · Vegan");
    await row.click();
    await expect(page).toHaveURL(/\/my-taste\/rules$/);
  });
});
