/**
 * Second-device consistency (issue #110; docs/features/09-account-privacy.md AC-09-05): a user signed in on a second
 * device sees the same onboarding answers, rules, profile, ledger, Passport and Swipe batch in progress as on the
 * first, because all of it lives on the server, never only in one browser.
 *
 * Two browser contexts (separate cookies and storage, like two phones) sign in to the same account through two email
 * links. Device A does everything through the UI: onboarding, Eat this, one whole Swipe batch and part of the next. Device B then reads
 * every surface that shows that data and must read exactly what A reads; a change made on B (a rule) shows on A after
 * a reload, and B carries on A's batch from the card A stopped at.
 *
 * Everything is the real app on the local Supabase stack, with the catalog dishes the global setup adds
 * (e2e/study-annotation-seed.ts). The AI routes are answered in the browser (the AI is never called from tests).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the test is skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI), where a missing stack is a failure.
 */
import { randomUUID } from "node:crypto";

import { type Browser, expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { annotationTestName } from "./study-annotation-seed";
import { finishOnboardingStack } from "./helpers/onboarding-stack";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-two-devices.flavor-hunter.test";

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

/** Sends the sign-in link to `email` and opens it from Mailpit. */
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

/** A new device: its own browser context (cookies, storage), with the AI routes answered in the browser. */
async function newDevice(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await page.route("**/api/reasons", (route) => route.fulfill({ json: { reasons: [] } }));
  await page.route("**/api/lookup", (route) => route.fulfill({ json: { status: "not_found" } }));
  await page.route("**/api/enrich", (route) => route.fulfill({ json: { enrichment: [] } }));
  await page.route("**/api/recipe", (route) => route.fulfill({ status: 503, json: { status: "error" } }));
  return page;
}

/** Catalog names of the first `n` main dishes the global setup adds (ANNOTATION_SET order). */
function seededMains(n: number): string[] {
  // study-annotation-seed.ts: every fourth dish (i % 4 === 3) is a dessert, the rest are mains.
  return ANNOTATION_SET.map((_, i) => i)
    .filter((i) => i % 4 !== 3)
    .slice(0, n)
    .map(annotationTestName);
}

/** Onboarding through the UI: home Japan, three favourites, No pork, heat Hot; ends on Today. */
/** Onboards a new user; answers the names of the step-5 dishes answered Would order (they join Liked at Done). */
async function onboard(page: Page): Promise<string[]> {
  await expect(page.getByRole("heading", { level: 1, name: "Where's home?" })).toBeVisible();
  await page.getByRole("list", { name: "Places" }).getByRole("checkbox", { name: "Japan" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your top 3 dishes" })).toBeVisible();
  for (const name of seededMains(3)) {
    await page.getByRole("searchbox", { name: "Search dishes" }).fill(name);
    await page
      .getByRole("list", { name: "Suggestions" })
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .click();
  }
  await expect(page.getByRole("list", { name: "Your dishes" }).getByRole("listitem")).toHaveCount(3);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeVisible();
  await page.getByRole("checkbox", { name: /^No pork/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
  await page.getByRole("radio", { name: "Hot", exact: true }).click();
  await page.getByRole("button", { name: "Build my taste" }).click();
  // Step 5: the 10-card stack and its recap; Done opens the reveal (AC-01-24, AC-01-25, issue #330).
  const liked = await finishOnboardingStack(page);
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page).toHaveURL(/\/today$/);
  return liked;
}

const cards = (page: Page) => page.getByRole("region", { name: "Your picks" }).getByRole("article");
const batchProgress = (page: Page) => page.getByRole("progressbar", { name: "Batch progress" });

/**
 * Everything AC-09-05 names, as the user sees it on this device: rules and heat (My rules), the profile and home
 * (the identity card), the ledger (Your lists and each list's dishes), the Passport (the full Passport screen),
 * Recently eaten, and the Swipe batch in progress (its progress and the card on top).
 */
async function stateOn(page: Page) {
  await page.goto("/my-taste/rules");
  await expect(page.getByRole("heading", { level: 1, name: "My rules" })).toBeVisible();
  const rules = await page.getByRole("checkbox", { checked: true }).evaluateAll((els) =>
    els.map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim() ?? ""),
  );
  const heat = await page.getByRole("radio", { checked: true }).evaluateAll((els) =>
    els.map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim() ?? ""),
  );

  await page.goto("/my-taste");
  await expect(page.getByRole("heading", { level: 1, name: "My Taste" })).toBeVisible();
  const identity = await page.getByRole("button", { name: /Share your taste/ }).innerText();
  // (Sections stream in: wait for each before reading it. This user always has lists and a recent meal.)
  // Issue #253: the section is "My dishes" with Liked, Want to eat and Not for me (AC-05-17).
  await expect(page.getByRole("list", { name: "My dishes" }).getByRole("link")).toHaveCount(3);
  await expect(page.getByRole("list", { name: "Recently eaten" })).toBeVisible();
  const lists = await page.getByRole("list", { name: "My dishes" }).getByRole("link").allInnerTexts();
  const recent = await page.getByRole("list", { name: "Recently eaten" }).getByRole("listitem").allInnerTexts();

  // Each list screen, once it shows as many rows as its count on My Taste ("Liked 3" -> 3 rows).
  const listItems: Record<string, string[]> = {};
  for (const [slug, title] of [
    ["liked", "Liked"],
    ["want-to-eat", "Want to eat"],
    ["not-for-me", "Not for me"],
  ] as const) {
    const count = Number(/(\d+)\s*$/.exec(lists.find((l) => l.startsWith(title)) ?? "")?.[1] ?? NaN);
    expect(count, `no count for ${title} in My dishes`).not.toBeNaN();
    await page.goto(`/my-taste/lists/${slug}`);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(count);
    // Want to try rows are busy until today's meals are read: only then does Eat this show "Eating this" (issue 212).
    await expect(page.getByRole("main").locator("ul[aria-busy]")).toHaveCount(0);
    listItems[slug] = await page.getByRole("main").getByRole("listitem").allInnerTexts();
  }

  await page.goto("/my-taste/passport");
  await expect(page.getByRole("heading", { level: 1, name: "Passport" })).toBeVisible();
  const passport = await page.getByRole("main").innerText();

  await page.goto("/swipe");
  await expect(page.getByTestId("swipe-top-card")).toBeVisible();
  const swipe = {
    done: await batchProgress(page).getAttribute("aria-valuenow"),
    top: await page.getByTestId("swipe-top-card").getAttribute("data-dish-name"),
  };
  return { rules, heat, identity, lists, recent, listItems, passport, swipe };
}

test.describe("two devices, one account", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("a second device sees the same answers, rules, profile, ledger, Passport and batch in progress (AC-09-05)", async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const email = `e2e-${randomUUID().slice(0, 8)}@${EMAIL_DOMAIN}`;
    createdEmails.push(email);

    // Device A: sign up, onboard (the 10 starter cards are answered in onboarding step 5, AC-01-24, issue #330), eat a
    // pick, swipe a whole later batch (SWIPE_BATCH_SIZE = 5 cards, AC-03-30; applied: the ledger fills), then three
    // cards of the next batch (pending: AC-03-11, not in the ledger until its last card).
    const a = await newDevice(browser);
    await signIn(a, email);
    await expect(a).toHaveURL(/\/onboarding$/);
    const stepFiveLiked = await onboard(a);
    await expect(cards(a).first().getByRole("heading")).toBeVisible({ timeout: 15_000 });
    const eaten = cards(a).first();
    await eaten.getByRole("button", { name: "Eat this" }).click();
    await expect(eaten.getByRole("button", { name: "Eating this" })).toHaveAttribute("aria-disabled", "true");

    await a.goto("/swipe");
    await expect(batchProgress(a)).toHaveAttribute("aria-valuenow", "0");
    const BATCH = 5; // SWIPE_BATCH_SIZE (AC-03-30)
    await expect(batchProgress(a).locator("[data-segment]")).toHaveCount(BATCH);
    let batchLiked = 0;
    for (let i = 1; i <= BATCH; i += 1) {
      const want = i % 3 !== 0;
      if (want) batchLiked += 1;
      await a.getByRole("button", { name: want ? "Would order" : "Wouldn't order" }).click();
      if (i < BATCH) await expect(batchProgress(a)).toHaveAttribute("aria-valuenow", String(i));
    }
    // The last card opens the batch recap (issue #249, AC-03-17, AC-03-33); Done applies the batch.
    await a.getByRole("button", { name: "Done", exact: true }).click();
    const refreshed = a.getByRole("dialog", { name: "Picks refreshed" });
    await refreshed.getByRole("button", { name: "Keep swiping" }).click();
    await expect(refreshed).toHaveCount(0);
    await expect(batchProgress(a)).toHaveAttribute("aria-valuenow", "0");
    await expect(batchProgress(a).locator("[data-segment]")).toHaveCount(5);
    for (const [i, action] of (["Would order", "Wouldn't order", "Would order"] as const).entries()) {
      await a.getByRole("button", { name: action }).click();
      await expect(batchProgress(a)).toHaveAttribute("aria-valuenow", String(i + 1));
    }

    // Device B: signs in to the same account, lands past onboarding, and reads the same state everywhere.
    const b = await newDevice(browser);
    await signIn(b, email);
    await expect(b).toHaveURL(/\/today$/);

    const onA = await stateOn(a);
    const onB = await stateOn(b);
    // The state is not empty: what A did is there to compare.
    expect(onA.rules.join(" ")).toMatch(/No pork/);
    expect(onA.heat.join(" ")).toMatch(/Hot/);
    expect(onA.identity).toContain("Japan");
    expect(onA.passport).toMatch(/1 dish from 1 place/);
    expect(onA.lists).toHaveLength(3);
    // Issue #248: Wouldn't order on its own excludes nothing and lists nothing (AC-03-31); only "Don't show again"
    // on the recap (AC-03-34, #249) puts a dish on Not for me. The old Nope button did that at once (AC-11-48).
    // Swipe Would order answers are on Liked (AC-03-31, AC-05-17), and so are the three onboarding favourites
    // (AC-05-17): the step-5 Would order answers + 4 from the later batch + 3 favourites. Want to eat holds only
    // Save-to-list dishes.
    const likedCount = stepFiveLiked.length + batchLiked + 3;
    expect(onA.lists).toEqual([`Liked\n${likedCount}`, "Want to eat\n0", "Not for me\n0"]);
    expect(onA.listItems["liked"]).toHaveLength(likedCount);
    expect(onA.listItems["want-to-eat"]).toHaveLength(0);
    expect(onA.listItems["not-for-me"]).toHaveLength(0);
    expect(onA.recent).toHaveLength(1);
    expect(onA.swipe.done).toBe("3");
    expect(onA.swipe.top).toBeTruthy();
    expect(onB).toEqual(onA);

    // A change on B is what A reads next: a new rule, then B carries on A's batch from the card A stopped at.
    await b.goto("/my-taste/rules");
    await b.getByRole("checkbox", { name: /^Peanuts/ }).click();
    await expect(b.locator("[data-toast]")).toContainText("Saved.");
    await b.goto("/swipe");
    await b.getByRole("button", { name: "Would order" }).click();
    await expect(batchProgress(b)).toHaveAttribute("aria-valuenow", "4");

    await a.goto("/my-taste/rules");
    await expect(a.getByRole("checkbox", { name: /^Peanuts/ })).toHaveAttribute("aria-checked", "true");
    await a.goto("/swipe");
    await expect(batchProgress(a)).toHaveAttribute("aria-valuenow", "4");
    expect(await a.getByTestId("swipe-top-card").getAttribute("data-dish-name")).toBe(
      await b.getByTestId("swipe-top-card").getAttribute("data-dish-name"),
    );

    await a.context().close();
    await b.context().close();
  });
});
