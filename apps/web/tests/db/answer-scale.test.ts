/**
 * Issue #247: the shared answer scale in the database (decisions.md 2026-12-23, "shared answer scale").
 *
 *   - swipe_actions, feedback and user_signals take the new answers (`crave` / `would_order` / `wouldnt_order` /
 *     `no_impression`, AC-03-31, AC-03-32, AC-04-16), the shared reason chips (AC-03-34, AC-04-07) and a
 *     `version_id` on every row (AC-12-02);
 *   - the three My dishes lists live in `user_dish_lists` (Liked with a crave flag, Want to eat, Not for me;
 *     AC-05-17, AC-05-30), hidden tags in `user_hidden_tags` (AC-12-20), saved recipe tweaks in `my_versions`
 *     (AC-08-26, 08 data dependencies), the home list in `profiles.home_countries` (AC-12-01);
 *   - `public.map_legacy_answers()` maps the rows written before this change and deletes nothing (AC-03-36,
 *     04 data dependencies): Curious stays undone, Want to try becomes Want to eat, Nope becomes Wouldn't order and
 *     is not on Not for me; feedback loved becomes Crave, not_for_me becomes Wouldn't order, fine stays a
 *     no-taste-change answer. The migration calls it once; it is re-runnable, so it is tested here on a seeded set.
 *
 * Row level security of the new tables and columns is proven by isolation.test.ts through their fixtures in
 * helpers.ts (USER_TABLE_FIXTURES); this file adds the profile column and the mapping function's grants.
 * Schema and mapping tests run as the `postgres` role inside a transaction that is rolled back.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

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
      const { rows } = await db.query<{ data_type: string; udt_name: string; is_nullable: string; column_default: string | null }>(
        `select data_type, udt_name, is_nullable, column_default from information_schema.columns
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
      it("swipe_actions, feedback, user_signals and user_dish_lists carry a non-null version_id (AC-12-02)", async () => {
        for (const t of ["swipe_actions", "feedback", "user_signals", "user_dish_lists"]) {
          const c = await column(t, "version_id");
          expect(c, `${t}.version_id`).not.toBeNull();
          expect(c?.data_type, `${t}.version_id`).toBe("text");
          expect(c?.is_nullable, `${t}.version_id`).toBe("NO");
        }
      });

      it("swipe_actions.reasons and feedback.answer exist; feedback.rating is kept for old rows (04 data)", async () => {
        expect((await column("swipe_actions", "reasons"))?.udt_name).toBe("_text");
        expect((await column("swipe_actions", "reasons"))?.is_nullable).toBe("NO");
        expect((await column("feedback", "answer"))?.data_type).toBe("text");
        // fine rows keep rating and get no answer; new rows have an answer and no rating
        expect((await column("feedback", "answer"))?.is_nullable).toBe("YES");
        expect((await column("feedback", "rating"))?.is_nullable).toBe("YES");
        expect((await column("user_signals", "chip"))?.data_type).toBe("text");
      });

      it("profiles.home_countries is a non-null text array, empty by default (AC-12-01)", async () => {
        const c = await column("profiles", "home_countries");
        expect(c?.udt_name).toBe("_text");
        expect(c?.is_nullable).toBe("NO");
        expect(c?.column_default ?? "").toMatch(/'\{\}'/);
      });

      it("the new tables exist: user_dish_lists, user_hidden_tags, my_versions", async () => {
        const { rows } = await db.query<{ t: string }>(
          `select table_name as t from information_schema.tables
            where table_schema = 'public' and table_name = any ($1::text[]) order by 1`,
          [["my_versions", "user_dish_lists", "user_hidden_tags"]],
        );
        expect(rows.map((r) => r.t)).toEqual(["my_versions", "user_dish_lists", "user_hidden_tags"]);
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

      it("version_id defaults to the dish id when a writer leaves it out", async () => {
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

      it("version_id defaults to the meal's dish id", async () => {
        const m = await meal(A, d(4));
        const { rows } = await db.query<{ version_id: string }>(
          "insert into public.feedback (user_id, meal_log_id, answer) values ($1, $2, 'crave') returning version_id",
          [A, m],
        );
        expect(rows[0].version_id).toBe(d(4));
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

      it("version_id defaults to the dish id", async () => {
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
        await db.query("update public.user_dish_lists set removed_at = now() where user_id = $1 and version_id = $2", [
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

    describe("old-row mapping: public.map_legacy_answers() (AC-03-36, 04 data, AC-05-30)", () => {
      /**
       * The seeded set, written as the legacy app wrote it (no version_id, old action and rating values):
       *
       * user A, batch 1 (applied):  p1 nope d1 (undone) + nope d1 (live) · p2 nope d2 · p3 curious d3 (undone)
       *                             p4 want d4 · p5 want d5 (undone) + want d5 (live) · p6 eat d6
       * user A, batch 2 (open):     p1 want d4 · p2 nope d8
       * user A, feedback:           d9 loved · d10 fine · d11 not_for_me [too_spicy, too_heavy] · d5 loved
       *                             d12 loved (undone) · d1 not_for_me
       * user A, signals:            as the old app wrote them (ledger.ts: positive from feedback = Loved, positive
       *                             elsewhere = Want to try, negative = Not for me): positive d9 (feedback) ·
       *                             negative d11 (feedback) · negative d1, d2 (swipe Nope) · positive d4, d5 (swipe want)
       * user A, homes:              JP (1), KR (2)
       * user B, batch (applied):    p1 nope d1 · p2 want d2 · signals negative d1, positive d2 (swipe)
       *
       * Old feedback reasons (too_heavy and the other retired chips) must survive the change (nothing deleted).
       */
      async function seed() {
        await db.query("delete from public.user_dish_lists where user_id = any ($1::uuid[])", [[A, B]]);
        await db.query("delete from public.user_homes where user_id = any ($1::uuid[])", [[A, B]]);
        await db.query("update public.profiles set home_countries = '{}' where user_id = any ($1::uuid[])", [[A, B]]);

        const act = async (u: string, b: string, pos: number, dish: string, action: string, undone = false) =>
          db.query(
            `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input, undone_at)
             values ($1, $2, $3, $4, $5, 'button', $6)`,
            [u, b, pos, dish, action, undone ? "2026-12-20T10:00:00Z" : null],
          );
        const b1 = await batch(A, [d(1), d(2), d(3), d(4), d(5), d(6)]);
        await act(A, b1, 1, d(1), "nope", true);
        await act(A, b1, 1, d(1), "nope");
        await act(A, b1, 2, d(2), "nope");
        await act(A, b1, 3, d(3), "curious", true);
        await act(A, b1, 4, d(4), "want");
        await act(A, b1, 5, d(5), "want", true);
        await act(A, b1, 5, d(5), "want");
        await act(A, b1, 6, d(6), "eat");
        await db.query("update public.swipe_batches set completed_at = now() where id = $1", [b1]);
        const b2 = await batch(A, [d(4), d(8)]);
        await act(A, b2, 1, d(4), "want");
        await act(A, b2, 2, d(8), "nope");
        const bB = await batch(B, [d(1), d(2)]);
        await act(B, bB, 1, d(1), "nope");
        await act(B, bB, 2, d(2), "want");
        await db.query("update public.swipe_batches set completed_at = now() where id = $1", [bB]);

        const fb = async (dish: string, rating: string, reasons: string[] = [], undone = false) =>
          db.query(
            `insert into public.feedback (user_id, meal_log_id, rating, reasons, undone_at)
             values ($1, $2, $3, $4, $5)`,
            [A, await meal(A, dish), rating, reasons, undone ? "2026-12-20T10:00:00Z" : null],
          );
        await fb(d(9), "loved");
        await fb(d(10), "fine");
        await fb(d(11), "not_for_me", ["too_spicy", "too_heavy"]);
        await fb(d(5), "loved");
        await fb(d(12), "loved", [], true);
        await fb(d(1), "not_for_me");

        await db.query(
          `insert into public.user_signals (user_id, kind, dish_id, source)
           values ($1, 'positive', $2, 'feedback'), ($1, 'negative', $3, 'feedback'),
                  ($1, 'negative', $4, 'swipe'), ($1, 'negative', $5, 'swipe'),
                  ($1, 'positive', $6, 'swipe'), ($1, 'positive', $7, 'swipe'),
                  ($8, 'negative', $4, 'swipe'), ($8, 'positive', $5, 'swipe')`,
          [A, d(9), d(11), d(1), d(2), d(4), d(5), B],
        );
        await db.query("insert into public.user_homes (user_id, place_code, position) values ($1, 'JP', 1), ($1, 'KR', 2)", [A]);
      }

      /** Every row of the mapped tables for A and B, keyed by table, in a stable order. */
      async function snapshot() {
        const q = async (sql: string) => (await db.query(sql, [[A, B]])).rows;
        return {
          swipe_actions: await q(
            `select user_id, batch_id, position, dish_id, action, undone_at, created_at from public.swipe_actions
              where user_id = any ($1::uuid[]) order by user_id, batch_id, position, created_at, action`,
          ),
          feedback: await q(
            `select user_id, meal_log_id, rating, reasons, undone_at from public.feedback
              where user_id = any ($1::uuid[]) order by meal_log_id`,
          ),
          user_signals: await q(
            `select user_id, kind, dish_id, source, dimension, undone_at, created_at from public.user_signals
              where user_id = any ($1::uuid[]) order by user_id, dish_id, kind, source`,
          ),
        };
      }

      const count = async (sql: string, params: unknown[] = [A]) =>
        Number((await db.query<{ n: string }>(sql, params)).rows[0].n);
      const listOf = async (userId: string) =>
        (
          await db.query<{ list: string; version_id: string; crave: boolean; source: string }>(
            `select list, version_id, crave, source from public.user_dish_lists
              where user_id = $1 and removed_at is null order by list, version_id`,
            [userId],
          )
        ).rows;

      it("deletes nothing and keeps every old value it does not map", async () => {
        await seed();
        const before = await snapshot();
        await db.query("select public.map_legacy_answers()");
        const after = await snapshot();

        expect(after.swipe_actions).toHaveLength(12); // A: 10, B: 2
        expect(after.feedback).toHaveLength(6);
        expect(after.user_signals).toHaveLength(8);
        // feedback ratings, reasons and undo stay as they were; signals are untouched
        expect(after.feedback).toEqual(before.feedback);
        expect(after.user_signals).toEqual(before.user_signals);
        // only the action of Nope rows changes; undo times and every other swipe row stay
        const strip = (rows: Record<string, unknown>[]) =>
          rows.map((r) => ({ ...r, action: r.action === "nope" ? "wouldnt_order" : r.action }));
        expect(after.swipe_actions).toEqual(strip(before.swipe_actions));
      });

      it("Nope becomes Wouldn't order and is not on Not for me; Curious stays undone (AC-03-36)", async () => {
        await seed();
        await db.query("select public.map_legacy_answers()");

        expect(await count("select count(*) as n from public.swipe_actions where user_id = $1 and action = 'nope'")).toBe(0);
        expect(
          await count("select count(*) as n from public.swipe_actions where user_id = $1 and action = 'wouldnt_order'"),
        ).toBe(4);
        expect(
          await count(
            "select count(*) as n from public.swipe_actions where user_id = $1 and action = 'curious' and undone_at is not null",
          ),
        ).toBe(1);
        expect(
          await count("select count(*) as n from public.swipe_actions where user_id = $1 and undone_at is null"),
        ).toBe(7);
        // a plain Wouldn't order (old Nope, with its old negative swipe signal, or old feedback not_for_me) never
        // lands on Not for me (AC-05-30)
        expect(
          await count(
            "select count(*) as n from public.user_dish_lists where user_id = any ($1::uuid[]) and list = 'not_for_me'",
            [[A, B]],
          ),
        ).toBe(0);
      });

      it("feedback loved becomes Crave, not_for_me Wouldn't order, fine no taste change (04 data)", async () => {
        await seed();
        await db.query("select public.map_legacy_answers()");
        const { rows } = await db.query<{ dish_id: string; rating: string; answer: string | null; version_id: string }>(
          `select m.dish_id, f.rating, f.answer, f.version_id
             from public.feedback f join public.meal_logs m on m.id = f.meal_log_id
            where f.user_id = $1 order by m.dish_id`,
          [A],
        );
        const byDish = (x: { dish_id: string }, y: { dish_id: string }) => (x.dish_id < y.dish_id ? -1 : 1);
        expect([...rows].sort(byDish)).toEqual(
          [
            { dish_id: d(1), rating: "not_for_me", answer: "wouldnt_order", version_id: d(1) },
            { dish_id: d(10), rating: "fine", answer: null, version_id: d(10) },
            { dish_id: d(11), rating: "not_for_me", answer: "wouldnt_order", version_id: d(11) },
            { dish_id: d(12), rating: "loved", answer: "crave", version_id: d(12) },
            { dish_id: d(5), rating: "loved", answer: "crave", version_id: d(5) },
            { dish_id: d(9), rating: "loved", answer: "crave", version_id: d(9) },
          ].sort(byDish),
        );
      });

      it("live Want to try becomes Want to eat; a live Crave from feedback goes to Liked with ★ and wins (AC-04-16)", async () => {
        await seed();
        await db.query("select public.map_legacy_answers()");
        expect(await listOf(A)).toEqual([
          // d5: Want to try and loved -> Liked only; d9: loved; d12 was undone -> nothing
          { list: "liked", version_id: d(5), crave: true, source: "feedback" },
          { list: "liked", version_id: d(9), crave: true, source: "feedback" },
          // d4: two live Want to try rows -> one entry
          { list: "want_to_eat", version_id: d(4), crave: false, source: "swipe" },
        ]);
        expect(await listOf(B)).toEqual([{ list: "want_to_eat", version_id: d(2), crave: false, source: "swipe" }]);
      });

      it("Want to eat entries carry no taste weight: no signal is added", async () => {
        await seed();
        await db.query("select public.map_legacy_answers()");
        expect(await count("select count(*) as n from public.user_signals where user_id = any ($1::uuid[])", [[A, B]])).toBe(8);
      });

      it("keeps the retired feedback reasons on old rows (nothing deleted)", async () => {
        await seed();
        await db.query("select public.map_legacy_answers()");
        const { rows } = await db.query<{ reasons: string[] }>(
          `select f.reasons from public.feedback f join public.meal_logs m on m.id = f.meal_log_id
            where f.user_id = $1 and m.dish_id = $2`,
          [A, d(11)],
        );
        expect(rows).toEqual([{ reasons: ["too_spicy", "too_heavy"] }]);
      });

      it("backfills version_id from the dish id on every old row (AC-12-02)", async () => {
        await seed();
        await db.query("select public.map_legacy_answers()");
        expect(
          await count(
            "select count(*) as n from public.swipe_actions where user_id = any ($1::uuid[]) and version_id is distinct from dish_id",
            [[A, B]],
          ),
        ).toBe(0);
        expect(
          await count(
            "select count(*) as n from public.user_signals where user_id = any ($1::uuid[]) and version_id is distinct from dish_id",
            [[A, B]],
          ),
        ).toBe(0);
        expect(
          await count(
            `select count(*) as n from public.feedback f join public.meal_logs m on m.id = f.meal_log_id
              where f.user_id = $1 and f.version_id is distinct from m.dish_id`,
          ),
        ).toBe(0);
      });

      it("fills profiles.home_countries from user_homes in the user's order (AC-12-01)", async () => {
        await seed();
        await db.query("select public.map_legacy_answers()");
        const { rows } = await db.query<{ home_countries: string[] }>(
          "select home_countries from public.profiles where user_id = $1",
          [A],
        );
        expect(rows[0].home_countries).toEqual(["JP", "KR"]);
      });

      it("is re-runnable: a second run changes nothing", async () => {
        await seed();
        await db.query("select public.map_legacy_answers()");
        const first = { ...(await snapshot()), listsA: await listOf(A), listsB: await listOf(B) };
        await db.query("select public.map_legacy_answers()");
        const second = { ...(await snapshot()), listsA: await listOf(A), listsB: await listOf(B) };
        expect(second).toEqual(first);
      });

      it("a rolled-back mapping leaves the old rows intact", async () => {
        await seed();
        const before = await snapshot();
        await db.query("savepoint mapping");
        await db.query("select public.map_legacy_answers()");
        await db.query("rollback to savepoint mapping");
        expect(await snapshot()).toEqual(before);
        expect(await count("select count(*) as n from public.swipe_actions where user_id = $1 and action = 'nope'")).toBe(4);
      });
    });
  });

  describe.runIf(hasStack)("through the Data API (row level security)", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    beforeAll(async () => {
      db = await connectDb();
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
    });
    afterAll(async () => {
      await db?.query("update public.profiles set home_countries = '{}' where user_id = any ($1::uuid[])", [[A, B]]);
      await db?.end();
    });

    it("a user reads and writes only their own home_countries", async () => {
      await db.query("update public.profiles set home_countries = '{TH}' where user_id = $1", [B]);

      const own = await asA.from("profiles").update({ home_countries: ["JP", "KR"] }).eq("user_id", A).select("home_countries");
      expect(own.error).toBeNull();
      expect(own.data).toEqual([{ home_countries: ["JP", "KR"] }]);

      const other = await asA.from("profiles").update({ home_countries: ["FR"] }).eq("user_id", B).select("home_countries");
      expect(other.error).toBeNull();
      expect(other.data).toEqual([]);
      const read = await asA.from("profiles").select("home_countries").eq("user_id", B);
      expect(read.data).toEqual([]);

      const { rows } = await db.query<{ home_countries: string[] }>(
        "select home_countries from public.profiles where user_id = $1",
        [B],
      );
      expect(rows[0].home_countries).toEqual(["TH"]);
      expect((await asB.from("profiles").select("home_countries").eq("user_id", B)).data).toEqual([
        { home_countries: ["TH"] },
      ]);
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

    it("signed-in users cannot run the mapping (server-only, migration use)", async () => {
      const { rows } = await db.query<{ ok: boolean }>(
        "select has_function_privilege('authenticated', 'public.map_legacy_answers()', 'execute') as ok",
      );
      expect(rows[0].ok).toBe(false);
      const anon = await db.query<{ ok: boolean }>(
        "select has_function_privilege('anon', 'public.map_legacy_answers()', 'execute') as ok",
      );
      expect(anon.rows[0].ok).toBe(false);
    });
  });
});
