/**
 * Annotation mode of the study (issue #95, feature 11, AC-11-34): per dish the name, place and a neutral description,
 * a 0-10 control per dimension with its definition and two anchors, serving temperature as 5 choices, how sure 1-3
 * and a note; the order differs per rater; answers save and the session resumes; no catalog (LLM) value is in the DOM.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI). The annotation dishes are added to the
 * catalog by the global setup (e2e/study-annotation-seed.ts). Raters are inserted with the sentinel consent time
 * CONSENT_SENTINEL, which e2e/study-consent.spec.ts leaves out of its row counts, as the specs run in parallel.
 */
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { annotationOrder } from "../src/features/study/annotation/order";
import { ANNOTATION_DIMENSIONS } from "../src/features/study/annotation/rubric";
import { LLM_VALUE } from "./study-annotation-seed";

const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const CONSENT_SENTINEL = "2001-01-01T00:00:00Z";
const IDS = ANNOTATION_SET.map((d) => d.dishId);
/** Two fixed study ids whose seeded orders start with different dishes (checked below). */
const RATER_A = "a0000000-0000-4000-8000-00000000a951";
const RATER_B = "b0000000-0000-4000-8000-00000000b951";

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

/** A rater who consented (sentinel time) and answered the questions (no rules), with the study cookie set. */
async function rater(page: Page, studyId: string): Promise<void> {
  await withDb(async (db) => {
    await db.query("delete from public.study_participants where study_id = $1", [studyId]);
    await db.query("insert into public.study_participants (study_id, consent_at) values ($1, $2)", [
      studyId,
      CONSENT_SENTINEL,
    ]);
    await db.query(
      `insert into public.study_profiles (study_id, onboarding_step, homes, favourites, rules, heat, numbing,
                                          onboarding_done_at)
       values ($1, 4, array[]::text[], array[]::text[], array[]::text[], 'extra_hot', 'bring_the_tingle', now())`,
      [studyId],
    );
  });
  await page.context().addCookies([{ name: "fh_study", value: studyId, domain: "localhost", path: "/study" }]);
}

const dishName = (dishId: string) =>
  withDb(async (db) => {
    const { rows } = await db.query<{ canonical_name: string }>(
      "select canonical_name from public.dishes where dish_id = $1",
      [dishId],
    );
    return rows[0].canonical_name;
  });

test.describe("study annotation mode (AC-11-34)", () => {
  test("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    test.skip(!required, "only checked in CI");
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL unset or not local").toBe(true);
  });

  test.describe("on the local stack", () => {
    test.skip(!hasStack, "needs the local Supabase stack");

    test.afterAll(async () => {
      await withDb((db) =>
        db.query("delete from public.study_participants where study_id = any ($1::uuid[])", [[RATER_A, RATER_B]]),
      );
    });

    test("a browser without a study goes to the consent screen first, keeping the annotation link", async ({ page }) => {
      await page.goto("/study/annotate");
      await expect(page).toHaveURL(/\/study\?next=annotate$/);
      await expect(page.getByRole("button", { name: "I agree" })).toBeVisible();
    });

    test("the dish order differs per rater (seeded by the study id)", async ({ browser }) => {
      const firstA = annotationOrder(RATER_A, IDS)[0];
      const firstB = annotationOrder(RATER_B, IDS)[0];
      expect(firstA).not.toBe(firstB);

      for (const [id, first] of [
        [RATER_A, firstA],
        [RATER_B, firstB],
      ] as const) {
        const context = await browser.newContext();
        const page = await context.newPage();
        await rater(page, id);
        await page.goto("/study/annotate");
        await expect(page.getByText(`1 of ${IDS.length}`)).toBeVisible();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(await dishName(first));
        await expect(page.getByText(ANNOTATION_SET.find((d) => d.dishId === first)!.description)).toBeVisible();
        await context.close();
      }
    });

    test("shows every control, saves the answers, resumes after a reload, and shows no LLM value", async ({ page }) => {
      const studyId = "c0000000-0000-4000-8000-00000000c951";
      await rater(page, studyId);
      try {
        const order = annotationOrder(studyId, IDS);
        await page.goto("/study/annotate");
        await expect(page.getByText(`1 of ${IDS.length}`)).toBeVisible();

        // No catalog value anywhere in the page, including the data passed to client components.
        expect(await page.content()).not.toContain(String(LLM_VALUE));

        await expect(page.getByRole("slider")).toHaveCount(ANNOTATION_DIMENSIONS.length);
        const sweet = ANNOTATION_DIMENSIONS.find((d) => d.key === "sweet")!;
        const group = page.getByRole("group", { name: sweet.label });
        await expect(group.getByText(sweet.definition)).toBeVisible();
        await expect(group.getByText(`${sweet.low.score}: ${sweet.low.example}`)).toBeVisible();
        await expect(group.getByText(`${sweet.high.score}: ${sweet.high.example}`)).toBeVisible();
        await expect(page.getByRole("radiogroup", { name: "Serving temperature" }).getByRole("radio")).toHaveCount(5);
        await expect(page.getByRole("radiogroup", { name: "How sure are you?" }).getByRole("radio")).toHaveCount(3);

        // Sweet 5 -> 7 with the keyboard (an unset slider rests at 5); the other scales stay "can't judge".
        const slider = page.getByRole("slider", { name: "Sweet" });
        await slider.focus();
        await slider.press("ArrowRight");
        await slider.press("ArrowRight");
        await expect(slider).toHaveAttribute("aria-valuetext", "7");
        await page.getByRole("radio", { name: "Hot" }).check();
        await page.getByRole("radio", { name: "Fairly sure" }).check();
        await page.getByRole("textbox", { name: "Note (optional)" }).fill("Had it once.");
        await page.getByRole("button", { name: "Save and continue" }).click();
        await expect(page.getByText(`2 of ${IDS.length}`)).toBeVisible();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(await dishName(order[1]));

        await page.reload();
        await expect(page.getByText(`2 of ${IDS.length}`)).toBeVisible();
        await page.getByRole("button", { name: "I haven't eaten this" }).click();
        await expect(page.getByText(`3 of ${IDS.length}`)).toBeVisible();

        const saved = await withDb(async (db) => ({
          dishes: (
            await db.query(
              `select dish_id, eaten, sure, note, rubric_version from public.study_annotation_dishes
               where study_id = $1 order by created_at`,
              [studyId],
            )
          ).rows,
          values: (
            await db.query(
              "select dish_id, dimension, value from public.study_annotations where study_id = $1 order by dimension",
              [studyId],
            )
          ).rows,
        }));
        expect(saved.dishes).toEqual([
          { dish_id: order[0], eaten: true, sure: 2, note: "Had it once.", rubric_version: "annotation-rubric-v1" },
          { dish_id: order[1], eaten: false, sure: null, note: null, rubric_version: "annotation-rubric-v1" },
        ]);
        expect(saved.values).toEqual([
          { dish_id: order[0], dimension: "serving_temperature", value: 4 },
          { dish_id: order[0], dimension: "sweet", value: 7 },
        ]);
      } finally {
        await withDb((db) => db.query("delete from public.study_participants where study_id = $1", [studyId]));
      }
    });
  });
});
