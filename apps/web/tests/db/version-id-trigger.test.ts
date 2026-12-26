/**
 * Issue #265: the insert triggers on swipe_actions, feedback and user_signals fill a missing `version_id` with the
 * common version (`is_common_version`, AC-11-44) of the dish's concept, now that #258 publishes version rows
 * (AC-12-02: rows written from now on carry a version; AC-11-48: old rows are never changed).
 *
 *   - a row written without a version_id, for a dish whose concept has version rows, stores the concept's common
 *     version id, even when the dish itself is not the common version (feedback: the meal log's dish);
 *   - an unsplit dish is its own common version; a dish id that is not a catalog row falls back to itself
 *     (issue #265 scope: "fall back to the dish id when the concept has no version rows");
 *   - a version_id the writer sends is kept as sent;
 *   - the same holds for a signed-in user writing through the Data API (row level security on);
 *   - the migration is additive: replayed on a throwaway database (`fh_test_version_trigger_*` on the local stack)
 *     after old rows were written (version_id null, and #247-era rows holding the dish id), it changes no column of
 *     any existing row. The migration is found as the first file after the #247 one that redefines a
 *     `*fill_version_id*` trigger function, so the test does not depend on its file name.
 *
 * Synthetic catalog rows only (ids starting with FHTEST-VT-). Schema tests run as the `postgres` role inside a
 * transaction that is rolled back. Runs against the local Supabase stack; skipped without one unless
 * FH_REQUIRE_SUPABASE_TESTS=1.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { FLAVOUR_DIMENSIONS } from "../../src/engine/types";
import { connectDb, dbUrl, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;

const PREFIX = "FHTEST-VT-";
/** A split concept: the old `/ref` row is not the common version; `/home` is. */
const SPLIT = `${PREFIX}SPLIT`;
const SPLIT_REF = `${SPLIT}/ref`;
const SPLIT_COMMON = `${SPLIT}/home`;
const SPLIT_OTHER = `${SPLIT}/street`;
/** An unsplit dish: its own common version. */
const PLAIN = `${PREFIX}PLAIN/ref`;
/** Not a catalog row at all (e.g. a custom or removed dish id). */
const MISSING = `${PREFIX}MISSING/ref`;

const MIGRATIONS_DIR = fileURLToPath(new URL("../../../../supabase/migrations/", import.meta.url));
/** The #247 migration: the first one that adds `version_id` to `public.swipe_actions`. */
const ADDS_SWIPE_VERSION_ID =
  /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?public\.swipe_actions\b[^;]*?\badd\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?version_id\b/i;
/** A migration that (re)defines one of the version_id insert trigger functions. */
const DEFINES_FILL_FUNCTION = /create\s+(?:or\s+replace\s+)?function\s+public\.\w*fill_version_id\w*\s*\(/i;

/**
 * Inserts one synthetic catalog row with the given concept and common-version flag. Every row here is a catalog row,
 * so the shown common version (`shown_common_version`, AC-11-53, #284: the fill reads it) is the delivered common row.
 * The column only exists from the #284 migration on; the "additive" block seeds a copy migrated up to #265, so the
 * column is named only when it exists (there the #284 migration's backfill must derive it, AC-11-53).
 */
async function seedDish(db: pg.ClientBase, dishId: string, conceptId: string, isCommon: boolean): Promise<void> {
  const flavour = FLAVOUR_DIMENSIONS.map(() => 0.5);
  const hasShown =
    (
      await db.query(
        `select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'dishes' and column_name = 'shown_common_version'`,
      )
    ).rowCount === 1;
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, is_common_version, ${hasShown ? "shown_common_version, " : ""}source, catalog_source, batch, canonical_name, variant_label,
        name_norm, region, subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus,
        rating_source, label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar,
        numbing_level, numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version,
        make_time_min, make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us,
        eat_out_us_source, native_name_candidates)
     values ($1, $2, $3, ${hasShown ? "$3, " : ""}'catalog', 'flavor_hunter_catalog', 'test', $1, null, lower($1), 'Version trigger region',
             null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 5}`).join(", ")},
             null, $4::jsonb, 0, false, array[]::text[], 'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null,
             'unlabelled', '[]'::jsonb)`,
    [
      dishId,
      conceptId,
      isCommon,
      JSON.stringify({ base: [], body: [{ ingredient: "rice", prominence: 0.9, drives: [] }], accent: [] }),
      ...flavour,
    ],
  );
}

async function seedCatalog(db: pg.ClientBase): Promise<void> {
  await seedDish(db, SPLIT_REF, SPLIT, false);
  await seedDish(db, SPLIT_COMMON, SPLIT, true);
  await seedDish(db, SPLIT_OTHER, SPLIT, false);
  await seedDish(db, PLAIN, `${PREFIX}PLAIN`, true);
}

describe("version_id insert triggers fill the concept's common version (#265, AC-12-02, AC-11-44)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack, as the table owner", () => {
    let db: pg.Client;

    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      await db?.end();
    });

    // One open batch per user (swipe_batches_one_open_idx): each test writes its swipes into one batch.
    let openBatch: string | null = null;
    let position = 0;
    async function batch(): Promise<string> {
      if (openBatch === null) {
        const { rows } = await db.query<{ id: string }>(
          "insert into public.swipe_batches (user_id, dish_ids) values ($1, $2) returning id",
          [A, [SPLIT_REF, SPLIT_COMMON, SPLIT_OTHER, PLAIN, MISSING]],
        );
        openBatch = rows[0].id;
      }
      return openBatch;
    }
    async function meal(dishId: string): Promise<string> {
      const { rows } = await db.query<{ id: string }>(
        "insert into public.meal_logs (user_id, dish_id, source) values ($1, $2, 'today') returning id",
        [A, dishId],
      );
      return rows[0].id;
    }
    async function swipeVersion(dishId: string, versionId: string | null = null): Promise<string | null> {
      const b = await batch();
      const pos = ++position;
      const { rows } = await db.query<{ version_id: string | null }>(
        versionId === null
          ? `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
             values ($1, $2, $3, $4, 'crave', 'button') returning version_id`
          : `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input, version_id)
             values ($1, $2, $3, $4, 'crave', 'button', $5) returning version_id`,
        versionId === null ? [A, b, pos, dishId] : [A, b, pos, dishId, versionId],
      );
      return rows[0].version_id;
    }
    async function feedbackVersion(dishId: string, versionId: string | null = null): Promise<string | null> {
      const m = await meal(dishId);
      const { rows } = await db.query<{ version_id: string | null }>(
        versionId === null
          ? "insert into public.feedback (user_id, meal_log_id, answer) values ($1, $2, 'crave') returning version_id"
          : `insert into public.feedback (user_id, meal_log_id, answer, version_id)
             values ($1, $2, 'crave', $3) returning version_id`,
        versionId === null ? [A, m] : [A, m, versionId],
      );
      return rows[0].version_id;
    }
    async function signalVersion(dishId: string, versionId: string | null = null): Promise<string | null> {
      const { rows } = await db.query<{ version_id: string | null }>(
        versionId === null
          ? `insert into public.user_signals (user_id, kind, dish_id, source)
             values ($1, 'crave', $2, 'swipe') returning version_id`
          : `insert into public.user_signals (user_id, kind, dish_id, source, version_id)
             values ($1, 'crave', $2, 'swipe', $3) returning version_id`,
        versionId === null ? [A, dishId] : [A, dishId, versionId],
      );
      return rows[0].version_id;
    }

    // Every test runs in one transaction that is rolled back, so nothing it writes survives.
    beforeEach(async () => {
      openBatch = null;
      position = 0;
      await db.query("begin");
      for (const t of ["swipe_batches", "meal_logs", "user_signals"]) {
        await db.query(`delete from public.${t} where user_id = any ($1::uuid[])`, [[A, B]]);
      }
      await db.query("delete from public.dishes where dish_id like $1", [`${PREFIX}%`]);
      await seedCatalog(db);
    });
    afterEach(async () => {
      await db.query("rollback");
    });

    it("swipe_actions: a row without version_id on the /ref row of a split concept stores the common version", async () => {
      expect(await swipeVersion(SPLIT_REF)).toBe(SPLIT_COMMON);
      expect(await swipeVersion(SPLIT_OTHER)).toBe(SPLIT_COMMON);
    });

    it("feedback: a row without version_id stores the common version of the meal log dish's concept", async () => {
      expect(await feedbackVersion(SPLIT_REF)).toBe(SPLIT_COMMON);
    });

    it("feedback: an old-style answer (rating only) written now also gets the common version", async () => {
      const m = await meal(SPLIT_REF);
      const { rows } = await db.query<{ version_id: string | null }>(
        "insert into public.feedback (user_id, meal_log_id, rating) values ($1, $2, 'loved') returning version_id",
        [A, m],
      );
      expect(rows[0].version_id).toBe(SPLIT_COMMON);
    });

    it("user_signals: a row without version_id on the /ref row of a split concept stores the common version", async () => {
      expect(await signalVersion(SPLIT_REF)).toBe(SPLIT_COMMON);
    });

    it("the common version itself and an unsplit dish resolve to themselves", async () => {
      expect(await swipeVersion(SPLIT_COMMON)).toBe(SPLIT_COMMON);
      expect(await swipeVersion(PLAIN)).toBe(PLAIN);
      expect(await feedbackVersion(PLAIN)).toBe(PLAIN);
      expect(await signalVersion(PLAIN)).toBe(PLAIN);
    });

    it("a dish id that is not a catalog row falls back to the dish id, never null (AC-12-02)", async () => {
      expect(await swipeVersion(MISSING)).toBe(MISSING);
      expect(await feedbackVersion(MISSING)).toBe(MISSING);
      expect(await signalVersion(MISSING)).toBe(MISSING);
    });

    it("a version_id the writer sends is kept, also when it is not the common version", async () => {
      expect(await swipeVersion(SPLIT_REF, SPLIT_OTHER)).toBe(SPLIT_OTHER);
      expect(await feedbackVersion(SPLIT_REF, SPLIT_OTHER)).toBe(SPLIT_OTHER);
      expect(await signalVersion(SPLIT_REF, SPLIT_REF)).toBe(SPLIT_REF);
    });
  });

  describe.runIf(hasStack)("on the local stack, as a signed-in user (row level security on)", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    beforeAll(async () => {
      db = await connectDb();
      await db.query("delete from public.user_signals where user_id = $1", [A]);
      await db.query("delete from public.dishes where dish_id like $1", [`${PREFIX}%`]);
      await seedCatalog(db);
      asA = await signedInClient("A");
    });
    afterAll(async () => {
      await db?.query("delete from public.user_signals where user_id = $1", [A]);
      await db?.query("delete from public.dishes where dish_id like $1", [`${PREFIX}%`]);
      await db?.end();
    });

    it("a signal written through the Data API without version_id stores the concept's common version", async () => {
      const { data, error } = await asA
        .from("user_signals")
        .insert({ user_id: A, kind: "crave", dish_id: SPLIT_REF, source: "swipe" })
        .select("version_id")
        .single();
      expect(error).toBeNull();
      expect((data as { version_id: string | null } | null)?.version_id).toBe(SPLIT_COMMON);
    });
  });

  describe.runIf(hasStack)("the #265 migration on a copy with existing rows (additive, AC-11-48)", () => {
    let admin: pg.Client;
    let copy: pg.Client | undefined;
    const name = `fh_test_version_trigger_${process.pid}_${Date.now()}`;
    const TABLES = ["swipe_actions", "feedback", "user_signals", "meal_logs", "swipe_batches"] as const;
    let before: Record<string, Record<string, unknown>[]> = {};
    let after: Record<string, Record<string, unknown>[]> = {};

    async function snapshot(c: pg.Client) {
      const out: Record<string, Record<string, unknown>[]> = {};
      for (const t of TABLES) out[t] = (await c.query(`select * from public.${t} order by id`)).rows;
      return out;
    }

    /** Old rows: pre-#247 rows (version_id null) and #247-era rows (version_id = the dish id), on a split concept. */
    async function seed(c: pg.Client) {
      await c.query("insert into auth.users (id) values ($1) on conflict do nothing", [A]);
      await seedCatalog(c);
      const b = (
        await c.query<{ id: string }>(
          // left open: a swipe in an applied batch cannot be written or updated (AC-03-14)
          "insert into public.swipe_batches (user_id, dish_ids) values ($1, $2) returning id",
          [A, [SPLIT_REF, PLAIN]],
        )
      ).rows[0].id;
      await c.query(
        `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
         values ($1, $2, 1, $3, 'nope', 'button'), ($1, $2, 2, $4, 'want', 'button')`,
        [A, b, SPLIT_REF, PLAIN],
      );
      for (const [dish, rating] of [
        [SPLIT_REF, "loved"],
        [PLAIN, "not_for_me"],
      ]) {
        const m = (
          await c.query<{ id: string }>(
            "insert into public.meal_logs (user_id, dish_id, source) values ($1, $2, 'today') returning id",
            [A, dish],
          )
        ).rows[0].id;
        await c.query("insert into public.feedback (user_id, meal_log_id, rating) values ($1, $2, $3)", [A, m, rating]);
      }
      await c.query(
        `insert into public.user_signals (user_id, kind, dish_id, source)
         values ($1, 'negative', $2, 'swipe'), ($1, 'positive', $3, 'feedback')`,
        [A, SPLIT_REF, PLAIN],
      );
      // The #247 trigger filled the dish id; make the first row of each table a pre-#247 row (version_id null).
      for (const t of ["swipe_actions", "feedback", "user_signals"]) {
        await c.query(
          `update public.${t} set version_id = null
            where id = (select id from public.${t} order by id limit 1)`,
        );
      }
    }

    beforeAll(async () => {
      const files = readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith(".sql"))
        .sort();
      const read = (f: string) => readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      const of247 = files.findIndex((f) => ADDS_SWIPE_VERSION_ID.test(read(f)));
      if (of247 < 0) throw new Error("no migration in supabase/migrations/ adds version_id to public.swipe_actions (#247)");
      const target = files.findIndex((f, i) => i > of247 && DEFINES_FILL_FUNCTION.test(read(f)));
      if (target < 0) {
        throw new Error("no migration after the #247 one redefines the version_id insert trigger functions (#265)");
      }

      admin = new pg.Client({ connectionString: dbUrl });
      await admin.connect();
      await admin.query(`create database ${name}`);
      const url = new URL(dbUrl);
      url.pathname = `/${name}`;
      copy = new pg.Client({ connectionString: url.toString() });
      await copy.connect();

      for (const f of files.slice(0, target)) await copy.query(read(f));
      await seed(copy);
      before = await snapshot(copy);
      for (const f of files.slice(target)) await copy.query(read(f));
      after = await snapshot(copy);
    }, 180_000);

    afterAll(async () => {
      await copy?.end();
      if (admin) {
        await admin.query(`drop database if exists ${name} with (force)`);
        await admin.end();
      }
    }, 60_000);

    it("the seed has pre-#247 rows (null) and #247-era rows (the dish id) in each answer table", () => {
      for (const t of ["swipe_actions", "feedback", "user_signals"] as const) {
        const versions = before[t].map((r) => r.version_id);
        expect(versions, t).toContain(null);
        expect(versions.filter((v) => v !== null).length, t).toBeGreaterThan(0);
      }
    });

    it("deletes no row and adds none", () => {
      for (const t of TABLES) expect(after[t], t).toHaveLength(before[t].length);
    });

    it("rewrites no existing value: every column of every row is identical (null version_id stays null)", () => {
      for (const t of TABLES) {
        const cols = Object.keys(before[t][0] ?? {});
        const project = (rows: Record<string, unknown>[]) => rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
        expect(project(after[t]), t).toEqual(before[t]);
      }
    });

    it("after the migration, a new row on the split concept's /ref row gets the common version", async () => {
      const { rows } = await copy!.query<{ version_id: string }>(
        `insert into public.user_signals (user_id, kind, dish_id, source)
         values ($1, 'crave', $2, 'swipe') returning version_id`,
        [A, SPLIT_REF],
      );
      expect(rows[0].version_id).toBe(SPLIT_COMMON);
    });
  });
});
