/**
 * Issue #284: the version_id insert triggers (#265, `fill_version_id_from_dish` and `feedback_fill_version_id`) fill a
 * missing version_id from the concept's `shown_common_version` row only (AC-11-48 as rewritten 2026-12-25; AC-11-53),
 * never from the delivered `is_common_version`; a `relabel_pending` row is never chosen (AC-11-49 [safety]).
 *
 *   - PEND: the delivered common (`is_common_version`) is the relabel_pending row `/a` (it sorts first); the shown
 *     common version is the catalog `/ref` row (not delivered as common). A row written without a version_id, on
 *     `/ref` or on the catalog sibling `/street`, stores `/ref`, in swipe_actions, feedback (through the meal log dish)
 *     and user_signals. A row on the pending dish itself stores its own id (it is not a catalog row; AC-11-48).
 *   - The flip (#264): `/a` becomes a catalog row and the publish moves `shown_common_version` to it (as the pipeline
 *     derives it, AC-11-53): the same inserts now store `/a`. Rows written before the flip keep `/ref`.
 *   - NONE: the delivered common is pending and the concept has no shown row (no catalog `/ref`): the dish id itself
 *     (never the pending row, never null, AC-12-02).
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
/** Delivered common is the pending "/a" (sorts before "/ref"); shown is the catalog "/ref". */
const PEND = `${PREFIX}PEND`;
const PEND_PENDING = `${PEND}/a`;
const PEND_REF = `${PEND}/ref`;
const PEND_SIBLING = `${PEND}/street`;
/** Delivered common is pending and there is no catalog /ref row: no shown row. */
const NONE = `${PREFIX}NONE`;
const NONE_PENDING = `${NONE}/a`;
const NONE_CATALOG = `${NONE}/street`;

type Source = "catalog" | "relabel_pending";

/** Inserts one synthetic dish row with the given concept, delivered and shown common flags and source. */
async function seedDish(
  db: pg.ClientBase,
  dishId: string,
  conceptId: string,
  isCommon: boolean,
  shown: boolean,
  source: Source,
): Promise<void> {
  const flavour = FLAVOUR_DIMENSIONS.map(() => 0.5);
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, is_common_version, shown_common_version, source, catalog_source, batch, canonical_name,
        variant_label, name_norm, region, subregion, country_code, meal_role, course_group, is_gated,
        is_eligible_after_consensus, rating_source, label_version, ${FLAVOUR_DIMENSIONS.join(", ")},
        hidden_ingredient_risks, flavour_grammar, numbing_level, numbing_is_optional, numbing_ingredients,
        numbing_level_source, numbing_level_version, make_time_min, make_time_min_source, home_make_difficulty,
        home_make_difficulty_source, eat_out_us, eat_out_us_source, native_name_candidates)
     values ($1, $2, $3, $4, $5, 'flavor_hunter_catalog', 'test', $1, null, lower($1), 'Version trigger region',
             null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 7}`).join(", ")},
             null, $6::jsonb, 0, false, array[]::text[], 'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null,
             'unlabelled', '[]'::jsonb)`,
    [
      dishId,
      conceptId,
      isCommon,
      shown,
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

/** The flags as the pipeline derives them (AC-11-53) for the "pending" state. */
async function seedCatalog(db: pg.ClientBase): Promise<void> {
  await seedDish(db, PEND_PENDING, PEND, true, false, "relabel_pending");
  await seedDish(db, PEND_REF, PEND, false, true, "catalog");
  await seedDish(db, PEND_SIBLING, PEND, false, false, "catalog");
  await seedDish(db, NONE_PENDING, NONE, true, false, "relabel_pending");
  await seedDish(db, NONE_CATALOG, NONE, false, false, "catalog");
}

/** What the next publish writes after #264 makes PEND's delivered common a catalog row (AC-11-53). */
async function flip(db: pg.ClientBase): Promise<void> {
  await db.query(
    "update public.dishes set source = 'catalog', shown_common_version = true where dish_id = $1",
    [PEND_PENDING],
  );
  await db.query(
    "update public.dishes set shown_common_version = false where dish_id = $1",
    [PEND_REF],
  );
}

describe("version_id insert triggers fill from shown_common_version (#284, AC-11-48, AC-11-53, AC-12-24)", () => {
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
          [A, [PEND_REF, PEND_SIBLING, NONE_CATALOG]],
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
    const all = async (dishId: string): Promise<(string | null)[]> => [
      await swipeVersion(dishId),
      await feedbackVersion(dishId),
      await signalVersion(dishId),
    ];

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

    it("the seed: PEND's delivered common is the pending row and sorts first; its shown row is the catalog /ref", async () => {
      const { rows } = await db.query<{ dish_id: string; source: string; shown: boolean }>(
        `select dish_id, source, shown_common_version as shown from public.dishes
          where concept_id = $1 and is_common_version order by dish_id limit 1`,
        [PEND],
      );
      expect(rows[0]).toEqual({ dish_id: PEND_PENDING, source: "relabel_pending", shown: false });
    });

    it("a row without version_id on /ref or a catalog sibling stores the shown /ref row (swipe, feedback, signal)", async () => {
      expect(await all(PEND_REF)).toEqual([PEND_REF, PEND_REF, PEND_REF]);
      expect(await all(PEND_SIBLING)).toEqual([PEND_REF, PEND_REF, PEND_REF]);
    });

    it("never the pending delivered common: a row on the pending dish itself keeps its own id", async () => {
      expect(await signalVersion(PEND_PENDING)).toBe(PEND_PENDING);
      expect(await swipeVersion(PEND_SIBLING)).not.toBe(PEND_PENDING);
    });

    it("after the flip (#264), the same inserts store the formerly pending row; earlier rows keep /ref", async () => {
      const { rows: earlier } = await db.query<{ id: string; version_id: string }>(
        `insert into public.user_signals (user_id, kind, dish_id, source)
         values ($1, 'crave', $2, 'swipe') returning id, version_id`,
        [A, PEND_SIBLING],
      );
      expect(earlier[0].version_id).toBe(PEND_REF);
      await flip(db);
      expect(await all(PEND_SIBLING)).toEqual([PEND_PENDING, PEND_PENDING, PEND_PENDING]);
      expect(await all(PEND_REF)).toEqual([PEND_PENDING, PEND_PENDING, PEND_PENDING]);
      const { rows } = await db.query<{ version_id: string }>(
        "select version_id from public.user_signals where id = $1",
        [earlier[0].id],
      );
      expect(rows[0].version_id).toBe(PEND_REF);
    });

    it("a concept with no shown row falls back to the dish id itself, never the pending row", async () => {
      expect(await all(NONE_CATALOG)).toEqual([NONE_CATALOG, NONE_CATALOG, NONE_CATALOG]);
    });

    it("a version_id the writer sends is kept as sent", async () => {
      const { rows } = await db.query<{ version_id: string }>(
        `insert into public.user_signals (user_id, kind, dish_id, version_id, source)
         values ($1, 'crave', $2, $3, 'swipe') returning version_id`,
        [A, PEND_SIBLING, PEND_SIBLING],
      );
      expect(rows[0].version_id).toBe(PEND_SIBLING);
    });
  });
});
