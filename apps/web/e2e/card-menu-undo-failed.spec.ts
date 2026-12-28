/**
 * Issue #358: a failed or repeated Undo on a Today card (docs/features/02-today.md AC-02-44 [safety], coordinator
 * default pending; DESIGN 6.3 "Undo failed" row; the Swipe pattern of 03 AC-03-38; PRD rule 4).
 *
 *   - made-up picks: POST /api/today/picks, /api/signals and /api/signals/undo answered by the test; the first Undo
 *     answers 503, so the toast "Couldn't undo. Try again." with "Try again" shows, the card and caption stay, and Try
 *     again re-sends the same Undo.
 *   - real catalog: the first Undo reaches the real server and lands, but its answer is lost (the browser sees a network
 *     error); Try again reaches the server again, which answers it as already undone (not 404), so the caption goes, the
 *     answer is undone once (one undone_at, one card_signal_undone event) and nothing else is undone.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { reachReveal } from "./helpers/onboarding-stack";
import { annotationTestName } from "./study-annotation-seed";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-card-undo.flavor-hunter.test";
const COULDNT_UNDO = "Couldn't undo. Try again.";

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

const cards = (page: Page) => page.getByRole("article");
const toast = (page: Page) => page.locator("[data-toast]");
const headings = (page: Page) => cards(page).getByRole("heading");

async function choose(page: Page, dish: string, action: string) {
  await page.getByRole("button", { name: `More for ${dish}` }).click();
  await page.getByRole("menuitem", { name: action }).click();
}

test.afterAll(async () => {
  if (!hasStack || createdEmails.length === 0) return;
  await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
});

// ------------------------------------------------------------------------------------------------ made-up picks

function pick(slot: number, name: string) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: `e2e-undo-${slot}-${name.toLowerCase().replace(/\W+/g, "-")}`,
      name,
      variantLabel: null,
      countryCode: "XT",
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
const PICKS = [1, 2, 3, 4, 5, 6].map((slot) => pick(slot, `Undo dish ${slot}`));
const REPLACEMENT = pick(1, "Undo replacement");

async function showPicks(page: Page) {
  await page.route("**/api/today/picks", (route) =>
    route.fulfill({
      json: {
        sessionId: SESSION,
        hunger: "hungry",
        mode: "cook",
        isRefresh: false,
        picks: PICKS,
        home: { status: "no_home", note: null, slot: null },
        complete: true,
        partial: false,
        empty: false,
        engineVersion: "e2e",
        latencyMs: 5,
      },
    }),
  );
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(cards(page)).toHaveCount(3);
}

/** /api/signals answers `answer`; /api/signals/undo answers 503 for the first `failures` calls, then succeeds. */
async function stubSignals(page: Page, answer: Record<string, unknown>, failures = 1) {
  const undos: Record<string, unknown>[] = [];
  await page.route("**/api/signals", (route) => route.fulfill({ json: { signalId: "e2e-signal", ...answer } }));
  await page.route("**/api/signals/undo", async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    undos.push(body);
    if (undos.length <= failures) return route.fulfill({ status: 503, json: { error: "signal_unavailable" } });
    const restored = typeof body.slot === "number" ? (PICKS.find((p) => p.slot === body.slot) ?? null) : undefined;
    return route.fulfill({ json: { signalId: body.signalId, ...(restored === undefined ? {} : { restored }) } });
  });
  return undos;
}

test.describe("#358 failed Undo on a Today card (made-up picks)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test("Too spicy: the toast's Undo fails; Couldn't undo with Try again; card and caption stay; Try again re-sends the same Undo (AC-02-44)", async ({
    page,
  }) => {
    await newUser(page);
    const undos = await stubSignals(page, {});
    await showPicks(page);
    await choose(page, "Undo dish 2", "Too spicy");
    await expect(toast(page)).toContainText("Noted: too spicy.");
    await toast(page).getByRole("button", { name: "Undo", exact: true }).click();

    await expect(toast(page)).toContainText(COULDNT_UNDO);
    await expect(toast(page).getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(headings(page)).toHaveText(["Undo dish 1", "Undo dish 2", "Undo dish 3"]);
    const card = cards(page).nth(1);
    await expect(card).toContainText("Noted: too spicy");
    await expect(card.getByRole("button", { name: "Undo", exact: true })).toBeVisible();

    await toast(page).getByRole("button", { name: "Try again" }).click();
    await expect(card).not.toContainText("Noted: too spicy");
    expect(undos).toHaveLength(2);
    expect(undos[1]).toEqual(undos[0]);
  });

  test("keyboard: Undo in the toast fails; focus moves to that card's ⋯ button; Try again from the keyboard keeps it there (round 2, DESIGN 6.3, AC-02-44)", async ({
    page,
  }) => {
    await newUser(page);
    await stubSignals(page, {}, 2);
    await showPicks(page);
    await choose(page, "Undo dish 2", "Too spicy");
    await expect(toast(page)).toContainText("Noted: too spicy.");
    const undo = toast(page).getByRole("button", { name: "Undo", exact: true });
    await undo.focus();
    await page.keyboard.press("Enter");
    await expect(toast(page)).toContainText(COULDNT_UNDO);
    const more = page.getByRole("button", { name: "More for Undo dish 2" });
    await expect(more, "focus moves to the card's ⋯ button, not the page body").toBeFocused();

    await toast(page).getByRole("button", { name: "Try again" }).focus();
    await page.keyboard.press("Enter");
    await expect(toast(page)).toContainText(COULDNT_UNDO);
    await expect(more).toBeFocused();
  });

  test("[safety] Not for me: the caption's Undo fails; the replacement and its caption stay; the caption's Undo still works (AC-02-44)", async ({
    page,
  }) => {
    await newUser(page);
    const undos = await stubSignals(page, { replacement: REPLACEMENT });
    await showPicks(page);
    await choose(page, "Undo dish 1", "Not for me");
    const first = cards(page).first();
    await expect(first).toContainText("Replaced Undo dish 1");
    await first.getByRole("button", { name: "Undo", exact: true }).click();

    await expect(toast(page)).toContainText(COULDNT_UNDO);
    await expect(headings(page)).toHaveText(["Undo replacement", "Undo dish 2", "Undo dish 3"]);
    await expect(first).toContainText("Replaced Undo dish 1");

    await first.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(headings(page)).toHaveText(["Undo dish 1", "Undo dish 2", "Undo dish 3"]);
    expect(undos).toHaveLength(2);
    expect(undos[1]).toEqual(undos[0]);
  });
});

// ------------------------------------------------------------------------------------------------ real catalog

function seededMains(n: number): string[] {
  return ANNOTATION_SET.map((_, i) => i)
    .filter((i) => i % 4 !== 3)
    .slice(0, n)
    .map(annotationTestName);
}

async function onboard(page: Page): Promise<void> {
  await page.route("**/api/reasons", (route) => route.fulfill({ json: { reasons: [] } }));
  await page.route("**/api/lookup", (route) => route.fulfill({ json: { status: "not_found" } }));
  await page.route("**/api/enrich", (route) => route.fulfill({ json: { enrichment: [] } }));
  await expect(page.getByRole("heading", { level: 1, name: "Where's home?" })).toBeVisible();
  await page.getByRole("list", { name: "Places" }).getByRole("checkbox", { name: "Japan" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your top 3 dishes" })).toBeVisible();
  for (const name of seededMains(3)) {
    await page.getByRole("searchbox", { name: "Search dishes" }).fill(name);
    await page.getByRole("list", { name: "Suggestions" }).getByRole("button", { name: new RegExp(`^${name}`) }).click();
  }
  await expect(page.getByRole("list", { name: "Your dishes" }).getByRole("listitem")).toHaveCount(3);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Anything you can't eat?" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "How do you handle heat?" })).toBeVisible();
  await page.getByRole("radio", { name: "Medium", exact: true }).click();
  await page.getByRole("button", { name: "Build my taste" }).click();
  await reachReveal(page);
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page).toHaveURL(/\/today$/);
}

const pickCards = (page: Page) => page.getByRole("region", { name: "Your picks" }).getByRole("article");
const nameOf = async (page: Page, i: number) =>
  (await pickCards(page).nth(i).getByRole("heading").first().innerText({ timeout: 15_000 })).trim();

async function signalsOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ chip: string | null; undone: boolean }>(
      `select s.chip, s.undone_at is not null as undone from public.user_signals s join auth.users u on u.id = s.user_id
        where u.email = $1 order by s.created_at`,
      [email],
    );
    return rows;
  });
}

async function undoEventsOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name = 'card_signal_undone'`,
      [email],
    );
    return Number(rows[0]!.n);
  });
}

/** The first Undo reaches the real server (and lands) but the browser gets a network error; later ones pass through. */
async function loseFirstUndoAnswer(page: Page) {
  const statuses: number[] = [];
  let lost = false;
  await page.route("**/api/signals/undo", async (route) => {
    if (!lost) {
      lost = true;
      const response = await route.fetch();
      statuses.push(response.status());
      return route.abort("failed");
    }
    const response = await route.fetch();
    statuses.push(response.status());
    return route.fulfill({ response });
  });
  return statuses;
}

test.describe("#358 [safety] a repeated Undo lands once (real catalog)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test("Too sweet: the first Undo lands but its answer is lost; Try again is answered as already undone; undone once, caption gone (AC-02-44)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const email = await newUser(page);
    await onboard(page);
    const older = await nameOf(page, 0);
    const name = await nameOf(page, 1);
    // An older answer on another card, which the repeated Undo must never undo.
    await choose(page, older, "Too spicy");
    await page.mouse.move(0, 0);
    await expect(toast(page)).toContainText("Noted: too spicy.", { timeout: 12_000 });

    const statuses = await loseFirstUndoAnswer(page);
    await choose(page, name, "Too sweet");
    await page.mouse.move(0, 0);
    await expect(toast(page)).toContainText("Noted: too sweet.", { timeout: 12_000 });
    await toast(page).getByRole("button", { name: "Undo", exact: true }).click();

    await expect(toast(page)).toContainText(COULDNT_UNDO);
    const card = pickCards(page).nth(1);
    await expect(card).toContainText("Noted: too sweet");
    await toast(page).getByRole("button", { name: "Try again" }).click();
    await expect(card).not.toContainText("Noted: too sweet");
    await expect(page.getByText(COULDNT_UNDO)).toHaveCount(0);

    expect(statuses, "the retry is answered 200 (already undone), not 404").toEqual([200, 200]);
    expect(await signalsOf(email)).toEqual([
      { chip: "too_spicy", undone: false },
      { chip: "too_sweet", undone: true },
    ]);
    expect(await undoEventsOf(email), "one card_signal_undone event").toBe(1);
  });
});
