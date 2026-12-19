/**
 * Rating study consent and withdraw (issue #77, feature 11): the consent screen says what is collected, that results
 * use a random study id only, and how to withdraw, and nothing is stored before "I agree" (AC-11-29); the withdraw
 * link is on every study screen and deletes every study row of the rater (AC-11-33).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI). Serial: the first test counts every
 * participant row, so no other study test may add one meanwhile. e2e/study-rating.spec.ts runs in parallel and adds
 * raters with the sentinel consent time OTHER_SPEC_CONSENT; their rows are left out of the counts.
 */
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const STUDY_TABLES = ["study_participants", "study_ratings", "study_annotations", "study_events"] as const;
const WITHDRAW_LINK = "Withdraw from the study";
/** The consent time of raters made by e2e/study-rating.spec.ts. */
const OTHER_SPEC_CONSENT = "2001-01-01T00:00:00Z";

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

async function countRows(table: string, studyId?: string): Promise<number> {
  return withDb(async (db) => {
    const { rows } = studyId
      ? await db.query(`select count(*) as n from public.${table} where study_id = $1`, [studyId])
      : await db.query(
          `select count(*) as n from public.${table} where study_id not in
             (select study_id from public.study_participants where consent_at = $1)`,
          [OTHER_SPEC_CONSENT],
        );
    return Number(rows[0].n);
  });
}

async function studyIdCookie(page: Page): Promise<string | undefined> {
  return (await page.context().cookies()).find((c) => c.name === "fh_study")?.value;
}

const created: string[] = [];

test.describe("rating study consent", () => {
  test.describe.configure({ mode: "serial" });

  test("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    test.skip(!required, "only checked in CI");
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL unset or not local").toBe(true);
  });

  test.describe("on the local stack", () => {
    test.skip(!hasStack, "needs the local Supabase stack");

    test.afterAll(async () => {
      if (created.length === 0) return;
      await withDb((db) =>
        db.query("delete from public.study_participants where study_id = any ($1::uuid[])", [created]),
      );
    });

    test("the consent screen explains the study and stores nothing before I agree (AC-11-29)", async ({ page }) => {
      const before = await Promise.all(STUDY_TABLES.map((t) => countRows(t)));

      await page.goto("/study");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("heading", { name: "What we collect" })).toBeVisible();
      await expect(page.getByText(/random study id/i).first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "How to withdraw" })).toBeVisible();
      await expect(page.getByRole("link", { name: WITHDRAW_LINK })).toBeVisible();
      await expect(page.getByRole("button", { name: "I agree" })).toBeVisible();
      await page.reload();

      expect(await Promise.all(STUDY_TABLES.map((t) => countRows(t)))).toEqual(before);
      expect(await studyIdCookie(page)).toBeUndefined();
    });

    test("I agree starts the study once; withdraw deletes every study row (AC-11-29, AC-11-33)", async ({ page }) => {
      await page.goto("/study");
      await page.getByRole("button", { name: "I agree" }).click();
      await expect(page).toHaveURL(/\/study\/start$/);

      const studyId = await studyIdCookie(page);
      expect(studyId).toMatch(/^[0-9a-f-]{36}$/);
      created.push(studyId!);
      expect(await countRows("study_participants", studyId)).toBe(1);
      const events = await withDb(async (db) => {
        const { rows } = await db.query("select event_name from public.study_events where study_id = $1", [studyId]);
        return rows.map((r) => r.event_name);
      });
      expect(events).toEqual(["study_started"]);

      // Coming back to the consent screen and agreeing again resumes the same study id.
      await page.goto("/study");
      await page.getByRole("button", { name: "I agree" }).click();
      await expect(page).toHaveURL(/\/study\/start$/);
      expect(await studyIdCookie(page)).toBe(studyId);
      expect(await countRows("study_participants", studyId)).toBe(1);
      expect(await countRows("study_events", studyId)).toBe(1);

      // Answers saved later in the study go too.
      await withDb(async (db) => {
        await db.query(
          "insert into public.study_ratings (study_id, dish_id, eaten, rating) values ($1, 'EA-JP-044/ref', true, 'fine')",
          [studyId],
        );
        await db.query(
          "insert into public.study_annotations (study_id, dish_id, dimension, value) values ($1, 'EA-JP-044/ref', 'sweet', 4)",
          [studyId],
        );
      });

      await page.getByRole("link", { name: WITHDRAW_LINK }).click();
      await expect(page).toHaveURL(/\/study\/withdraw$/);
      await expect(page.getByRole("link", { name: WITHDRAW_LINK })).toBeVisible();
      await page.getByRole("button", { name: "Withdraw and delete my answers" }).click();
      await expect(page).toHaveURL(/\/study\/withdrawn$/);
      await expect(page.getByRole("heading", { name: "Your answers are deleted" })).toBeVisible();
      await expect(page.getByRole("link", { name: WITHDRAW_LINK })).toBeVisible();

      for (const table of STUDY_TABLES) expect(await countRows(table, studyId), table).toBe(0);
      expect(await studyIdCookie(page)).toBeUndefined();

      // The study screen after consent is closed again: it sends the rater back to the consent screen.
      await page.goto("/study/start");
      await expect(page).toHaveURL(/\/study$/);
    });
  });
});
