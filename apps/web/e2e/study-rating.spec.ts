/**
 * Rating study: the onboarding questions and the rating step (issue #78, feature 11). Step 1 asks where home is
 * with the onboarding components and no name (AC-11-30); the rating step shows "{n} of 30", saves every tap, asks
 * "Would you try it?" after "Haven't had it", and resumes at the same dish after a reload (AC-11-31, AC-11-32).
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI).
 *
 * Seeds 40 main dishes (ids FHTEST-STUDY-*) and activates its own engine_config version, so the server's catalog
 * snapshot reloads with them; the previous active version is restored afterwards. The seeded dishes leave the
 * catalog-coverage footnote of onboarding step 3 as it is (their egg, shellfish and soy statuses are unknown, the
 * rules the footnote names when the catalog has no mains). Raters are inserted with the sentinel consent time
 * CONSENT_SENTINEL, which e2e/study-consent.spec.ts leaves out of its row counts, as the specs run in parallel.
 */
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

import { DEFAULT_ENGINE_CONFIG } from "../src/engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS } from "../src/engine/types";
import { FALLBACK_INCOMPLETE_RULES } from "../src/features/rules/rules";

// The local stack's Postgres (built-in local password, the same on every machine; not a secret).
const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const PREFIX = "FHTEST-STUDY-";
const VERSION = "fh-e2e-study-rating-v1";
/** Raters made by this spec consent at this time; study-consent.spec.ts does not count their rows. */
const CONSENT_SENTINEL = "2001-01-01T00:00:00Z";
const RICE = { base: [], body: [{ ingredient: "rice", prominence: 0.9, drives: [] }], accent: [] };
const DISHES = Array.from({ length: 40 }, (_, i) => ({
  id: `${PREFIX}${String(i).padStart(2, "0")}`,
  country: i < 15 ? "JP" : "NL",
}));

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

async function seedDish(db: pg.Client, id: string, country: string): Promise<void> {
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates)
     values ($1, $1, 'catalog', 'flavor_hunter_catalog', 'test', 'Study test dish ' || right($1, 2), null,
             'study test dish ' || $1, 'Test', null, $2, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 4}`).join(", ")}, null, $3::jsonb, 0, false, array[]::text[],
             'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled', '[]'::jsonb)`,
    [id, country, JSON.stringify(RICE), ...FLAVOUR_DIMENSIONS.map((dim) => (dim === "chili_heat" ? 0 : 0.5))],
  );
  for (const rule of DIETARY_RULES) {
    const status = (FALLBACK_INCOMPLETE_RULES as readonly string[]).includes(rule) ? "unknown" : "compatible";
    await db.query(
      `insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from, labelled_status)
       values ($1, $2, $3, 'label', 'test', $3)`,
      [id, rule, status],
    );
  }
}

const raters: string[] = [];

/** A participant who consented (sentinel time), with the study cookie set in this browser. */
async function newRater(page: Page): Promise<string> {
  const id = await withDb(async (db) => {
    const { rows } = await db.query<{ study_id: string }>(
      "insert into public.study_participants (consent_at) values ($1) returning study_id",
      [CONSENT_SENTINEL],
    );
    return rows[0].study_id;
  });
  raters.push(id);
  await page.context().addCookies([{ name: "fh_study", value: id, domain: "localhost", path: "/study" }]);
  return id;
}

test.describe("rating study: questions and rating", () => {
  test("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    test.skip(!required, "only checked in CI");
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL unset or not local").toBe(true);
  });

  test.describe("on the local stack", () => {
    test.describe.configure({ mode: "serial" });
    test.skip(!hasStack, "needs the local Supabase stack");
    let previouslyActive: string | null = null;

    test.beforeAll(async () => {
      await withDb(async (db) => {
        await db.query("delete from public.dishes where dish_id like $1", [`${PREFIX}%`]);
        await db.query("delete from public.engine_config where version = $1", [VERSION]);
        for (const d of DISHES) await seedDish(db, d.id, d.country);
        const { rows } = await db.query<{ version: string }>(
          "update public.engine_config set is_active = false where is_active returning version",
        );
        previouslyActive = rows[0]?.version ?? null;
        await db.query("insert into public.engine_config (version, config, is_active) values ($1, $2, true)", [
          VERSION,
          JSON.stringify({ ...DEFAULT_ENGINE_CONFIG, version: VERSION }),
        ]);
      });
    });

    test.afterAll(async () => {
      await withDb(async (db) => {
        if (raters.length) {
          await db.query("delete from public.study_participants where study_id = any ($1::uuid[])", [raters]);
        }
        await db.query("delete from public.engine_config where version = $1", [VERSION]);
        if (previouslyActive) {
          await db.query("update public.engine_config set is_active = true where version = $1", [previouslyActive]);
        }
        await db.query("delete from public.dishes where dish_id like $1", [`${PREFIX}%`]);
      });
    });

    test("the questions start with where home is, with no name field (AC-11-30)", async ({ page }) => {
      await newRater(page);
      await page.goto("/study/start");
      await expect(page.getByRole("heading", { level: 1, name: "Where's home?" })).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "Step 1 of 4" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "First name (optional)" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Withdraw from the study" })).toBeAttached();

      await page.getByRole("button", { name: "Skip for now" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Your top 3 dishes" })).toBeVisible();
      const step = await withDb(async (db) => {
        const { rows } = await db.query("select onboarding_step, homes from public.study_profiles where study_id = $1", [
          raters[raters.length - 1],
        ]);
        return rows[0];
      });
      expect(step).toEqual({ onboarding_step: 2, homes: [] });
    });

    test("rates one dish at a time with n of 30, saves every tap, and resumes after a reload (AC-11-31, AC-11-32)", async ({
      page,
    }) => {
      const studyId = await newRater(page);
      const favourite = DISHES[0].id;
      await withDb((db) =>
        db.query(
          `insert into public.study_profiles (study_id, onboarding_step, homes, favourites, rules, heat, numbing,
                                              onboarding_done_at)
           values ($1, 4, array['JP'], array[$2], array[]::text[], 'extra_hot', 'bring_the_tingle', now())`,
          [studyId, favourite],
        ),
      );

      // Answered questions go straight to the rating step.
      await page.goto("/study/start");
      await expect(page).toHaveURL(/\/study\/rate$/);
      await expect(page.getByText("1 of 30")).toBeVisible();
      const first = await page.getByRole("heading", { level: 1 }).textContent();

      await page.getByRole("button", { name: "Loved it" }).click();
      await expect(page.getByText("2 of 30")).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(first!);

      await page.getByRole("button", { name: "Haven't had it" }).click();
      await expect(page.getByRole("heading", { name: "Would you try it?" })).toBeVisible();

      await page.reload();
      await expect(page.getByText("2 of 30")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Would you try it?" })).toBeVisible();
      await page.getByRole("button", { name: "Yes" }).click();
      await expect(page.getByText("3 of 30")).toBeVisible();

      await page.reload();
      await expect(page.getByText("3 of 30")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Have you had it?" })).toBeVisible();

      const saved = await withDb(async (db) => {
        const profile = await db.query("select sample, sample_seed from public.study_profiles where study_id = $1", [
          studyId,
        ]);
        const ratings = await db.query(
          "select eaten, rating, would_try from public.study_ratings where study_id = $1 order by created_at",
          [studyId],
        );
        const events = await db.query(
          "select count(*)::int as n from public.study_events where study_id = $1 and event_name = 'study_rating'",
          [studyId],
        );
        return { profile: profile.rows[0], ratings: ratings.rows, nEvents: events.rows[0].n };
      });
      const sample = saved.profile.sample as { dish_id: string }[];
      expect(sample).toHaveLength(30);
      expect(sample.map((e) => e.dish_id)).not.toContain(favourite);
      expect(saved.profile.sample_seed).not.toBeNull();
      expect(saved.ratings).toEqual([
        { eaten: true, rating: "loved", would_try: null },
        { eaten: false, rating: null, would_try: "yes" },
      ]);
      expect(saved.nEvents).toBe(2);
    });
  });
});
