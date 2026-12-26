/**
 * Issue #284: the version_id insert triggers (#265, `fill_version_id_from_dish` and `feedback_fill_version_id`) look
 * up the common version of the dish's concept among `source = catalog` rows only, ignoring `relabel_pending` rows
 * (AC-11-48: a writer that sends no version_id gets the common version of the dish's concept; AC-11-44, AC-12-24: the
 * common version is a catalog row; AC-11-49 [safety]: a relabel_pending dish is never recommended, so no answer may be
 * stored against it by default).
 *
 *   - a concept with a catalog common row and a relabel_pending row also marked common (the pending id sorts first):
 *     a row written without a version_id, on the catalog common row or on a catalog sibling, stores the catalog
 *     common row, in swipe_actions, feedback (through the meal log dish) and user_signals;
 *   - a concept whose only common row is relabel_pending: the lookup finds no catalog common row, so the trigger
 *     falls back to the dish id itself (never the pending row, never null, AC-12-02).
 *
 * Synthetic catalog rows only (ids starting with FHTEST-VTP-). Each test runs as the `postgres` role inside a
 * transaction that is rolled back. Runs against the local Supabase stack; skipped without one unless
 * FH_REQUIRE_SUPABASE_TESTS=1.
 */
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { FLAVOUR_DIMENSIONS } from "../../src/engine/types";
import { connectDb, hasStack, required, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;

const PREFIX = "FHTEST-VTP-";
/** A concept with a catalog common row and a pending row also marked common; "/a" sorts before "/ref". */
const BOTH = `${PREFIX}BOTH`;
const BOTH_PENDING = `${BOTH}/a`;
const BOTH_COMMON = `${BOTH}/ref`;
const BOTH_SIBLING = `${BOTH}/street`;
/** A concept whose only common row is a pending one. */
const ONLY = `${PREFIX}ONLY`;
const ONLY_PENDING = `${ONLY}/a`;
const ONLY_CATALOG = `${ONLY}/ref`;

type Source = "catalog" | "relabel_pending";

/** Inserts one synthetic dish row with the given concept, common-version flag and source. */
async function seedDish(
  db: pg.ClientBase,
  dishId: string,
  conceptId: string,
  isCommon: boolean,
  source: Source,
): Promise<void> {
  const flavour = FLAVOUR_DIMENSIONS.map(() => 0.5);
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, is_common_version, source, catalog_source, batch, canonical_name, variant_label,
        name_norm, region, subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus,
        rating_source, label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar,
        numbing_level, numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version,
        make_time_min, make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us,
        eat_out_us_source, native_name_candidates)
     values ($1, $2, $3, $4, 'flavor_hunter_catalog', 'test', $1, null, lower($1), 'Version trigger region',
             null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 6}`).join(", ")},
             null, $5::jsonb, 0, false, array[]::text[], 'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null,
             'unlabelled', '[]'::jsonb)`,
    [
      dishId,
      conceptId,
      isCommon,
      source,
      JSON.stringify({
        base: [],
        body: [{ ingredient: "rice", prominence: 0.9, drives: [] }],
        accent: [],
      }),
      ...flavour,
    ],
  );
}

async function seedCatalog(db: pg.ClientBase): Promise<void> {
  await seedDish(db, BOTH_PENDING, BOTH, true, "relabel_pending");
  await seedDish(db, BOTH_COMMON, BOTH, true, "catalog");
  await seedDish(db, BOTH_SIBLING, BOTH, false, "catalog");
  await seedDish(db, ONLY_PENDING, ONLY, true, "relabel_pending");
  await seedDish(db, ONLY_CATALOG, ONLY, false, "catalog");
}

describe("version_id insert triggers ignore relabel_pending rows (#284, AC-11-48, AC-11-44, AC-12-24)", () => {
  it.runIf(required)(
    "the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1",
    () => {
      expect(
        hasStack,
        "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local",
      ).toBe(true);
    },
  );

  describe.runIf(hasStack)("on the local stack, as the table owner", () => {
    let db: pg.Client;

    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      await db?.end();
    });

    let openBatch: string | null = null;
    let position = 0;
    async function batch(): Promise<string> {
      if (openBatch === null) {
        const { rows } = await db.query<{ id: string }>(
          "insert into public.swipe_batches (user_id, dish_ids) values ($1, $2) returning id",
          [A, [BOTH_COMMON, BOTH_SIBLING, ONLY_CATALOG]],
        );
        openBatch = rows[0].id;
      }
      return openBatch;
    }
    async function swipeVersion(dishId: string): Promise<string | null> {
      const b = await batch();
      const pos = ++position;
      const { rows } = await db.query<{ version_id: string | null }>(
        `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
         values ($1, $2, $3, $4, 'crave', 'button') returning version_id`,
        [A, b, pos, dishId],
      );
      return rows[0].version_id;
    }
    async function feedbackVersion(dishId: string): Promise<string | null> {
      const { rows: m } = await db.query<{ id: string }>(
        "insert into public.meal_logs (user_id, dish_id, source) values ($1, $2, 'today') returning id",
        [A, dishId],
      );
      const { rows } = await db.query<{ version_id: string | null }>(
        "insert into public.feedback (user_id, meal_log_id, answer) values ($1, $2, 'crave') returning version_id",
        [A, m[0].id],
      );
      return rows[0].version_id;
    }
    async function signalVersion(dishId: string): Promise<string | null> {
      const { rows } = await db.query<{ version_id: string | null }>(
        `insert into public.user_signals (user_id, kind, dish_id, source)
         values ($1, 'crave', $2, 'swipe') returning version_id`,
        [A, dishId],
      );
      return rows[0].version_id;
    }

    beforeEach(async () => {
      openBatch = null;
      position = 0;
      await db.query("begin");
      for (const t of ["swipe_batches", "meal_logs", "user_signals"]) {
        await db.query(`delete from public.${t} where user_id = $1`, [A]);
      }
      await db.query("delete from public.dishes where dish_id like $1", [
        `${PREFIX}%`,
      ]);
      await seedCatalog(db);
    });
    afterEach(async () => {
      await db.query("rollback");
    });

    it("the seed has a relabel_pending common row that sorts before the catalog common row", async () => {
      const { rows } = await db.query<{ dish_id: string; source: string }>(
        `select dish_id, source from public.dishes
          where concept_id = $1 and is_common_version order by dish_id limit 1`,
        [BOTH],
      );
      expect(rows[0]).toEqual({
        dish_id: BOTH_PENDING,
        source: "relabel_pending",
      });
    });

    it("swipe_actions: a row without version_id stores the catalog common row, not the pending one", async () => {
      expect(await swipeVersion(BOTH_COMMON)).toBe(BOTH_COMMON);
      expect(await swipeVersion(BOTH_SIBLING)).toBe(BOTH_COMMON);
    });

    it("feedback: a row without version_id stores the catalog common row of the meal log dish's concept", async () => {
      expect(await feedbackVersion(BOTH_COMMON)).toBe(BOTH_COMMON);
      expect(await feedbackVersion(BOTH_SIBLING)).toBe(BOTH_COMMON);
    });

    it("user_signals: a row without version_id stores the catalog common row, not the pending one", async () => {
      expect(await signalVersion(BOTH_COMMON)).toBe(BOTH_COMMON);
      expect(await signalVersion(BOTH_SIBLING)).toBe(BOTH_COMMON);
    });

    it("a concept whose only common row is pending falls back to the dish id itself, never the pending row", async () => {
      expect(await swipeVersion(ONLY_CATALOG)).toBe(ONLY_CATALOG);
      expect(await feedbackVersion(ONLY_CATALOG)).toBe(ONLY_CATALOG);
      expect(await signalVersion(ONLY_CATALOG)).toBe(ONLY_CATALOG);
    });
  });
});
