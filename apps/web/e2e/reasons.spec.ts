/**
 * "Why this" on Today cards (issue #83; docs/features/02-today.md AC-02-18, AC-02-19, 08-ai.md AC-08-10, AC-08-14).
 *
 * POST /api/today/picks and POST /api/reasons are answered by the test (the local stack's catalog is empty, and the
 * AI is never called from tests: the made-up answer stands in for DeepSeek). "Report this reason" goes to the real
 * POST /api/reasons/report, and the test reads reason_reports and app_events back. The server side (one AI call per
 * batch, checks, banned terms, eligibility) is covered by src/server/ai/reasons/*.test.ts.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-reasons.flavor-hunter.test";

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

const FACTS = { texture: "crisp", ingredient: "pork belly", flavor: "deep savory flavors", stillLearning: false };
const TEMPLATE = "Crisp pork belly from Testland. Picked because you like deep savory flavors.";
const aiText = (slot: number) =>
  `Crisp pork belly number ${slot}, lacquered in a sticky soy glaze and cut into thick slices that stay juicy inside. ` +
  `It sits right next to the noodles you picked as a favorite.`;

/** A made-up pick as POST /api/today/picks answers it (no country, so the card and its template show the region). */
function pick(slot: number) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: `e2e-reasons-${slot}`,
      name: `Dish ${slot}`,
      variantLabel: null,
      countryCode: null,
      region: "Testland",
      mealRole: "main",
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
    reasonFacts: FACTS,
  };
}
const PICKS = [1, 2, 3, 4, 5, 6].map(pick);

/** Answers /api/reasons only when `release` is called, with an AI reason for every dish asked about. */
async function holdReasons(page: Page) {
  const requests: string[][] = [];
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  await page.route("**/api/reasons", async (route) => {
    const { dishIds } = route.request().postDataJSON() as { dishIds: string[] };
    requests.push(dishIds);
    await released;
    await route.fulfill({
      json: {
        reasons: dishIds.map((dishId) => ({
          dishId,
          template: TEMPLATE,
          ai: aiText(Number(dishId.split("-").pop())),
        })),
      },
    });
  });
  return { requests, release };
}

async function showPicks(page: Page) {
  await page.route("**/api/today/picks", (route) =>
    route.fulfill({
      json: {
        sessionId: randomUUID(),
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
  // A weekday before 19:00, so Cook at home is the default segment whatever the real date (AC-02-09).
  await page.clock.setFixedTime(new Date(2026, 11, 18, 12, 0));
  await page.goto("/today");
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page.getByRole("article")).toHaveCount(3);
}

const card = (page: Page, slot: number) => page.getByRole("article").filter({ hasText: `Dish ${slot}` });
/** The reason text shown on a card (the layer not hidden from assistive tech). */
const shownReason = (page: Page, slot: number) =>
  card(page, slot).locator('[data-reason-layer]:not([aria-hidden="true"])');

test.describe("Why this", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("template first, then the AI reason cross-fades in without moving the buttons up (AC-02-18, AC-08-10)", async ({
    page,
  }) => {
    await newUser(page);
    const reasons = await holdReasons(page);
    await showPicks(page);

    // Template at once on every card, no loader covering them.
    for (const slot of [1, 2, 3]) await expect(shownReason(page, slot)).toHaveText(`Why this ${TEMPLATE}`);
    await expect(page.getByRole("progressbar")).toHaveCount(0);

    // One call for the six picks.
    await expect.poll(() => reasons.requests.length).toBe(1);
    expect(reasons.requests[0]).toEqual(PICKS.map((p) => p.dish.dishId));

    const eatThis = card(page, 1).getByRole("button", { name: "Eat this" });
    const before = (await eatThis.boundingBox())!.y;
    reasons.release();
    await expect(shownReason(page, 1)).toHaveText(`Why this ${aiText(1)}`);
    const after = (await eatThis.boundingBox())!.y;
    expect(after).toBeGreaterThanOrEqual(before);
    expect(reasons.requests).toHaveLength(1);
  });

  test("Report this reason hides it at once, stores it with dish id and text, and thanks the user (AC-08-14)", async ({
    page,
  }) => {
    const email = await newUser(page);
    const reasons = await holdReasons(page);
    reasons.release();
    await showPicks(page);
    await expect(shownReason(page, 2)).toHaveText(`Why this ${aiText(2)}`);

    await card(page, 2).getByRole("button", { name: "More for Dish 2" }).click();
    await page.getByRole("menuitem", { name: "Report this reason" }).click();
    await expect(page.locator("[data-toast]")).toContainText("Thanks. We've hidden it.");
    await expect(shownReason(page, 2)).toHaveText(`Why this ${TEMPLATE}`);
    await expect(card(page, 2).getByText(aiText(2))).toBeHidden();

    await expect
      .poll(() =>
        withDb(async (db) => {
          const { rows } = await db.query<{ dish_id: string; text: string }>(
            `select r.dish_id, r.text from public.reason_reports r join auth.users u on u.id = r.user_id
              where u.email = $1`,
            [email],
          );
          return rows;
        }),
      )
      .toEqual([{ dish_id: "e2e-reasons-2", text: aiText(2) }]);
    // The event is written without blocking the response, so wait for it like the row above.
    await expect
      .poll(() =>
        withDb(async (db) => {
          const { rows } = await db.query<{ props: Record<string, unknown> }>(
            `select e.props from public.app_events e join auth.users u on u.id = e.user_id
              where u.email = $1 and e.event_name = 'reason_reported'`,
            [email],
          );
          return rows.map((r) => r.props);
        }),
      )
      .toEqual([expect.objectContaining({ dish_id: "e2e-reasons-2" })]);
  });
});
