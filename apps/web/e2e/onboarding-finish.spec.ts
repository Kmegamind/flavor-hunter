/**
 * Onboarding finish (issue #62, feature 01): "Build my taste" builds the first profile and shows the 10-card stack of
 * step 5 (AC-01-24, issue #330); Done on its recap shows the reveal "Your starting dishes" within 2 s (AC-01-21, AC-01-25); a server or network error shows "We couldn't save your answers. Try again." with the answers kept,
 * and Try again works (AC-01-22); "Show my picks" finishes onboarding, logs onboarding_completed and opens Today
 * (AC-01-23).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`); each test signs
 * a new user in through the email link in Mailpit, as e2e/onboarding-flow.spec.ts does. The local stack has no
 * published catalog: e2e/global-setup.ts adds an engine_config row, three favourites are saved straight into
 * `user_favourites`, and the route that reads their rows back is stood in for (dishes missing from the catalog are
 * skipped by the profile, as in production).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { answerOnboardingStack, finishOnboardingStack, REVEAL_TITLE, stepFiveBar } from "./helpers/onboarding-stack";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-onboarding-finish.flavor-hunter.test";
const SAVE_FAILED = "We couldn't save your answers. Try again.";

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

async function signIn(page: Page, email: string): Promise<void> {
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
}

/** A new user on step 4 with a first name, one home and three saved favourites. */
async function newUserOnStep4(page: Page, displayName: string | null): Promise<string> {
  const email = `e2e-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;
  createdEmails.push(email);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/onboarding$/);
  await withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>("select id from auth.users where email = $1", [email]);
    const userId = rows[0].id;
    await db.query("update public.profiles set onboarding_step = 4, display_name = $2 where user_id = $1", [
      userId,
      displayName,
    ]);
    await db.query("insert into public.user_homes (user_id, position, place_code) values ($1, 1, 'NL')", [userId]);
    await db.query(
      `insert into public.user_favourites (user_id, position, dish_id)
       select $1, p.position, p.dish_id from (values (1, 'E2E-1'), (2, 'E2E-2'), (3, 'E2E-3')) as p (position, dish_id)`,
      [userId],
    );
  });
  // Stands in for the favourites' rows (the local stack has no catalog dishes).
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
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
  return email;
}

async function stateOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query(
      `select p.onboarding_completed_at is not null as completed,
              (select count(*)::int from public.taste_profile_snapshots s
                where s.user_id = p.user_id and s.trigger = 'onboarding') as snapshots
         from public.profiles p join auth.users u on u.id = p.user_id where u.email = $1`,
      [email],
    );
    return rows[0] as { completed: boolean; snapshots: number };
  });
}

async function eventsOf(email: string, name: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ props: Record<string, unknown> }>(
      `select e.props from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name = $2 order by e.server_ts`,
      [email, name],
    );
    return rows.map((r) => r.props);
  });
}

const BUDGET_MS = 2_000;

/** A made-up POST /api/today/picks answer (src/server/today/picks.ts TodayPicksResult) with six picks. */
function todayAnswer() {
  const picks = [1, 2, 3, 4, 5, 6].map((slot) => ({
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: `e2e-finish-${slot}`,
      name: `Pick ${slot}`,
      variantLabel: null,
      countryCode: null,
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
  }));
  return {
    sessionId: randomUUID(),
    hunger: "hungry",
    mode: "cook",
    isRefresh: false,
    picks,
    home: { status: "no_home", note: null, slot: null },
    complete: true,
    partial: false,
    empty: false,
    engineVersion: "e2e",
    latencyMs: 5,
  };
}

test.describe("onboarding finish", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Build my taste shows the 10-card stack; its Done shows the reveal within 2 s; Show my picks opens Today and logs onboarding_completed (AC-01-21, AC-01-23, AC-01-24, AC-01-25)", async ({
    page,
  }) => {
    const email = await newUserOnStep4(page, "Mei");
    await page.getByRole("radio", { name: "Hot", exact: true }).click();

    // Step 5 (AC-01-24, issue #330): the 10-card stack first, then its recap; Done applies the answers and the reveal
    // shows within 2 s of Done (AC-01-21, AC-01-25), never Picks Refreshed.
    await page.getByRole("button", { name: "Build my taste" }).click();
    await answerOnboardingStack(page);
    const started = Date.now();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("heading", { level: 1, name: REVEAL_TITLE })).toBeVisible({ timeout: BUDGET_MS });
    expect(Date.now() - started).toBeLessThan(BUDGET_MS);
    await expect(page.getByRole("dialog", { name: "Picks refreshed" })).toHaveCount(0);

    // The reveal (AC-01-21, DESIGN 6.2): the three favourites as rows, "Show my picks"; no Back and no progress bar.
    // Taste-profile tags show only when they meet the evidence rule (AC-12-19); the step-5 answers Done just applied
    // count as evidence (#250), so the "Taste profile" header may show here; never an identity tag (unit tests pin
    // the tags themselves: onboarding-step5-round2.test.tsx, finish.test.ts).
    for (const name of ["Test dish 1", "Test dish 2", "Test dish 3"]) await expect(page.getByText(name)).toBeVisible();
    await expect(page.getByText("Testland, North")).toBeVisible();
    await expect(page.getByText("Open to anything")).toHaveCount(0);
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back" })).toHaveCount(0);

    // Screenshots for the visual PR gate (DESIGN 10), light and dark.
    await page.screenshot({ path: test.info().outputPath("reveal-light.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: test.info().outputPath("reveal-dark.png") });
    await page.emulateMedia({ colorScheme: "light" });

    // The first profile snapshot is stored; onboarding is not finished until "Show my picks".
    expect(await stateOf(email)).toEqual({ completed: false, snapshots: 1 });

    // Today starts loading picks at once with Hungry (AC-01-23, AC-02-03). The local catalog is empty, so the picks
    // request is held and answered by the test, as in e2e/today.spec.ts.
    const picksBodies: Record<string, unknown>[] = [];
    let answerPicks: (() => void) | undefined;
    await page.route("**/api/today/picks", async (route) => {
      picksBodies.push(route.request().postDataJSON() as Record<string, unknown>);
      await new Promise<void>((resolve) => (answerPicks = resolve));
      await route.fulfill({ json: todayAnswer() });
    });

    await page.getByRole("button", { name: "Show my picks" }).click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(page.getByRole("radio", { name: "Hungry" })).toHaveAttribute("aria-checked", "true");
    // (Scoped to the picks: the reveal may stay in the page, hidden, after the client-side navigation.)
    const yourPicks = page.getByRole("region", { name: "Your picks" });
    await expect(yourPicks.locator('[aria-busy="true"]')).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Refresh picks" })).toBeVisible();
    await expect.poll(() => picksBodies.length).toBe(1);
    expect(picksBodies[0]).toMatchObject({ hunger: "hungry", isRefresh: false });
    answerPicks!();
    // The segment shown first follows the day and time (AC-02-09): Eat out at weekends and from 19:00.
    const shown = picksBodies[0].mode === "eat_out" ? [4, 5, 6] : [1, 2, 3];
    await expect(yourPicks.getByRole("article").getByRole("heading")).toHaveText(shown.map((n) => `Pick ${n}`));
    expect(picksBodies).toHaveLength(1);
    expect((await stateOf(email)).completed).toBe(true);
    const completed = await eventsOf(email, "onboarding_completed");
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ n_homes: 1, n_rules: 0, n_skip_terms: 0, heat: "hot", numbing: "a_little", has_name: true });
    expect(completed[0].duration_ms).toEqual(expect.any(Number));
    expect(JSON.stringify(completed[0])).not.toContain("Mei");
  });

  test("a server error shows the save error with the answers kept; Try again goes on to step 5 and then the reveal (AC-01-22)", async ({
    page,
  }) => {
    const email = await newUserOnStep4(page, null);
    await page.getByRole("radio", { name: "Hot", exact: true }).click();

    // Server actions post to the page: let the step-4 save through, then drop the profile build.
    let posts = 0;
    await page.route("**/onboarding", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      return posts === 2 ? route.abort("failed") : route.continue();
    });
    await page.getByRole("button", { name: "Build my taste" }).click();
    // (Next.js adds its own route announcer with role alert; look for ours by its text.)
    await expect(page.getByRole("alert").filter({ hasText: SAVE_FAILED })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: REVEAL_TITLE })).toHaveCount(0);
    await expect(stepFiveBar(page)).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Hot", exact: true })).toHaveAttribute("aria-checked", "true");
    expect(await stateOf(email)).toEqual({ completed: false, snapshots: 0 });

    await page.unroute("**/onboarding");
    await page.getByRole("button", { name: "Try again" }).click();
    // Without a first name the title is the same (AC-01-21, AC-01-08).
    await finishOnboardingStack(page);
    await expect(page.getByRole("heading", { level: 1, name: REVEAL_TITLE })).toBeVisible();
    expect(await stateOf(email)).toEqual({ completed: false, snapshots: 1 });
  });
  // Coordinator default 2026-12-27 (#330): leaving during step 5 resumes at step 4; Build my taste again shows the same
  // open batch at the card the user reached (AC-03-05), not a new stack.
  test("leaving during step 5 resumes at step 4; Build my taste again resumes the same stack (AC-01-24, #330)", async ({
    page,
  }) => {
    await newUserOnStep4(page, null);
    await page.getByRole("button", { name: "Build my taste" }).click();
    await answerOnboardingStack(page, 2);
    await expect(stepFiveBar(page)).toHaveAttribute("aria-valuenow", "2");
    // Step 5 has no Back (coordinator default 2026-12-27).
    await expect(page.getByRole("button", { name: "Back" })).toHaveCount(0);
    const third = await page.getByTestId("swipe-top-card").getAttribute("data-dish-name");

    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
    await page.getByRole("button", { name: "Build my taste" }).click();
    await expect(stepFiveBar(page)).toHaveAttribute("aria-valuenow", "2");
    await expect(page.getByTestId("swipe-top-card")).toHaveAttribute("data-dish-name", third!);
  });
  // Issue #250 (AC-01-24; DESIGN 6.2 "Step 5 progress"): a No impression answer does not count toward the 10, so the
  // bar does not move, and the stack draws a replacement card (at most ONBOARDING_REPLACEMENTS_MAX = 3, so at most 13
  // cards). The server half is in src/server/swipe/swipe-engine.test.ts.
  test("a No impression in step 5 does not move the bar and draws a replacement card (AC-01-24, #250)", async ({ page }) => {
    await newUserOnStep4(page, null);
    await page.getByRole("button", { name: "Build my taste" }).click();
    const bar = stepFiveBar(page);
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await expect(bar).toHaveAttribute("aria-valuetext", "0 of 10");
    const top = page.getByTestId("swipe-top-card");
    const seen = [(await top.getAttribute("data-dish-name"))!];

    for (let i = 1; i <= 2; i += 1) {
      await page.getByRole("button", { name: "No impression" }).click();
      await expect(top).not.toHaveAttribute("data-dish-name", seen.at(-1)!);
      seen.push((await top.getAttribute("data-dish-name"))!);
      // Not counted: the bar stays at 0 of 10.
      await expect(bar).toHaveAttribute("aria-valuenow", "0");
      await expect(bar).toHaveAttribute("aria-valuetext", "0 of 10");
      await expect(bar.locator('[data-segment="done"]')).toHaveCount(0);
    }

    // Ten counted answers still follow before the recap: the two No impression cards were replaced, not lost.
    const counted = await answerOnboardingStack(page);
    expect(counted).toHaveLength(10);
    expect(new Set([...seen.slice(0, 2), ...counted]).size).toBe(12);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("heading", { level: 1, name: REVEAL_TITLE })).toBeVisible();
  });
  // PR #354 round 2, review-design 1 (DESIGN 6.5 "Fits without scrolling at 375 x 667", 6.2 step-5 shell, AC-07-15):
  // step 5 has no onboarding bottom action bar, so it keeps no room for one: the answer buttons sit at the bottom
  // (only the safe area and the screen's own spacing below them), and the top card's content is not cut off.
  test("step 5 at 375 x 667 reserves no bottom action-bar space and the card is not cut off (#250, DESIGN 6.5)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await newUserOnStep4(page, null);
    await page.getByRole("button", { name: "Build my taste" }).click();
    await expect(stepFiveBar(page)).toBeVisible({ timeout: 15_000 });
    const buttons = page.getByRole("group", { name: "Swipe actions" });
    const box = await buttons.boundingBox();
    expect(box).not.toBeNull();
    // The old reserve was 94 px (button + touch spacing) under the buttons; the screen's own bottom margin is far less.
    expect(667 - (box!.y + box!.height)).toBeLessThan(48);
    const card = page.getByTestId("swipe-top-card");
    const clipped = await card.evaluate((el) =>
      Array.from(el.querySelectorAll<HTMLElement>("*")).some((c) => {
        const r = c.getBoundingClientRect();
        const outer = el.getBoundingClientRect();
        return r.height > 0 && c.textContent?.trim() && r.bottom > outer.bottom + 1;
      }),
    );
    expect(clipped).toBe(false);
  });
});
