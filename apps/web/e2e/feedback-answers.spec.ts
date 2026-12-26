/**
 * Answers to "How was it?" on the shared scale (issues #86, #252; docs/features/04-feedback.md AC-04-01, AC-04-03,
 * AC-04-07 to AC-04-09, AC-04-14, AC-04-16; 06-passport.md AC-06-06), opened from Recently eaten on My Taste: Crave,
 * Would order and Wouldn't order with the shared reason chips, each through the real POST /api/feedback/answer and
 * /api/feedback/undo; the test reads feedback, user_signals, user_dish_lists and the stamps view back, and checks that
 * the row shows the answer and, after Undo, the button again.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`).
 */
import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";

const MAILPIT = "http://127.0.0.1:54324";
// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL_DOMAIN = "e2e-feedback-answers.flavor-hunter.test";
/** A catalog dish the global setup makes sure exists (e2e/study-annotation-seed.ts). */
const DISH = ANNOTATION_SET[2].dishId;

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

/** A meal of DISH eaten `hours` ago (as Eat this would log it); returns its id. */
async function eaten(userId: string, hours = 3): Promise<string> {
  return withDb(
    async (db) =>
      (
        await db.query(
          `insert into public.meal_logs (user_id, dish_id, source, eaten_at)
           values ($1, $2, 'today', now() - make_interval(hours => $3)) returning id`,
          [userId, DISH, hours],
        )
      ).rows[0].id,
  );
}

const dishName = () =>
  withDb(async (db) => (await db.query("select canonical_name from public.dishes where dish_id = $1", [DISH])).rows[0].canonical_name as string);

const recent = (page: Page) => page.getByRole("list", { name: "Recently eaten" });
const row = (page: Page, name: string) => recent(page).getByRole("listitem").filter({ hasText: name });
const toast = (page: Page) => page.locator("[data-toast]");

/** Opens My Taste and the sheet from the meal's row. */
async function openSheet(page: Page, name: string) {
  await page.goto("/my-taste");
  await row(page, name).getByRole("button", { name: "How was it?" }).click();
  const sheet = page.getByRole("dialog", { name: `How was the ${name}?` });
  await expect(sheet).toBeVisible();
  return sheet;
}

const signalsOf = (userId: string) =>
  withDb(
    async (db) =>
      (
        await db.query(
          `select kind, chip, version_id, source, undone_at is not null as undone from public.user_signals
            where user_id = $1 order by kind, chip nulls first`,
          [userId],
        )
      ).rows,
  );
const feedbackOf = (userId: string) =>
  withDb(
    async (db) =>
      (
        await db.query(
          "select answer, rating, reasons, version_id, undone_at is not null as undone from public.feedback where user_id = $1",
          [userId],
        )
      ).rows,
  );
/** The user's live My dishes list rows for DISH (05, AC-05-17). */
const listsOf = (userId: string) =>
  withDb(
    async (db) =>
      (
        await db.query(
          `select list, crave from public.user_dish_lists
            where user_id = $1 and dish_id = $2 and removed_at is null order by created_at`,
          [userId, DISH],
        )
      ).rows,
  );
const stampCount = (userId: string) =>
  withDb(
    async (db) =>
      (await db.query("select eat_count from public.stamps where user_id = $1 and dish_id = $2", [userId, DISH])).rows[0]
        ?.eat_count ?? 0,
  );

test.describe("How was it? answers", () => {
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  test.beforeAll(() => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
  });

  test.afterAll(async () => {
    if (createdEmails.length === 0) return;
    await withDb((db) => db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]));
  });

  test("the sheet offers Crave, Would order and Wouldn't order only; no number on screen (AC-04-01, AC-04-14)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await expect(sheet.getByText("It helps us pick better next time.")).toBeVisible();
    for (const answer of ["Crave", "Would order", "Wouldn't order"]) {
      await expect(sheet.getByRole("button", { name: answer, exact: true })).toBeVisible();
    }
    for (const retired of ["Loved it", "It was fine", "Not for me"]) {
      await expect(sheet.getByRole("button", { name: retired })).toHaveCount(0);
    }
    // AC-04-14 is about scores: the title carries the dish name (the e2e dish is "Annotation test dish 02"), so the
    // number rule is checked on the sheet text with the dish name taken out (TCR-2).
    const text = ((await sheet.textContent()) ?? "").split(name).join("");
    expect(text).toContain("It helps us pick better next time.");
    expect(text).not.toMatch(/%|\bscore\b|\d/i);
    await sheet.getByRole("button", { name: "Wouldn't order", exact: true }).click();
    await expect(sheet.getByText("What didn't work?", { exact: true })).toBeVisible();
    expect(((await sheet.textContent()) ?? "").split(name).join("")).not.toMatch(/%|\bscore\b|\d/i);
  });

  test("each answer shows its DESIGN 6.7 icon; the buttons stay at least 44 x 44 and never overlap (#285, DESIGN 6.7, 5)", async ({
    page,
  }) => {
    // The sheet slides up on open; measure the layout at rest, not mid-animation.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    const answers = ["Crave", "Would order", "Wouldn't order"];
    const buttons = answers.map((answer) => sheet.getByRole("button", { name: answer, exact: true }));
    for (const [i, button] of buttons.entries()) {
      // One decorative icon inside the button (star, heart, hand.thumbsdown; the drawing is checked in Vitest).
      await expect(button.locator('svg[aria-hidden="true"]'), `no icon on ${answers[i]}`).toHaveCount(1);
      await expect(button.locator("svg")).toBeVisible();
    }
    type Rect = { x: number; y: number; width: number; height: number };
    // Read every button and icon box in one browser call, so all of them come from the same frame.
    const snapshot = async (): Promise<{ button: Rect; icon: Rect }[]> => {
      const handles = await Promise.all(buttons.map((b) => b.elementHandle()));
      return page.evaluate((els) => {
        const rect = (e: Element) => {
          const r = e.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        };
        return els.map((el) => ({ button: rect(el!), icon: rect(el!.querySelector("svg")!) }));
      }, handles);
    };
    // Wait until the sheet has stopped moving: two snapshots in a row are equal.
    let previous = "";
    let settled: { button: Rect; icon: Rect }[] = [];
    await expect
      .poll(
        async () => {
          settled = await snapshot();
          const now = JSON.stringify(settled);
          const still = now === previous;
          previous = now;
          return still;
        },
        { message: "the sheet never stopped moving", intervals: [100], timeout: 10_000 },
      )
      .toBe(true);
    const boxes = settled.map(({ button: box, icon }, i) => {
      const answer = answers[i];
      expect(box.width, `${answer} width`).toBeGreaterThanOrEqual(44);
      expect(box.height, `${answer} height`).toBeGreaterThanOrEqual(44);
      // The icon sits inside its button's box.
      expect(icon.x, `${answer} icon left`).toBeGreaterThanOrEqual(box.x);
      expect(icon.y, `${answer} icon top`).toBeGreaterThanOrEqual(box.y);
      expect(icon.x + icon.width, `${answer} icon right`).toBeLessThanOrEqual(box.x + box.width);
      expect(icon.y + icon.height, `${answer} icon bottom`).toBeLessThanOrEqual(box.y + box.height);
      return { answer, ...box };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const [a, b] = [boxes[i], boxes[j]];
        const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
        expect(apart, `${a.answer} overlaps ${b.answer}`).toBe(true);
      }
    }
  });

  test("Crave: Added to Liked. with Undo; the row shows Crave; Liked with the star; Undo brings the button back (AC-04-16, AC-04-03, AC-04-09)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Crave", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(toast(page)).toContainText("Added to Liked.");
    await expect(row(page, name)).toContainText("Crave");
    await expect
      .poll(() => feedbackOf(userId))
      .toEqual([{ answer: "crave", rating: null, reasons: [], version_id: DISH, undone: false }]);
    const signals = await signalsOf(userId);
    expect(signals.map((s) => s.kind)).toContain("crave");
    for (const s of signals) expect(s).toMatchObject({ version_id: DISH, source: "feedback", undone: false });
    expect(await listsOf(userId)).toEqual([{ list: "liked", crave: true }]);

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(row(page, name).getByRole("button", { name: "How was it?" })).toBeVisible();
    await expect.poll(async () => (await signalsOf(userId)).every((s) => s.undone)).toBe(true);
    expect(await listsOf(userId)).toEqual([]);
    expect((await feedbackOf(userId))[0]).toMatchObject({ answer: "crave", undone: true });

    await page.reload();
    await expect(row(page, name).getByRole("button", { name: "How was it?" })).toBeVisible();
  });

  test("Would order on a Want to eat dish: it moves to Liked; Undo puts it back on Want to eat (AC-04-16, AC-04-09)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await withDb((db) =>
      db.query(
        `insert into public.user_dish_lists (user_id, list, dish_id, version_id, source)
         values ($1, 'want_to_eat', $2, $2, 'swipe')`,
        [userId, DISH],
      ),
    );
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Would order", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(toast(page)).toContainText("Added to Liked.");
    await expect(row(page, name)).toContainText("Would order");
    await expect.poll(() => listsOf(userId)).toEqual([{ list: "liked", crave: false }]);

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(row(page, name).getByRole("button", { name: "How was it?" })).toBeVisible();
    await expect.poll(() => listsOf(userId)).toEqual([{ list: "want_to_eat", crave: false }]);
    expect(await stampCount(userId)).toBe(1);
  });

  test("Wouldn't order: the shared chips, Done, the toast and Undo; Don't show again → Not for me; the stamp stays (AC-04-07, AC-04-08, AC-04-09, AC-06-06)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Wouldn't order", exact: true }).click();
    await expect(sheet.getByText("What didn't work?", { exact: true })).toBeVisible();
    // Issue #282 adds the two picker chips back (AC-04-07): all five shared chips, all off.
    for (const chip of ["Too spicy", "Too sweet", "Has something I don't eat", "Not the version I know", "Don't show again"]) {
      await expect(sheet.getByRole("button", { name: chip })).toHaveAttribute("aria-pressed", "false");
    }
    await expect(sheet.getByRole("button", { name: "Done" })).not.toHaveAttribute("aria-disabled");
    await sheet.getByRole("button", { name: "Too sweet" }).click();
    await sheet.getByRole("button", { name: "Don't show again" }).click();
    await expect(sheet.getByRole("button", { name: "Too sweet" })).toHaveAttribute("aria-pressed", "true");
    await sheet.getByRole("button", { name: "Done" }).click();

    await expect(sheet).toHaveCount(0);
    await expect(toast(page)).toContainText("Got it. We'll show fewer dishes like this.");
    await expect(row(page, name)).toContainText("Wouldn't order");
    await expect
      .poll(() => feedbackOf(userId))
      .toEqual([
        { answer: "wouldnt_order", rating: null, reasons: ["too_sweet", "dont_show"], version_id: DISH, undone: false },
      ]);
    const signals = await signalsOf(userId);
    for (const s of signals) expect(s).toMatchObject({ kind: "wouldnt_order", version_id: DISH, source: "feedback" });
    expect(signals.flatMap((s) => (s.chip ? [s.chip] : [])).sort()).toEqual(["dont_show", "too_sweet"]);
    expect(await listsOf(userId)).toEqual([{ list: "not_for_me", crave: false }]);
    expect(await stampCount(userId)).toBe(1);

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await signalsOf(userId)).every((s) => s.undone)).toBe(true);
    expect(await listsOf(userId)).toEqual([]);
    expect((await feedbackOf(userId))[0]).toMatchObject({ answer: "wouldnt_order", undone: true });
    await expect(row(page, name).getByRole("button", { name: "How was it?" })).toBeVisible();
    expect(await stampCount(userId)).toBe(1);
  });

  test("Wouldn't order, Done with zero chips: stored with no reasons and no list (AC-04-07)", async ({ page }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Wouldn't order", exact: true }).click();
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(row(page, name)).toContainText("Wouldn't order");
    await expect
      .poll(() => feedbackOf(userId))
      .toEqual([{ answer: "wouldnt_order", rating: null, reasons: [], version_id: DISH, undone: false }]);
    expect(await listsOf(userId)).toEqual([]);
  });

  // Round 4 (owner decision 2026-12-25; a11y review round 2 finding 6): when the chips wrap, every chip's tap target is
  // at least 44x44 and no two targets overlap, so a tap at the bottom edge of a chip never toggles the chip below.
  test("reason chips: 44x44 tap targets that never overlap, also when they wrap (DESIGN 8, AC-04-07)", async ({ page }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Wouldn't order", exact: true }).click();
    const group = sheet.getByRole("group", { name: "What didn't work?" });
    await expect(group).toBeVisible();
    // Two pressed chips carry a checkmark and are wider, so the three chips wrap at 390 px.
    await group.getByRole("button", { name: "Too spicy" }).click();
    await group.getByRole("button", { name: "Too sweet" }).click();
    await expect(group.getByRole("button", { name: "Too sweet" })).toHaveAttribute("aria-pressed", "true");

    /**
     * The tap target of each chip: the button's own box joined with its ::before / ::after box when that pseudo-element
     * is drawn (the kit's small buttons widen their hit area with an absolutely positioned, centred ::before).
     */
    const targets = await group.evaluate((el) => {
      const px = (v: string) => (v.endsWith("px") ? parseFloat(v) : NaN);
      return [...el.querySelectorAll("button")].map((b) => {
        const r = b.getBoundingClientRect();
        let box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        for (const pseudo of ["::before", "::after"]) {
          const s = getComputedStyle(b, pseudo);
          if (s.content === "none" || s.display === "none") continue;
          const w = px(s.width);
          const h = px(s.height);
          if (!Number.isFinite(w) || !Number.isFinite(h)) continue;
          // Centred on the button (top/left 50 % with a -50 % translate), as the kit draws it.
          const cx = (r.left + r.right) / 2;
          const cy = (r.top + r.bottom) / 2;
          box = {
            left: Math.min(box.left, cx - w / 2),
            top: Math.min(box.top, cy - h / 2),
            right: Math.max(box.right, cx + w / 2),
            bottom: Math.max(box.bottom, cy + h / 2),
          };
        }
        return { label: (b.textContent ?? "").trim(), ...box };
      });
    });
    expect(targets.map((t) => t.label)).toEqual([
      "Too spicy",
      "Too sweet",
      "Has something I don't eat",
      "Not the version I know",
      "Don't show again",
    ]);

    for (const t of targets) {
      expect(t.right - t.left, `${t.label} width`).toBeGreaterThanOrEqual(44);
      expect(t.bottom - t.top, `${t.label} height`).toBeGreaterThanOrEqual(44);
    }
    for (let i = 0; i < targets.length; i++) {
      for (let j = i + 1; j < targets.length; j++) {
        const a = targets[i];
        const b = targets[j];
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        expect(overlapX > 0.5 && overlapY > 0.5, `${a.label} and ${b.label} tap targets overlap`).toBe(false);
      }
    }

    // A tap 2 px inside the bottom edge of a first-row chip's target toggles that chip, not the one below.
    const topRow = Math.min(...targets.map((t) => t.top));
    const pair = targets
      .filter((a) => a.top === topRow)
      .flatMap((a) =>
        targets
          .filter((b) => b.top > a.top + 1 && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4)
          .map((b) => ({ a, b })),
      )[0];
    test.skip(!pair, "the chips did not wrap into rows that share x positions at this width");
    const { a, b } = pair!;
    const x = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;
    const y = a.bottom - 2;
    const aChip = group.getByRole("button", { name: a.label });
    const bChip = group.getByRole("button", { name: b.label });
    const aBefore = await aChip.getAttribute("aria-pressed");
    const bBefore = await bChip.getAttribute("aria-pressed");
    await page.mouse.click(x, y);
    await expect(aChip, `tap at the bottom edge of ${a.label}`).toHaveAttribute(
      "aria-pressed",
      aBefore === "true" ? "false" : "true",
    );
    await expect(bChip, `${b.label} must not change`).toHaveAttribute("aria-pressed", bBefore ?? "false");
  });
});

/**
 * Issue #282: the shared ingredient picker in How was it? (AC-04-07, AC-12-05, AC-02-36, AC-07-26, AC-04-09,
 * AC-05-29). The e2e dish gets two `dish_ingredients` rows when it has none (a locally loaded catalog may already have
 * them); only the rows this test added are deleted afterwards. Serial mode keeps this describe in one worker, so its
 * `beforeAll` runs once and its cleanup cannot remove rows another worker is still using; the insert is idempotent
 * (`on conflict do nothing`) and only rows this worker actually inserted are recorded for cleanup.
 */
test.describe("How was it? ingredient picker (#282)", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!hasStack && !required, "local Supabase stack not configured");

  const added: { tier: string; position: number }[] = [];
  let ingredients: string[] = [];
  /** The skip term the first ingredient is stored as (`ingredient_norm`, the lexicon-normalised name). */
  let firstNorm = "";

  test.beforeAll(async () => {
    expect(hasStack, "FH_REQUIRE_SUPABASE_TESTS=1 but NEXT_PUBLIC_SUPABASE_URL is not a local stack").toBe(true);
    await withDb(async (db) => {
      const existing = await db.query("select 1 from public.dish_ingredients where dish_id = $1 limit 1", [DISH]);
      if (existing.rowCount === 0) {
        for (const [position, ingredient] of [
          [1, "trout"],
          [2, "red onion"],
        ] as const) {
          const inserted = await db.query(
            `insert into public.dish_ingredients (dish_id, tier, position, ingredient, ingredient_norm, prominence, drives, is_optional)
             values ($1, 'body', $2, $3, $3, 0.6, array[]::text[], false)
             on conflict do nothing`,
            [DISH, position, ingredient],
          );
          if (inserted.rowCount === 1) added.push({ tier: "body", position });
        }
      }
      const rows = (
        await db.query<{ ingredient: string; ingredient_norm: string }>(
          "select ingredient, ingredient_norm from public.dish_ingredients where dish_id = $1 order by tier, position",
          [DISH],
        )
      ).rows;
      ingredients = rows.map((r) => r.ingredient);
      firstNorm = rows[0]!.ingredient_norm;
    });
  });

  test.afterAll(async () => {
    await withDb(async (db) => {
      for (const r of added) {
        await db.query("delete from public.dish_ingredients where dish_id = $1 and tier = $2 and position = $3", [DISH, r.tier, r.position]);
      }
      if (createdEmails.length > 0) await db.query("delete from auth.users where email = any ($1::text[])", [createdEmails]);
    });
  });

  const skipTermsOf = (userId: string) =>
    withDb(async (db) =>
      (await db.query<{ term: string }>("select term from public.user_skip_terms where user_id = $1 order by term", [userId])).rows.map(
        (r) => r.term,
      ),
    );

  test("cancel records nothing and leaves the chip unselected (AC-02-36, AC-04-07)", async ({ page }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Wouldn't order", exact: true }).click();
    await sheet.getByRole("button", { name: "Has something I don't eat" }).click();
    const picker = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: ingredients[0], exact: true }) });
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Cancel" }).click();
    await expect(picker).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Has something I don't eat" })).toHaveAttribute("aria-pressed", "false");
    expect(await skipTermsOf(userId)).toEqual([]);
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect
      .poll(() => feedbackOf(userId))
      .toEqual([{ answer: "wouldnt_order", rating: null, reasons: [], version_id: DISH, undone: false }]);
    expect(await skipTermsOf(userId)).toEqual([]);
  });

  test("a picked ingredient joins the skip terms and Food rules; Undo of the answer keeps it (AC-07-26, AC-05-29, AC-04-09, AC-12-08)", async ({
    page,
  }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Wouldn't order", exact: true }).click();
    await sheet.getByRole("button", { name: "Has something I don't eat" }).click();
    const pick = ingredients[0]!;
    await page.getByRole("dialog").getByRole("button", { name: pick, exact: true }).click();
    await expect(sheet.getByRole("button", { name: "Has something I don't eat" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => skipTermsOf(userId)).toEqual([firstNorm]);

    await sheet.getByRole("button", { name: "Done" }).click();
    await expect
      .poll(() => feedbackOf(userId))
      .toEqual([{ answer: "wouldnt_order", rating: null, reasons: ["has_avoided"], version_id: DISH, undone: false }]);

    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await feedbackOf(userId))[0]?.undone).toBe(true);
    expect(await skipTermsOf(userId)).toEqual([firstNorm]);

    // The rules summary row on My Taste (today "My rules", DESIGN 6.8 "Food rules: {summary}") lists it (AC-05-13, AC-05-29).
    await page.goto("/my-taste");
    await expect(page.getByRole("link", { name: /^(My rules|Food rules)/ })).toContainText(new RegExp(firstNorm, "i"));
  });

  test("picker options: 44 high tap targets that never overlap (DESIGN 8, the #252 rule)", async ({ page }) => {
    const userId = await newUser(page);
    await eaten(userId);
    const name = await dishName();
    const sheet = await openSheet(page, name);
    await sheet.getByRole("button", { name: "Wouldn't order", exact: true }).click();
    await sheet.getByRole("button", { name: "Has something I don't eat" }).click();
    const picker = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: ingredients[0], exact: true }) });
    await expect(picker).toBeVisible();
    const boxes: { label: string; x: number; y: number; width: number; height: number }[] = [];
    for (const label of [...ingredients, "Cancel"]) {
      const box = await picker.getByRole("button", { name: label, exact: true }).boundingBox();
      expect(box, label).not.toBeNull();
      boxes.push({ label, ...box! });
    }
    for (const b of boxes) {
      expect(b.width, `${b.label} width`).toBeGreaterThanOrEqual(44);
      expect(b.height, `${b.label} height`).toBeGreaterThanOrEqual(44);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        expect(overlapX > 0.5 && overlapY > 0.5, `${a.label} and ${b.label} overlap`).toBe(false);
      }
    }
  });
});
