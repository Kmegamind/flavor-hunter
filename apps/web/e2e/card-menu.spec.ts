/**
 * Today card menu on the shared answer scale (issue #251; docs/features/02-today.md AC-02-23, AC-02-26, AC-02-27,
 * AC-02-28, AC-02-36; 04-feedback.md AC-04-10, AC-04-11; 07 AC-07-18; 11 AC-11-58; DESIGN 5.9a, 5.10; PRD rules 4
 * and 6). Replaces the issue #71 menu flows (Too mild, Too heavy, Save for later).
 *
 * Two kinds of test:
 *   - "made-up picks": POST /api/today/picks, /api/signals and the picker routes are answered by the test, to check
 *     what the screen does (menu, captions, toasts, pickers, cancel) for answers that are hard to get from a real
 *     catalog. The server side is covered by src/server/signals/card-signals.test.ts.
 *   - "real catalog": onboarding through the UI on the catalog dishes the global setup adds
 *     (e2e/study-annotation-seed.ts; every one has rice as a non-optional ingredient), the real /api/signals,
 *     /api/signals/undo and /api/eat-this, and the rows read back from user_signals and user_dish_lists. Only the
 *     ingredient picker's two routes are answered by the test (the seeded dishes have no dish_ingredients rows, and
 *     adding rows would change e2e/feedback-answers.spec.ts); its pick route stores the skip term in user_skip_terms
 *     itself, as the real route does, so the server's re-check is real.
 *
 * Coordinator defaults pending (.agent-handoff/today/spec.md Q1-Q3): Save's list row and toasts (Q1), Not for me with
 * no replacement (Q2), Eat this ending the Want to eat row with removal_reason move and its Undo restoring it (Q3).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, type Route, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { reachReveal } from "./helpers/onboarding-stack";
import { annotationTestName } from "./study-annotation-seed";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-card-menu.flavor-hunter.test";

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

const cards = (page: Page) => page.getByRole("article");
const toast = (page: Page) => page.locator("[data-toast]");
const headings = (page: Page) => cards(page).getByRole("heading");

async function choose(page: Page, dish: string, action: string) {
  await page.getByRole("button", { name: `More for ${dish}` }).click();
  await page.getByRole("menuitem", { name: action }).click();
}

// ------------------------------------------------------------------------------------------------ made-up picks

/** A made-up pick as POST /api/today/picks answers it; slot 1 is the Taste of home pick (JP). */
function pick(slot: number, name: string, home = false, over: Record<string, unknown> = {}) {
  return {
    slot,
    segment: slot <= 3 ? "cook" : "eat",
    tag: home ? "taste_of_home" : null,
    isHomePick: home,
    dietaryRules: ["dairy_free"],
    notes: [],
    dish: {
      dishId: `e2e-menu-${slot}-${name.toLowerCase().replace(/\W+/g, "-")}`,
      name,
      variantLabel: null,
      countryCode: home ? "JP" : "XT",
      region: "East Asia",
      mealRole: "main",
      makeTimeMin: null,
      homeMakeDifficulty: null,
      eatOutUs: null,
      hiddenIngredientRisks: null,
    },
    ...over,
  };
}

const SESSION = randomUUID();
const PICKS = [
  pick(1, "Home noodles", true),
  pick(2, "Dish two"),
  pick(3, "Dish three"),
  pick(4, "Dish four"),
  pick(5, "Dish five"),
  pick(6, "Dish six"),
];

/** "Dish two (Vegan)" as POST /api/picker/version answers it for the Today card (round 2): a note only it has. */
const VEGAN_VERSION_PICK = (() => {
  const base = pick(2, "Dish two", false, {
    notes: [{ limit: "skip", ingredient: "Spring onion", text: "Skip the Spring onion." }],
  });
  // The real server always sends the version line on a version pick (dishView -> versionLine, AC-02-14; the picked
  // concept has more than one shown version), so the stub does too (test change request R2-1).
  return {
    ...base,
    dish: {
      ...base.dish,
      dishId: "e2e-menu-2-dish-two/vegan",
      variantLabel: "Vegan",
      version: { label: "Vegan", note: "Tofu instead of the pork, same broth." },
    },
  };
})();

async function showPicks(page: Page) {
  await page.route("**/api/today/picks", (route) =>
    route.fulfill({
      json: {
        sessionId: SESSION,
        hunger: "hungry",
        mode: "cook",
        isRefresh: false,
        picks: PICKS,
        home: { status: "guaranteed", note: null, slot: 1 },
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
  await expect(cards(page)).toHaveCount(3);
}

/** Records every write the menu could make; answers /api/signals with `answer`. */
async function recordWrites(page: Page, answer: (body: Record<string, unknown>) => Record<string, unknown>) {
  const writes: { url: string; body: Record<string, unknown> }[] = [];
  const keep = (route: Route) => {
    const request = route.request();
    writes.push({ url: new URL(request.url()).pathname, body: (request.postDataJSON() ?? {}) as Record<string, unknown> });
  };
  await page.route("**/api/signals", async (route) => {
    keep(route);
    await route.fulfill({ json: { signalId: "e2e-signal", ...answer(route.request().postDataJSON()) } });
  });
  // Round 2 (#249 contract, coordinator 2026-12-27): Undo of Not for me sends the slot and answers `restored`, the
  // old dish as the server re-checked it; this stand-in answers the slot's made-up pick.
  await page.route("**/api/signals/undo", async (route) => {
    keep(route);
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    const restored = typeof body.slot === "number" ? (PICKS.find((p) => p.slot === body.slot) ?? null) : undefined;
    await route.fulfill({ json: { signalId: "e2e-signal", ...(restored === undefined ? {} : { restored }) } });
  });
  await page.route("**/api/picker/ingredients", (route) =>
    route.fulfill({
      json: {
        result: {
          options: [
            { ingredient: "Pork belly", term: "pork", terms: ["pork"], optional: false },
            { ingredient: "Pork floss", term: "pork floss", terms: ["pork floss"], optional: true },
          ],
        },
      },
    }),
  );
  await page.route("**/api/picker/versions", (route) =>
    route.fulfill({
      json: {
        result: {
          options: [
            {
              versionId: "e2e-menu-2-dish-two/vegan",
              name: "Dish two",
              variantLabel: "Vegan",
              versionNote: "Tofu instead of the pork, same broth.",
            },
          ],
        },
      },
    }),
  );
  for (const path of ["ingredient", "version", "undo-version"]) {
    await page.route(`**/api/picker/${path}`, async (route) => {
      keep(route);
      const body = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        json: {
          result:
            path === "ingredient"
              ? { term: body.term, terms: [body.term] }
              : path === "version"
                ? {
                    choiceId: "e2e-choice",
                    conceptId: "e2e-menu-2-dish-two",
                    versionId: body.pickedVersionId,
                    // Round 2 [safety]: the picked version's card as the server builds it (its own notes, AC-07-04).
                    pick: VEGAN_VERSION_PICK,
                  }
                : // Round 2 [safety] (review-safety-r2 finding 1): Undo answers the old version re-checked by the
                  // server; here nothing changed since the switch, so it is the old card.
                  { choiceId: body.choiceId, pick: PICKS[1] },
        },
      });
    });
  }
  return writes;
}

test.describe("Today card menu (made-up picks)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("the menu offers the eight items in four groups; Escape closes it (AC-02-26, DESIGN 5.10)", async ({ page }) => {
    await newUser(page);
    await showPicks(page);
    const button = page.getByRole("button", { name: "More for Dish two" });
    await button.click();
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
      "Not for me",
      "Too spicy",
      "Too sweet",
      "Has something I don't eat",
      "Not the version I know",
      "Save to Want to eat",
      "Share",
      "Report this reason",
    ]);
    await expect(page.getByRole("menu").getByRole("group")).toHaveCount(4);
    await expect(page.getByRole("menuitem", { name: "Not for me" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  // The groups and items of AC-02-26 (revised 2026-12-23, DESIGN 5.10). Today batch round 2 (coordinator 2026-12-27):
  // the Today menu is #251's, so the two picker chips are in it (the #249 stop-gap absence check is superseded).
  test("the menu offers the AC-02-26 actions; Escape closes it (AC-02-26)", async ({ page }) => {
    await newUser(page);
    await showPicks(page);
    const button = page.getByRole("button", { name: "More for Dish two" });
    await button.click();
    const groups = page.getByRole("menu").getByRole("group");
    await expect(groups).toHaveCount(4);
    await expect(groups.nth(0).getByRole("menuitem")).toHaveText(["Not for me"]);
    await expect(groups.nth(1).getByRole("menuitem")).toHaveText([
      "Too spicy",
      "Too sweet",
      "Has something I don't eat",
      "Not the version I know",
    ]);
    await expect(groups.nth(2).getByRole("menuitem", { name: "Share" })).toHaveCount(1);
    await expect(groups.nth(3).getByRole("menuitem")).toHaveText(["Report this reason"]);
    await expect(page.getByRole("menuitem", { name: "Not for me" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Too spicy" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test("Not for me: the replacement shows Replaced {dish} with Undo, keeps the Taste of home pick; Undo restores (AC-02-27, AC-02-36, AC-04-11)", async ({
    page,
  }) => {
    await newUser(page);
    const replacement = pick(1, "Other home dish", true);
    const writes = await recordWrites(page, () => ({ replacement }));
    await showPicks(page);

    await choose(page, "Home noodles", "Not for me");
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.");
    await expect(headings(page)).toHaveText(["Other home dish", "Dish two", "Dish three"]);
    const first = cards(page).first();
    await expect(first.locator('[data-part="tag"]')).toHaveText("Taste of home");
    await expect(first).toContainText("Replaced Home noodles");
    // Round 2: the body may also carry `shown` (the board as the screen shows it), so only these fields are pinned.
    const sent = writes.filter((w) => w.url === "/api/signals").map((w) => w.body);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ signal: "not_for_me", dishId: PICKS[0]!.dish.dishId, segment: "cook", slot: 1, sessionId: SESSION });

    // The caption's own Undo (not the toast's) restores the old dish (the server's `restored`) and undoes the answer.
    await first.getByRole("button", { name: "Undo" }).click();
    await expect(headings(page)).toHaveText(["Home noodles", "Dish two", "Dish three"]);
    await expect(cards(page).first()).not.toContainText("Replaced");
    expect(writes.filter((w) => w.url === "/api/signals/undo")).toHaveLength(1);
  });

  // Round 2 (coordinator 2026-12-27): the Today menu is #251's; the #249 Too mild, Too heavy and Save for later rows are
  // superseded (Save to Want to eat writes a list row on a catalog dish, covered in the real-catalog Save test). Intent
  // kept: each chip stores one card signal on the shown dish, keeps the card, and Undo undoes it.
  test("Too spicy and Too sweet store a card signal, keep the card, and Undo undoes it (AC-04-10, AC-02-36)", async ({
    page,
  }) => {
    const email = await newUser(page);
    await showPicks(page);
    const dish = PICKS[1].dish;
    const steps = [
      // AC-02-36: exactly "Noted: {chip}." (checked below: no longer sentence after it).
      ["Too spicy", "Noted: too spicy.", "too_spicy"],
      ["Too sweet", "Noted: too sweet.", "too_sweet"],
    ] as const;
    for (const [action, message] of steps) {
      await choose(page, dish.name, action);
      await expect(toast(page)).toContainText(message);
      if (action === "Too spicy") await expect(toast(page)).not.toContainText("keep the heat lower");
      await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Dish two", "Dish three"]);
      const undone = page.waitForResponse((r) => r.url().endsWith("/api/signals/undo") && r.ok());
      await toast(page).getByRole("button", { name: "Undo" }).click();
      await undone;
      await expect(toast(page)).toHaveCount(0);
    }

    expect(await signalsOf(email)).toEqual([
      { kind: "wouldnt_order", chip: "too_spicy", dish_id: dish.dishId, version_id: dish.dishId, source: "card", undone: true },
      { kind: "wouldnt_order", chip: "too_sweet", dish_id: dish.dishId, version_id: dish.dishId, source: "card", undone: true },
    ]);
    expect(await eventsOf(email)).toEqual(
      steps.flatMap(([, , signal]) => [
        { event_name: "card_signal", props: { dish_id: dish.dishId, signal, segment: "cook" } },
        { event_name: "card_signal_undone", props: { dish_id: dish.dishId, signal } },
      ]),
    );
  });

  test("Not for me replaces the card in the same segment, keeps the Taste of home pick, and Undo brings the dish back (AC-02-27, AC-04-11)", async ({
    page,
  }) => {
    await newUser(page);
    const sent: Record<string, unknown>[] = [];
    // The only home pick (slot 1) is replaced by another home dish, as the server's re-check guarantees.
    const replacement = pick(1, "Other home dish", true);
    await page.route("**/api/signals", async (route) => {
      sent.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { signalId: "e2e-signal", replacement } });
    });
    // Issue #227 (AC-02-36): Undo shows the old dish as the server re-checked it (`restored`), never the remembered copy.
    await page.route("**/api/signals/undo", (route) => route.fulfill({ json: { signalId: "e2e-signal", restored: PICKS[0] } }));
    await showPicks(page);

    await choose(page, "Home noodles", "Not for me");
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.");
    await expect(cards(page).getByRole("heading")).toHaveText(["Other home dish", "Dish two", "Dish three"]);
    await expect(cards(page).first().locator('[data-part="tag"]')).toHaveText("Taste of home");
    // Diet tags stay on the replacement card (AC-07-14).
    await expect(cards(page).first().getByRole("list", { name: "Diet" }).getByRole("listitem")).toHaveText([
      "No dairy",
    ]);
    // Round 2: the body may also carry `shown`; only these fields are pinned.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ signal: "not_for_me", dishId: PICKS[0].dish.dishId, segment: "cook", slot: 1, sessionId: SESSION });

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(cards(page).getByRole("heading")).toHaveText(["Home noodles", "Dish two", "Dish three"]);
  });

  test("[coordinator default pending, Q2] Not for me with no eligible replacement: the card leaves with no Replaced caption; toast Undo brings it back", async ({
    page,
  }) => {
    await newUser(page);
    await recordWrites(page, () => ({ replacement: null }));
    await showPicks(page);
    await choose(page, "Dish two", "Not for me");
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.");
    await expect(headings(page)).toHaveText(["Home noodles", "Dish three"]);
    await expect(page.getByText(/^Replaced/)).toHaveCount(0);
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(headings(page)).toHaveText(["Home noodles", "Dish two", "Dish three"]);
  });

  test("Too spicy and Too sweet: the card stays with Noted: {chip} and Undo, and a toast Noted: {chip}. (AC-02-36, AC-04-10)", async ({
    page,
  }) => {
    await newUser(page);
    const writes = await recordWrites(page, () => ({}));
    await showPicks(page);
    for (const [label, chip, signal] of [
      ["Too spicy", "too spicy", "too_spicy"],
      ["Too sweet", "too sweet", "too_sweet"],
    ] as const) {
      await choose(page, "Dish two", label);
      await expect(toast(page)).toContainText(`Noted: ${chip}.`);
      await expect(headings(page)).toHaveText(["Home noodles", "Dish two", "Dish three"]);
      const card = cards(page).nth(1);
      await expect(card).toContainText(`Noted: ${chip}`);
      // Undo on the card's caption removes the answer and the caption.
      await card.getByRole("button", { name: "Undo" }).click();
      await expect(card).not.toContainText(`Noted: ${chip}`);
      expect(writes.filter((w) => w.url === "/api/signals").at(-1)?.body).toMatchObject({ signal, slot: 2 });
      await page.mouse.move(0, 0);
      await expect(toast(page)).toHaveCount(0, { timeout: 12_000 });
    }
    expect(writes.filter((w) => w.url === "/api/signals/undo")).toHaveLength(2);
  });

  for (const [label, title] of [
    ["Has something I don't eat", "What don't you eat?"],
    ["Not the version I know", "Which version do you know?"],
  ] as const) {
    test(`${label}: cancelling the picker records nothing and shows nothing (AC-02-36, AC-12-05)`, async ({ page }) => {
      await newUser(page);
      const writes = await recordWrites(page, () => ({}));
      await showPicks(page);
      await choose(page, "Dish two", label);
      const dialog = page.getByRole("dialog", { name: title });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button").nth(1)).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(headings(page)).toHaveText(["Home noodles", "Dish two", "Dish three"]);
      await expect(cards(page).nth(1)).not.toContainText("Noted");
      await expect(toast(page)).toHaveCount(0);
      expect(writes).toEqual([]);
    });
  }

  test("Has something I don't eat, optional ingredient: the card stays with Skip the {ingredient}. and the Noted caption (AC-02-36, AC-07-12)", async ({
    page,
  }) => {
    await newUser(page);
    const same = pick(2, "Dish two", false, {
      notes: [{ limit: "skip", ingredient: "Pork floss", text: "Skip the Pork floss." }],
    });
    const writes = await recordWrites(page, () => ({ replacements: [{ slot: 2, pick: same }] }));
    await showPicks(page);
    await choose(page, "Dish two", "Has something I don't eat");
    await page.getByRole("dialog", { name: "What don't you eat?" }).getByRole("button", { name: /Pork floss/ }).click();
    await expect(toast(page)).toContainText("Noted: has something I don't eat.");
    const card = cards(page).nth(1);
    await expect(card.getByRole("heading")).toHaveText("Dish two");
    await expect(card).toContainText("Skip the Pork floss.");
    await expect(card).toContainText("Noted: has something I don't eat");
    expect(writes.map((w) => w.url)).toEqual(["/api/picker/ingredient", "/api/signals"]);
    expect(writes[1]!.body).toMatchObject({ signal: "has_avoided", dishId: PICKS[1]!.dish.dishId, slot: 2 });
  });

  test("Has something I don't eat, ineligible: every replaced pick is swapped with no Replaced caption (AC-02-36, AC-07-18) [safety]", async ({
    page,
  }) => {
    await newUser(page);
    const next = pick(2, "Next best");
    const home = pick(1, "Other home dish", true);
    await recordWrites(page, () => ({ replacements: [{ slot: 2, pick: next }, { slot: 1, pick: home }] }));
    await showPicks(page);
    await choose(page, "Dish two", "Has something I don't eat");
    await page.getByRole("dialog", { name: "What don't you eat?" }).getByRole("button", { name: /Pork belly/ }).click();
    await expect(toast(page)).toContainText("Noted: has something I don't eat.");
    await expect(headings(page)).toHaveText(["Other home dish", "Next best", "Dish three"]);
    await expect(page.getByText(/^Replaced/)).toHaveCount(0);
    // Undo keeps the skip term: the replaced dishes do not come back (AC-12-08).
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(headings(page)).toHaveText(["Other home dish", "Next best", "Dish three"]);
  });

  test("Not the version I know: rows show the version note; a pick switches the card with no answer; caption Undo brings the old version back (AC-02-36, DESIGN 5.9a)", async ({
    page,
  }) => {
    await newUser(page);
    const writes = await recordWrites(page, () => ({}));
    await showPicks(page);
    await choose(page, "Dish two", "Not the version I know");
    const dialog = page.getByRole("dialog", { name: "Which version do you know?" });
    const row = dialog.getByRole("button", { name: /Vegan/ });
    await expect(row).toContainText("Dish two (Vegan)");
    await expect(row).toContainText("Tofu instead of the pork, same broth.");
    await row.click();
    await expect(dialog).toHaveCount(0);
    const card = cards(page).nth(1);
    await expect(card).toContainText("Vegan");
    await expect(card).toContainText("Noted: not the version I know");
    expect(writes.map((w) => w.url)).toEqual(["/api/picker/version"]);
    // Round 2 [safety]: the request names the card's slot, and the card shows the server's card for the picked
    // version, with that version's own note (AC-07-12), not a copy of the old card.
    expect(writes[0]!.body).toMatchObject({ pickedVersionId: "e2e-menu-2-dish-two/vegan", slot: 2, segment: "cook", sessionId: SESSION });
    await expect(card).toContainText("Skip the Spring onion.");

    await card.getByRole("button", { name: "Undo" }).click();
    await expect(card).not.toContainText("Vegan");
    await expect(card).not.toContainText("Noted");
    expect(writes.map((w) => w.url)).toEqual(["/api/picker/version", "/api/picker/undo-version"]);
    expect(writes[1]!.body).toMatchObject({
      choiceId: "e2e-choice",
      versionId: PICKS[1]!.dish.dishId,
      slot: 2,
      segment: "cook",
      sessionId: SESSION,
    });
    expect(writes.some((w) => w.url === "/api/signals")).toBe(false);
  });

  test("Share opens the share sheet with the dish name and place only (AC-02-28, AC-09-10)", async ({ page }) => {
    const email = await newUser(page);
    await page.addInitScript(() => {
      const shared: unknown[] = [];
      (window as unknown as { __shared: unknown[] }).__shared = shared;
      Object.defineProperty(navigator, "share", { value: async (data: unknown) => void shared.push(data), configurable: true });
    });
    await showPicks(page);
    await choose(page, "Dish two", "Share");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared))
      .toEqual([{ title: "Dish two", text: "Dish two, from Testland, North." }]);
    const text = JSON.stringify(await page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared));
    expect(text).not.toContain(email);
    expect(text).not.toContain("dairy");
  });
});

// ------------------------------------------------------------------------------------------------ real catalog

/** Catalog names of the first `n` main dishes the global setup adds (ANNOTATION_SET order). */
function seededMains(n: number): string[] {
  return ANNOTATION_SET.map((_, i) => i)
    .filter((i) => i % 4 !== 3)
    .slice(0, n)
    .map(annotationTestName);
}

/** Onboarding through the UI: home Japan, three favourites, no rules, heat Medium, step 5 answered; ends on Today with picks. */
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
  // Step 5 (AC-01-24, #330): the 10-card stack and its recap come before the reveal.
  await reachReveal(page);
  await page.getByRole("button", { name: "Show my picks" }).click();
  await expect(page).toHaveURL(/\/today$/);
}

const pickCards = (page: Page) => page.getByRole("region", { name: "Your picks" }).getByRole("article");
const nameOf = async (page: Page, i: number) =>
  (await pickCards(page).nth(i).getByRole("heading").first().innerText({ timeout: 15_000 })).trim();

async function dishIdOf(name: string): Promise<string> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ dish_id: string }>("select dish_id from public.dishes where canonical_name = $1", [name]);
    expect(rows, `one catalog dish named ${name}`).toHaveLength(1);
    return rows[0]!.dish_id;
  });
}

async function eventsOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{ event_name: string; props: Record<string, unknown> }>(
      `select e.event_name, e.props from public.app_events e join auth.users u on u.id = e.user_id
        where u.email = $1 and e.event_name like 'card_signal%' order by e.server_ts`,
      [email],
    );
    return rows;
  });
}

async function signalsOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{
      kind: string;
      chip: string | null;
      dish_id: string;
      version_id: string | null;
      source: string;
      undone: boolean;
    }>(
      `select s.kind, s.chip, s.dish_id, s.version_id, s.source, s.undone_at is not null as undone
         from public.user_signals s join auth.users u on u.id = s.user_id
        where u.email = $1 order by s.created_at`,
      [email],
    );
    return rows;
  });
}

async function listRowsOf(email: string) {
  return withDb(async (db) => {
    const { rows } = await db.query<{
      list: string;
      dish_id: string;
      version_id: string;
      source: string;
      removed: boolean;
      removal_reason: string | null;
    }>(
      `select l.list, l.dish_id, l.version_id, l.source, l.removed_at is not null as removed, l.removal_reason
         from public.user_dish_lists l join auth.users u on u.id = l.user_id
        where u.email = $1 order by l.created_at, l.removed_at nulls last`,
      [email],
    );
    return rows;
  });
}

test.describe("Today card menu (real catalog)", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("Too spicy and Too sweet store Wouldn't order with the chip on the shown version; Undo sets undone_at (AC-02-26, AC-04-10)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const email = await newUser(page);
    await onboard(page);
    const name = await nameOf(page, 0);
    const dishId = await dishIdOf(name);
    for (const [label, chip] of [
      ["Too spicy", "too spicy"],
      ["Too sweet", "too sweet"],
    ] as const) {
      await choose(page, name, label);
      await page.mouse.move(0, 0);
      await expect(toast(page)).toContainText(`Noted: ${chip}.`, { timeout: 12_000 });
      const undone = page.waitForResponse((r) => r.url().endsWith("/api/signals/undo") && r.ok());
      await toast(page).getByRole("button", { name: "Undo" }).click();
      await undone;
    }
    expect(await signalsOf(email)).toEqual([
      { kind: "wouldnt_order", chip: "too_spicy", dish_id: dishId, version_id: dishId, source: "card", undone: true },
      { kind: "wouldnt_order", chip: "too_sweet", dish_id: dishId, version_id: dishId, source: "card", undone: true },
    ]);
    expect(await listRowsOf(email)).toEqual([]);
  });

  test("Not for me stores Wouldn't order + Don't show again and a Not for me row, replaces the card; caption Undo ends the row as undo (AC-02-27, AC-04-11, AC-11-58)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const email = await newUser(page);
    await onboard(page);
    const name = await nameOf(page, 1);
    const dishId = await dishIdOf(name);
    await choose(page, name, "Not for me");
    await page.mouse.move(0, 0);
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.", { timeout: 12_000 });
    const card = pickCards(page).nth(1);
    await expect(card.getByRole("heading").first()).not.toHaveText(name);
    await expect(card).toContainText(`Replaced ${name}`);
    expect(await signalsOf(email)).toEqual([
      { kind: "wouldnt_order", chip: "dont_show", dish_id: dishId, version_id: dishId, source: "card", undone: false },
    ]);
    expect(await listRowsOf(email)).toEqual([
      { list: "not_for_me", dish_id: dishId, version_id: dishId, source: "card", removed: false, removal_reason: null },
    ]);

    const undone = page.waitForResponse((r) => r.url().endsWith("/api/signals/undo") && r.ok());
    await card.getByRole("button", { name: "Undo" }).click();
    await undone;
    await expect(card.getByRole("heading").first()).toHaveText(name);
    expect((await signalsOf(email)).map((s) => s.undone)).toEqual([true]);
    expect(await listRowsOf(email)).toEqual([
      { list: "not_for_me", dish_id: dishId, version_id: dishId, source: "card", removed: true, removal_reason: "undo" },
    ]);
  });

  test("[coordinator default pending, Q1 + Q3] Save to Want to eat writes a card row with Undo, says Already when saved; Eat this moves it off, Undo puts it back (AC-02-23, AC-02-26)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const email = await newUser(page);
    await onboard(page);
    const name = await nameOf(page, 0);
    const dishId = await dishIdOf(name);
    const live = { list: "want_to_eat", dish_id: dishId, version_id: dishId, source: "card", removed: false, removal_reason: null };

    await choose(page, name, "Save to Want to eat");
    await page.mouse.move(0, 0);
    await expect(toast(page)).toContainText("Saved to Want to eat.", { timeout: 12_000 });
    await expect(pickCards(page).first().getByRole("heading").first()).toHaveText(name);
    expect(await listRowsOf(email)).toEqual([live]);
    const undone = page.waitForResponse((r) => r.url().endsWith("/api/signals/undo") && r.ok());
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await undone;
    expect(await listRowsOf(email)).toEqual([{ ...live, removed: true, removal_reason: "undo" }]);

    await choose(page, name, "Save to Want to eat");
    await page.mouse.move(0, 0);
    await expect(toast(page)).toContainText("Saved to Want to eat.", { timeout: 12_000 });
    await expect(toast(page)).toHaveCount(0, { timeout: 12_000 });
    await choose(page, name, "Save to Want to eat");
    await page.mouse.move(0, 0);
    await expect(toast(page)).toContainText("Already in Want to eat.", { timeout: 12_000 });
    await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect((await listRowsOf(email)).filter((r) => !r.removed)).toEqual([live]);
    await expect(toast(page)).toHaveCount(0, { timeout: 12_000 });

    // AC-02-23: Eat this takes the dish off Want to eat (Q3: removal_reason move); its Undo puts the row back.
    await pickCards(page).first().getByRole("button", { name: "Eat this" }).click();
    await expect(toast(page)).toContainText("Stamped!", { timeout: 12_000 });
    await expect
      .poll(async () => (await listRowsOf(email)).filter((r) => r.list === "want_to_eat" && !r.removed).length)
      .toBe(0);
    expect((await listRowsOf(email)).at(-1)).toEqual({ ...live, removed: true, removal_reason: "move" });
    const uneaten = page.waitForResponse((r) => r.url().endsWith("/api/eat-this/undo") && r.ok());
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await uneaten;
    expect((await listRowsOf(email)).filter((r) => !r.removed)).toEqual([live]);
  });

  test("[safety] Has something I don't eat: no shown pick holds the skipped ingredient, on both segments and after a reload (AC-02-36, AC-07-18)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const email = await newUser(page);
    // The ingredient picker's routes (see the file comment): the pick stores the skip term as the real route does.
    await page.route("**/api/picker/ingredients", (route) =>
      route.fulfill({ json: { result: { options: [{ ingredient: "rice", term: "rice", terms: ["rice"], optional: false }] } } }),
    );
    await page.route("**/api/picker/ingredient", async (route) => {
      await withDb((db) =>
        db.query(
          `insert into public.user_skip_terms (user_id, term)
           select id, 'rice' from auth.users where email = $1 on conflict do nothing`,
          [email],
        ),
      );
      await route.fulfill({ json: { result: { term: "rice", terms: ["rice"] } } });
    });
    await onboard(page);
    const name = await nameOf(page, 0);
    const dishId = await dishIdOf(name);

    await choose(page, name, "Has something I don't eat");
    await page.getByRole("dialog", { name: "What don't you eat?" }).getByRole("button", { name: /rice/ }).click();
    await page.mouse.move(0, 0);
    await expect(toast(page)).toContainText("Noted: has something I don't eat.", { timeout: 12_000 });
    expect((await signalsOf(email)).filter((s) => s.chip === "has_avoided")).toEqual([
      { kind: "wouldnt_order", chip: "has_avoided", dish_id: dishId, version_id: dishId, source: "card", undone: false },
    ]);
    // Undo removes the answer and keeps the skip term (AC-12-08): the dropped dishes must not come back.
    const undone = page.waitForResponse((r) => r.url().endsWith("/api/signals/undo") && r.ok());
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await undone;
    expect((await signalsOf(email)).filter((s) => s.chip === "has_avoided").map((s) => s.undone)).toEqual([true]);

    /** Names on the shown cards whose catalog grammar holds rice: must be none. */
    const shownWithRice = async () => {
      const names = (await pickCards(page).getByRole("heading").allInnerTexts()).map((n) => n.trim());
      return withDb(async (db) => {
        const { rows } = await db.query<{ canonical_name: string }>(
          `select canonical_name from public.dishes
            where canonical_name = any ($1::text[]) and flavour_grammar::text ~* '\\mrice\\M'`,
          [names],
        );
        return rows.map((r) => r.canonical_name);
      });
    };
    await expect(pickCards(page).getByRole("heading").filter({ hasText: name })).toHaveCount(0);
    expect(await shownWithRice()).toEqual([]);
    const toggle = page.getByRole("radiogroup", { name: "Cook at home or eat out" });
    /** Every segment's cards (the toggle may be gone when no pick is left). */
    const checkBothSegments = async (when: string) => {
      expect(await shownWithRice(), when).toEqual([]);
      if (!(await toggle.isVisible())) return;
      for (const segment of ["Cook at home", "Eat out"]) {
        await toggle.getByRole("radio", { name: segment }).click();
        expect(await shownWithRice(), `${segment} ${when}`).toEqual([]);
      }
    };
    await checkBothSegments("after the chip and its Undo");

    // Fresh picks still leave every dish with rice out while the term is in My rules.
    await page.goto("/today");
    await page.getByRole("button", { name: /Show my picks|Refresh picks/ }).click();
    await page.waitForLoadState("networkidle");
    await checkBothSegments("after a reload");
  });
});
