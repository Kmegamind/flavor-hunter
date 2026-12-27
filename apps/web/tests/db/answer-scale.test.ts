/**
 * Issue #247: the shared answer scale in the database (decisions.md 2026-12-23 and 2026-12-24; spec round 2).
 *
 *   - swipe_actions, feedback and user_signals take the new answers (`crave` / `would_order` / `wouldnt_order` /
 *     `no_impression`, AC-03-31, AC-03-32, AC-04-16), the shared reason chips (AC-03-34, AC-04-07) and a
 *     `version_id` (AC-12-02): every row written after the migration carries one; old rows keep null;
 *   - the three My dishes lists live in `user_dish_lists` (Liked with a crave flag, Want to eat, Not for me;
 *     AC-05-17, AC-05-30), hidden tags in `user_hidden_tags` (AC-12-20), saved recipe tweaks in `my_versions`
 *     (AC-08-26); their row level security is proven by isolation.test.ts through the fixtures in helpers.ts;
 *   - old rows are read at query time (AC-11-48, AC-03-36): the migration deletes nothing, rewrites no old value
 *     and writes no row for an old one. That is proven by replaying the migrations on a throwaway database
 *     (`fh_test_answer_scale_*` on the local stack): every migration before the #247 one, then old rows seeded as
 *     the old app wrote them, then the #247 migration, then a column-by-column comparison. The #247 migration is
 *     found as the first file in supabase/migrations/ that adds `version_id` to `public.swipe_actions`;
 *   - `home_countries` (AC-12-01) is built from `user_homes` in position order by the profile reader; there is no
 *     stored copy.
 *
 * The reading of old rows (the AC-11-48 table) is unit-tested in src/server/legacy/legacy-answers.test.ts.
 * Schema tests run as the `postgres` role inside a transaction that is rolled back.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { legacyRemovalUpdates, readLegacyAnswers } from "../../src/server/legacy/legacy-answers";
import { supabaseProfileStore } from "../../src/server/profile/profile-service";
import { saveHomes } from "../../src/server/repos/onboarding";
import { connectDb, dbUrl, ensureTestPlaces, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;

/** The new answer scale (03 data dependencies; `eat` is the detail sheet's "I'm eating this now", AC-03-16). */
const SWIPE_ANSWERS = ["crave", "would_order", "wouldnt_order", "no_impression", "eat"];
/** Feedback has no No impression: the user has eaten the dish (AC-04-01). */
const FEEDBACK_ANSWERS = ["crave", "would_order", "wouldnt_order"];
/** The shared reason chips (AC-03-34, AC-04-07; 03 analytics `swipe_reason_chip`). */
const REASON_CHIPS = ["too_spicy", "too_sweet", "has_avoided", "other_version", "dont_show"];
const LISTS = ["liked", "want_to_eat", "not_for_me"];

const d = (n: number) => `FHTEST-AS-${n}/ref`;

const MIGRATIONS_DIR = fileURLToPath(new URL("../../../../supabase/migrations/", import.meta.url));
/** The #247 migration: the first one that adds `version_id` to `public.swipe_actions`. */
const ADDS_SWIPE_VERSION_ID =
  /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?public\.swipe_actions\b[^;]*?\badd\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?version_id\b/i;

describe("shared answer scale (#247)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;

    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      await db?.end();
    });

    /** Runs `sql` in a savepoint and returns the Postgres error code, or null if it succeeded. */
    async function errorOf(sql: string, params: unknown[] = []): Promise<string | null> {
      await db.query("savepoint probe");
      try {
        await db.query(sql, params);
        await db.query("release savepoint probe");
        return null;
      } catch (e) {
        await db.query("rollback to savepoint probe");
        return (e as { code?: string }).code ?? "unknown";
      }
    }
    /** Refused by a constraint (class 23: check, not null, unique, foreign key). */
    async function expectRefused(sql: string, params: unknown[] = []) {
      expect(await errorOf(sql, params), sql).toMatch(/^23/);
    }
    async function expectAccepted(sql: string, params: unknown[] = []) {
      expect(await errorOf(sql, params), sql).toBeNull();
    }

    async function column(table: string, name: string) {
      const { rows } = await db.query<{ data_type: string; udt_name: string; is_nullable: string }>(
        `select data_type, udt_name, is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = $1 and column_name = $2`,
        [table, name],
      );
      return rows[0] ?? null;
    }

    async function batch(userId: string, dishIds: string[]): Promise<string> {
      const { rows } = await db.query<{ id: string }>(
        "insert into public.swipe_batches (user_id, dish_ids) values ($1, $2) returning id",
        [userId, dishIds],
      );
      return rows[0].id;
    }
    async function meal(userId: string, dishId: string): Promise<string> {
      const { rows } = await db.query<{ id: string }>(
        "insert into public.meal_logs (user_id, dish_id, source) values ($1, $2, 'today') returning id",
        [userId, dishId],
      );
      return rows[0].id;
    }

    // Every test runs in one transaction that is rolled back, so nothing it writes survives.
    beforeEach(async () => {
      await db.query("begin");
      for (const t of ["swipe_batches", "meal_logs", "user_signals"]) {
        await db.query(`delete from public.${t} where user_id = any ($1::uuid[])`, [[A, B]]);
      }
    });
    afterEach(async () => {
      await db.query("rollback");
    });

    describe("schema", () => {
      it("version_id is text on swipe_actions, feedback and user_signals (null allowed: old rows keep null, AC-11-48)", async () => {
        for (const t of ["swipe_actions", "feedback", "user_signals"]) {
          const c = await column(t, "version_id");
          expect(c, `${t}.version_id`).not.toBeNull();
          expect(c?.data_type, `${t}.version_id`).toBe("text");
          expect(c?.is_nullable, `${t}.version_id`).toBe("YES");
        }
      });

      it("user_dish_lists.version_id is text and never null (new table, AC-12-02)", async () => {
        const c = await column("user_dish_lists", "version_id");
        expect(c?.data_type).toBe("text");
        expect(c?.is_nullable).toBe("NO");
      });

      it("swipe_actions.reasons and feedback.answer exist; feedback.rating is kept for old rows (04 data)", async () => {
        expect((await column("swipe_actions", "reasons"))?.udt_name).toBe("_text");
        expect((await column("swipe_actions", "reasons"))?.is_nullable).toBe("NO");
        expect((await column("feedback", "answer"))?.data_type).toBe("text");
        // old rows keep rating and get no answer; new rows have an answer and no rating
        expect((await column("feedback", "answer"))?.is_nullable).toBe("YES");
        expect((await column("feedback", "rating"))?.is_nullable).toBe("YES");
        expect((await column("user_signals", "chip"))?.data_type).toBe("text");
      });

      it("the new tables exist: user_dish_lists, user_hidden_tags, my_versions", async () => {
        const { rows } = await db.query<{ t: string }>(
          `select table_name as t from information_schema.tables
            where table_schema = 'public' and table_name = any ($1::text[]) order by 1`,
          [["my_versions", "user_dish_lists", "user_hidden_tags"]],
        );
        expect(rows.map((r) => r.t)).toEqual(["my_versions", "user_dish_lists", "user_hidden_tags"]);
      });

      it("there is no stored copy of the homes: no profiles.home_countries column (AC-12-01)", async () => {
        expect(await column("profiles", "home_countries")).toBeNull();
      });

      it("the old values stay accepted by the table checks (AC-11-48)", async () => {
        const b = await batch(A, [d(1), d(2), d(3), d(4)]);
        for (const [i, action] of ["nope", "curious", "want", "eat"].entries()) {
          await expectAccepted(
            `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
             values ($1, $2, $3, $4, $5, 'button')`,
            [A, b, i + 1, d(i + 1), action],
          );
        }
        for (const [rating, reasons] of [
          ["loved", []],
          ["fine", []],
          ["not_for_me", ["too_spicy", "too_mild", "too_heavy", "too_sour", "not_my_thing"]],
        ] as const) {
          await expectAccepted("insert into public.feedback (user_id, meal_log_id, rating, reasons) values ($1, $2, $3, $4)", [
            A,
            await meal(A, d(5)),
            rating,
            reasons,
          ]);
        }
        for (const kind of ["positive", "neutral", "negative"]) {
          await expectAccepted(
            "insert into public.user_signals (user_id, kind, dish_id, source) values ($1, $2, $3, 'card')",
            [A, kind, d(6)],
          );
        }
        await expectAccepted(
          `insert into public.user_signals (user_id, kind, dish_id, dimension, source)
           values ($1, 'too_much', $2, 'chili_heat', 'card'), ($1, 'too_little', $2, 'chili_heat', 'card')`,
          [A, d(6)],
        );
      });
    });

    describe("swipe_actions on the new scale (AC-03-31 to AC-03-34)", () => {
      it("accepts every answer with a version_id, and the star input", async () => {
        const dishes = SWIPE_ANSWERS.map((_, i) => d(i + 1));
        const b = await batch(A, dishes);
        for (const [i, action] of SWIPE_ANSWERS.entries()) {
          await expectAccepted(
            `insert into public.swipe_actions (user_id, batch_id, position, dish_id, version_id, action, input)
             values ($1, $2, $3, $4, $4, $5, $6)`,
            [A, b, i + 1, dishes[i], action, i === 0 ? "star" : "button"],
          );
        }
        await expectRefused(
          `insert into public.swipe_actions (user_id, batch_id, position, dish_id, version_id, action, input)
           values ($1, $2, 6, $3, $3, 'meh', 'button')`,
          [A, b, d(9)],
        );
      });

      // Coordinator default, pending the owner (spec open question 3): old app writers keep working, so a row
      // written without a version_id is accepted and the database gives it the dish's version (an unsplit dish:
      // its own id). A new row is never left with a null version_id (AC-12-02).
      it("a row written without a version_id gets the dish's version, never null (AC-12-02)", async () => {
        const b = await batch(A, [d(1)]);
        const { rows } = await db.query<{ version_id: string }>(
          `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
           values ($1, $2, 1, $3, 'crave', 'button') returning version_id`,
          [A, b, d(1)],
        );
        expect(rows[0].version_id).toBe(d(1));
      });

      it("takes the shared reason chips only with Wouldn't order", async () => {
        const b = await batch(A, [d(1), d(2), d(3)]);
        const ins = `insert into public.swipe_actions (user_id, batch_id, position, dish_id, version_id, action, input, reasons)
                     values ($1, $2, $3, $4, $4, $5, 'button', $6)`;
        await expectAccepted(ins, [A, b, 1, d(1), "wouldnt_order", REASON_CHIPS]);
        await expectRefused(ins, [A, b, 2, d(2), "wouldnt_order", ["too_mild"]]);
        await expectRefused(ins, [A, b, 2, d(2), "crave", ["too_spicy"]]);
        await expectAccepted(ins, [A, b, 3, d(3), "no_impression", []]);
      });
    });

    describe("feedback on the new scale (AC-04-07, AC-04-16)", () => {
      it("accepts Crave, Would order and Wouldn't order with a version_id and no rating", async () => {
        for (const answer of FEEDBACK_ANSWERS) {
          const m = await meal(A, d(1));
          await expectAccepted(
            "insert into public.feedback (user_id, meal_log_id, version_id, answer) values ($1, $2, $3, $4)",
            [A, m, d(1), answer],
          );
        }
      });

      it("refuses No impression, old ratings as answers, and a row with neither rating nor answer", async () => {
        for (const answer of ["no_impression", "loved", "fine", "not_for_me"]) {
          const m = await meal(A, d(1));
          await expectRefused(
            "insert into public.feedback (user_id, meal_log_id, version_id, answer) values ($1, $2, $3, $4)",
            [A, m, d(1), answer],
          );
        }
        const m = await meal(A, d(1));
        await expectRefused("insert into public.feedback (user_id, meal_log_id, version_id) values ($1, $2, $3)", [
          A,
          m,
          d(1),
        ]);
      });

      it("a row written without a version_id gets the meal's dish version, never null (AC-12-02)", async () => {
        const m = await meal(A, d(4));
        const { rows } = await db.query<{ version_id: string }>(
          "insert into public.feedback (user_id, meal_log_id, answer) values ($1, $2, 'crave') returning version_id",
          [A, m],
        );
        expect(rows[0].version_id).toBe(d(4));
      });

      it("an old-style answer (rating only) written now also gets a version_id", async () => {
        const m = await meal(A, d(7));
        const { rows } = await db.query<{ version_id: string }>(
          "insert into public.feedback (user_id, meal_log_id, rating) values ($1, $2, 'loved') returning version_id",
          [A, m],
        );
        expect(rows[0].version_id).toBe(d(7));
      });

      it("takes the shared reason chips only with Wouldn't order", async () => {
        const ins = "insert into public.feedback (user_id, meal_log_id, version_id, answer, reasons) values ($1, $2, $3, $4, $5)";
        await expectAccepted(ins, [A, await meal(A, d(1)), d(1), "wouldnt_order", REASON_CHIPS]);
        await expectRefused(ins, [A, await meal(A, d(2)), d(2), "would_order", ["too_spicy"]]);
        await expectRefused(ins, [A, await meal(A, d(3)), d(3), "wouldnt_order", ["bogus"]]);
      });
    });

    describe("user_signals on the new scale (04 data, AC-12-02)", () => {
      it("accepts the answer kinds with a version_id and a chip; refuses an unknown chip", async () => {
        const ins = `insert into public.user_signals (user_id, kind, dish_id, version_id, source, chip)
                     values ($1, $2, $3, $3, 'swipe', $4)`;
        for (const kind of FEEDBACK_ANSWERS) await expectAccepted(ins, [A, kind, d(1), null]);
        for (const chip of REASON_CHIPS) await expectAccepted(ins, [A, "wouldnt_order", d(2), chip]);
        await expectRefused(ins, [A, "wouldnt_order", d(2), "bogus"]);
      });

      it("a row written without a version_id gets the dish's version, never null", async () => {
        const { rows } = await db.query<{ version_id: string }>(
          `insert into public.user_signals (user_id, kind, dish_id, source) values ($1, 'positive', $2, 'feedback')
           returning version_id`,
          [A, d(5)],
        );
        expect(rows[0].version_id).toBe(d(5));
      });
    });

    describe("user_dish_lists: Liked, Want to eat, Not for me (AC-05-17, AC-05-30, AC-12-08)", () => {
      const ins = `insert into public.user_dish_lists (user_id, list, dish_id, version_id, crave, source)
                   values ($1, $2, $3, $3, $4, $5)`;
      beforeEach(async () => {
        await db.query("delete from public.user_dish_lists where user_id = any ($1::uuid[])", [[A, B]]);
      });

      it("has exactly the three lists; there is no No impression list", async () => {
        for (const [i, list] of LISTS.entries()) await expectAccepted(ins, [A, list, d(i + 1), false, "swipe"]);
        for (const list of ["no_impression", "loved", "want_to_try"]) {
          await expectRefused(ins, [A, list, d(9), false, "swipe"]);
        }
      });

      it("the crave flag (★) is only on Liked", async () => {
        await expectAccepted(ins, [A, "liked", d(1), true, "feedback"]);
        await expectRefused(ins, [A, "want_to_eat", d(2), true, "swipe"]);
        await expectRefused(ins, [A, "not_for_me", d(3), true, "swipe"]);
      });

      it("a dish is on at most one live list; a removed row frees it", async () => {
        await expectAccepted(ins, [A, "want_to_eat", d(1), false, "swipe"]);
        await expectRefused(ins, [A, "liked", d(1), false, "feedback"]);
        // #311 (AC-11-58): a removed row carries its reason, set in the same update.
        await db.query("update public.user_dish_lists set removed_at = now(), removal_reason = 'move' where user_id = $1 and version_id = $2", [
          A,
          d(1),
        ]);
        await expectAccepted(ins, [A, "liked", d(1), false, "feedback"]);
        // another user's list is independent
        await expectAccepted(ins, [B, "want_to_eat", d(1), false, "swipe"]);
      });
    });

    describe("user_hidden_tags and my_versions (AC-12-20, AC-08-26)", () => {
      it("a tag is hidden at most once while live; Undo frees it", async () => {
        await db.query("delete from public.user_hidden_tags where user_id = $1", [A]);
        const ins = "insert into public.user_hidden_tags (user_id, tag_id) values ($1, 'slot:broth_noodle')";
        await expectAccepted(ins, [A]);
        await expectRefused(ins, [A]);
        await db.query("update public.user_hidden_tags set undone_at = now() where user_id = $1", [A]);
        await expectAccepted(ins, [A]);
      });

      it("one My version per user and version_id (AC-08-26)", async () => {
        await db.query("delete from public.my_versions where user_id = any ($1::uuid[])", [[A, B]]);
        const ins = "insert into public.my_versions (user_id, version_id, adjustments, recipe) values ($1, $2, $3, $4)";
        await expectAccepted(ins, [A, d(1), { less_chili: true }, { steps: ["Boil."] }]);
        await expectRefused(ins, [A, d(1), {}, { steps: [] }]);
        await expectAccepted(ins, [B, d(1), {}, { steps: [] }]);
        await expectAccepted(ins, [A, d(2), {}, { steps: [] }]);
      });
    });

    // Round 3, R7 (review finding 6): the new checks carry explicit names, so a later migration that drops one by name
    // cannot hit the undone_at check by accident.
    it("R7: the reasons and chip checks are named explicitly; user_signals_check is still the undone check", async () => {
      const { rows } = await db.query<{ conname: string; rel: string; def: string }>(
        // regclass::text drops the schema when it is on the search path, so build the qualified name from the catalog
        `select c.conname, n.nspname || '.' || t.relname as rel, pg_get_constraintdef(c.oid) as def
           from pg_constraint c
           join pg_class t on t.oid = c.conrelid
           join pg_namespace n on n.oid = t.relnamespace
          where c.conname = any ($1::text[]) and c.contype = 'c' order by c.conname`,
        [["swipe_actions_reasons_check", "user_signals_chip_check", "user_signals_check"]],
      );
      expect(rows.map((r) => [r.conname, r.rel])).toEqual([
        ["swipe_actions_reasons_check", "public.swipe_actions"],
        ["user_signals_check", "public.user_signals"],
        ["user_signals_chip_check", "public.user_signals"],
      ]);
      const undone = rows.find((r) => r.conname === "user_signals_check")!;
      expect(undone.def).toMatch(/undone_at\s*>=\s*created_at/);
      expect(undone.def).not.toMatch(/chip/);
      expect(rows.find((r) => r.conname === "swipe_actions_reasons_check")!.def).toMatch(/reasons/);
      expect(rows.find((r) => r.conname === "user_signals_chip_check")!.def).toMatch(/chip/);
    });

    // Round 3, R3 (review finding 2; AC-11-48 rule e, AC-03-14): removing an old Want to try read from an applied
    // batch must be writable on the real schema: it undoes the signal and never touches the swipe row, which the
    // swipe_actions_batch_open trigger would refuse (55000).
    it("R3: removing a Want to eat read from an applied-batch swipe undoes its signal only, without the batch error", async () => {
      const b = await batch(A, [d(1)]);
      await db.query(
        `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
         values ($1, $2, 1, $3, 'want', 'button')`,
        [A, b, d(1)],
      );
      await db.query("update public.swipe_batches set completed_at = now() where id = $1", [b]);
      await db.query("insert into public.user_signals (user_id, kind, dish_id, source) values ($1, 'positive', $2, 'swipe')", [
        A,
        d(1),
      ]);

      const load = async () => {
        const swipeActions = (
          await db.query(
            `select s.id::text, s.dish_id, s.version_id, s.action, s.undone_at::text, s.created_at::text,
                    b.completed_at::text as batch_completed_at
               from public.swipe_actions s join public.swipe_batches b on b.id = s.batch_id
              where s.user_id = $1`,
            [A],
          )
        ).rows;
        const signals = (
          await db.query(
            `select id::text, kind, dish_id, version_id, dimension, chip, source, undone_at::text, created_at::text
               from public.user_signals where user_id = $1`,
            [A],
          )
        ).rows;
        return readLegacyAnswers({ swipeActions, feedback: [], signals, current: [], catalog: [] });
      };

      const before = await load();
      expect(before.map((r) => ({ versionId: r.versionId, list: r.list }))).toEqual([{ versionId: d(1), list: "want_to_eat" }]);
      const updates = legacyRemovalUpdates(before[0]);
      expect(updates.map((u) => u.table)).toEqual(["user_signals"]);
      for (const u of updates) {
        expect(await errorOf(`update public.${u.table} set undone_at = now() where id = $1`, [u.id]), `${u.table} ${u.id}`).toBeNull();
      }
      expect(await load()).toEqual([]);
      const { rows } = await db.query<{ n: string }>(
        "select count(*) as n from public.swipe_actions where user_id = $1 and undone_at is null",
        [A],
      );
      expect(Number(rows[0].n)).toBe(1);
    });

    it("signals stay append-only: a signed-in user may update undone_at alone, not version_id or chip", async () => {
      const { rows } = await db.query<{ col: string; ok: boolean }>(
        `select c as col, has_column_privilege('authenticated', 'public.user_signals', c, 'update') as ok
           from unnest(array['undone_at', 'version_id', 'chip', 'kind']) as c order by c`,
      );
      expect(rows).toEqual([
        { col: "chip", ok: false },
        { col: "kind", ok: false },
        { col: "undone_at", ok: true },
        { col: "version_id", ok: false },
      ]);
    });
  });

  /**
   * AC-11-48, AC-03-36: the migration changes no old row. Old rows, seeded as the old app wrote them:
   *
   * user A, batch 1 (applied):  p1 nope d1 (undone) + nope d1 (live) · p2 nope d2 · p3 curious d3 (undone)
   *                             p4 want d4 · p5 want d5 (undone) + want d5 (live) · p6 eat d6
   * user A, batch 2 (open):     p1 want d4 · p2 nope d8
   * user A, feedback:           d9 loved · d10 fine · d11 not_for_me [too_spicy, too_heavy] · d5 loved
   *                             d12 loved (undone) · d1 not_for_me
   * user A, signals:            positive d9 (feedback) · negative d11 (feedback) · negative d1, d2 (swipe Nope) ·
   *                             positive d4, d5 (swipe want) · negative d13 (card Not for me) · positive d14 (card Save)
   * user B, batch (applied):    p1 nope d1 · p2 want d2 · signals negative d1, positive d2 (swipe)
   */
  describe.runIf(hasStack)("the #247 migration on a copy with old rows (AC-11-48, AC-03-36)", () => {
    let admin: pg.Client;
    let copy: pg.Client | undefined;
    const name = `fh_test_answer_scale_${process.pid}_${Date.now()}`;
    const TABLES = ["swipe_actions", "feedback", "user_signals", "meal_logs", "swipe_batches"] as const;
    let before: Record<string, Record<string, unknown>[]> = {};
    let after: Record<string, Record<string, unknown>[]> = {};

    async function snapshot(c: pg.Client) {
      const out: Record<string, Record<string, unknown>[]> = {};
      for (const t of TABLES) out[t] = (await c.query(`select * from public.${t} order by id`)).rows;
      return out;
    }
    const q = async (sql: string, params: unknown[] = []) => (await copy!.query(sql, params)).rows;
    const n = async (sql: string, params: unknown[] = [A]) => Number((await q(sql, params))[0].n);

    async function seed(c: pg.Client) {
      await c.query("insert into auth.users (id) values ($1), ($2) on conflict do nothing", [A, B]);
      const batchOf = async (u: string, dishes: string[]) =>
        (await c.query<{ id: string }>("insert into public.swipe_batches (user_id, dish_ids) values ($1, $2) returning id", [u, dishes]))
          .rows[0].id;
      const act = (u: string, b: string, pos: number, dish: string, action: string, undone = false) =>
        c.query(
          `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input, undone_at)
           values ($1, $2, $3, $4, $5, 'button', $6)`,
          [u, b, pos, dish, action, undone ? "2099-01-01T00:00:00Z" : null],
        );
      const b1 = await batchOf(A, [d(1), d(2), d(3), d(4), d(5), d(6)]);
      await act(A, b1, 1, d(1), "nope", true);
      await act(A, b1, 1, d(1), "nope");
      await act(A, b1, 2, d(2), "nope");
      await act(A, b1, 3, d(3), "curious", true);
      await act(A, b1, 4, d(4), "want");
      await act(A, b1, 5, d(5), "want", true);
      await act(A, b1, 5, d(5), "want");
      await act(A, b1, 6, d(6), "eat");
      await c.query("update public.swipe_batches set completed_at = now() where id = $1", [b1]);
      const b2 = await batchOf(A, [d(4), d(8)]);
      await act(A, b2, 1, d(4), "want");
      await act(A, b2, 2, d(8), "nope");
      const bB = await batchOf(B, [d(1), d(2)]);
      await act(B, bB, 1, d(1), "nope");
      await act(B, bB, 2, d(2), "want");
      await c.query("update public.swipe_batches set completed_at = now() where id = $1", [bB]);

      const fb = async (dish: string, rating: string, reasons: string[] = [], undone = false) => {
        const m = (
          await c.query<{ id: string }>(
            "insert into public.meal_logs (user_id, dish_id, source) values ($1, $2, 'today') returning id",
            [A, dish],
          )
        ).rows[0].id;
        await c.query(
          "insert into public.feedback (user_id, meal_log_id, rating, reasons, undone_at) values ($1, $2, $3, $4, $5)",
          [A, m, rating, reasons, undone ? "2099-01-01T00:00:00Z" : null],
        );
      };
      await fb(d(9), "loved");
      await fb(d(10), "fine");
      await fb(d(11), "not_for_me", ["too_spicy", "too_heavy"]);
      await fb(d(5), "loved");
      await fb(d(12), "loved", [], true);
      await fb(d(1), "not_for_me");

      await c.query(
        `insert into public.user_signals (user_id, kind, dish_id, source)
         values ($1, 'positive', $2, 'feedback'), ($1, 'negative', $3, 'feedback'),
                ($1, 'negative', $4, 'swipe'), ($1, 'negative', $5, 'swipe'),
                ($1, 'positive', $6, 'swipe'), ($1, 'positive', $7, 'swipe'),
                ($1, 'negative', $9, 'card'), ($1, 'positive', $10, 'card'),
                ($8, 'negative', $4, 'swipe'), ($8, 'positive', $5, 'swipe')`,
        [A, d(9), d(11), d(1), d(2), d(4), d(5), B, d(13), d(14)],
      );
    }

    beforeAll(async () => {
      const files = readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith(".sql"))
        .sort();
      const target = files.findIndex((f) => ADDS_SWIPE_VERSION_ID.test(readFileSync(join(MIGRATIONS_DIR, f), "utf8")));
      if (target < 0) throw new Error("no migration in supabase/migrations/ adds version_id to public.swipe_actions (#247)");

      admin = new pg.Client({ connectionString: dbUrl });
      await admin.connect();
      await admin.query(`create database ${name}`);
      const url = new URL(dbUrl);
      url.pathname = `/${name}`;
      copy = new pg.Client({ connectionString: url.toString() });
      await copy.connect();

      for (const f of files.slice(0, target)) await copy.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
      await seed(copy);
      before = await snapshot(copy);
      await copy.query(readFileSync(join(MIGRATIONS_DIR, files[target]), "utf8"));
      after = await snapshot(copy);
    }, 180_000);

    afterAll(async () => {
      await copy?.end();
      if (admin) {
        await admin.query(`drop database if exists ${name} with (force)`);
        await admin.end();
      }
    }, 60_000);

    it("deletes no row and adds none to the old tables", () => {
      for (const t of TABLES) expect(after[t], t).toHaveLength(before[t].length);
      expect(before.swipe_actions).toHaveLength(12); // A: 10, B: 2
      expect(before.feedback).toHaveLength(6);
      expect(before.user_signals).toHaveLength(10);
    });

    it("rewrites no old value: every old column of every row is identical", () => {
      for (const t of TABLES) {
        const cols = Object.keys(before[t][0] ?? {});
        const project = (rows: Record<string, unknown>[]) => rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
        expect(project(after[t]), t).toEqual(before[t]);
      }
    });

    it("nope stays nope (4 rows for A), Curious stays undone, 7 live rows for A (AC-03-36)", async () => {
      expect(await n("select count(*) as n from public.swipe_actions where user_id = $1 and action = 'nope'")).toBe(4);
      expect(await n("select count(*) as n from public.swipe_actions where user_id = $1 and action = 'wouldnt_order'")).toBe(0);
      expect(
        await n("select count(*) as n from public.swipe_actions where user_id = $1 and action = 'curious' and undone_at is not null"),
      ).toBe(1);
      expect(await n("select count(*) as n from public.swipe_actions where user_id = $1 and undone_at is null")).toBe(7);
    });

    it("version_id stays null on every old row (AC-11-48)", async () => {
      for (const t of ["swipe_actions", "feedback", "user_signals"]) {
        expect(await n(`select count(*) as n from public.${t} where version_id is not null`, []), t).toBe(0);
      }
    });

    it("feedback.answer stays null; rating and reasons are kept, retired reasons too (04 data)", async () => {
      expect(await n("select count(*) as n from public.feedback where answer is not null", [])).toBe(0);
      const rows = await q(
        `select m.dish_id, f.rating, f.reasons from public.feedback f join public.meal_logs m on m.id = f.meal_log_id
          where f.user_id = $1 order by m.dish_id`,
        [A],
      );
      expect(rows).toEqual(
        [
          { dish_id: d(1), rating: "not_for_me", reasons: [] },
          { dish_id: d(10), rating: "fine", reasons: [] },
          { dish_id: d(11), rating: "not_for_me", reasons: ["too_spicy", "too_heavy"] },
          { dish_id: d(12), rating: "loved", reasons: [] },
          { dish_id: d(5), rating: "loved", reasons: [] },
          { dish_id: d(9), rating: "loved", reasons: [] },
        ].sort((x, y) => (x.dish_id < y.dish_id ? -1 : 1)),
      );
    });

    it("writes no list row and no signal for an old row (AC-11-48, AC-05-30)", async () => {
      expect(await n("select count(*) as n from public.user_dish_lists", [])).toBe(0);
      expect(await n("select count(*) as n from public.user_signals", [])).toBe(10);
    });
  });

  describe.runIf(hasStack)("home_countries from user_homes (AC-12-01)", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    let removePlaces: (() => Promise<void>) | undefined;

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
      // save_homes refuses a code the places table lacks (AC-05-39, issue #320).
      removePlaces = await ensureTestPlaces(db, ["JP", "KR"]);
    });
    afterAll(async () => {
      await db?.query("delete from public.user_homes where user_id = $1", [A]);
      await removePlaces?.();
      await db?.end();
    });

    it("the profile reader returns the homes in position order, follows a reorder, and is empty with no homes", async () => {
      const store = supabaseProfileStore(asA, A);
      const homes = async () =>
        ((await store.loadUserData({ includeUndone: false })) as unknown as { homeCountries?: readonly string[] })
          .homeCountries;

      await saveHomes(asA, A, ["JP", "KR"]);
      expect(await homes()).toEqual(["JP", "KR"]);
      await saveHomes(asA, A, ["KR", "JP"]);
      expect(await homes()).toEqual(["KR", "JP"]);
      await saveHomes(asA, A, []);
      expect(await homes()).toEqual([]);
    });
  });
});
