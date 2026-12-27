/**
 * Activity tables (issue #33): Today sessions, swaps, Swipe batches and actions, meal logs, the stamps view and
 * feedback. RLS itself is covered for every user table by rls-coverage.test.ts and isolation.test.ts; this file
 * checks what those generic tests cannot see:
 * - the stamps view counts only meals that were not undone (AC-06-02, AC-06-03) and shows a user only their own
 *   stamps (it runs with the caller's rights, so meal_logs' RLS applies);
 * - a child row (swap, swipe action, feedback) can only point at a parent row of the same user;
 * - the value rules the features rely on (one open Swipe batch, one live action per position, one live answer per
 *   meal log, reasons only with Not for me, at most 6 picks per Today session);
 * - deleting a parent deletes its children, so Start over can delete in any order.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { apiClient, connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const DISH = "EA-JP-044/ref";
const OTHER_DISH = "EA-CN-001/ref";

describe("activity tables", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;

    async function cleanup() {
      // Parents first: the children go with them (on delete cascade), which is also what Start over relies on.
      for (const t of ["meal_logs", "today_sessions", "swipe_batches"]) {
        await db.query(`delete from public.${t} where user_id = any ($1::uuid[])`, [[A, B]]);
      }
    }

    /** Runs `sql` inside a savepoint and returns the Postgres error code, or null when it succeeded. */
    async function errorCode(sql: string, params: unknown[] = []): Promise<string | null> {
      await db.query("begin");
      try {
        await db.query(sql, params);
        return null;
      } catch (e) {
        return (e as { code?: string }).code ?? "unknown";
      } finally {
        await db.query("rollback");
      }
    }

    async function mealLog(user: string, dish: string, undone = false): Promise<string> {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.meal_logs (user_id, dish_id, source, undone_at)
         values ($1, $2, 'today', case when $3 then now() end) returning id`,
        [user, dish, undone],
      );
      return rows[0].id;
    }

    async function todaySession(user: string): Promise<string> {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.today_sessions (user_id, hunger, mode, picks)
         values ($1, 'hungry', 'cook', $2) returning id`,
        [user, JSON.stringify([{ slot: 1, segment: "cook", dish_id: DISH, tag: "taste_of_home" }])],
      );
      return rows[0].id;
    }

    async function swipeBatch(user: string): Promise<string> {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.swipe_batches (user_id, dish_ids) values ($1, $2) returning id`,
        [user, [DISH, OTHER_DISH]],
      );
      return rows[0].id;
    }

    beforeAll(async () => {
      db = await connectDb();
    });
    beforeEach(cleanup);
    afterEach(cleanup);
    afterAll(async () => {
      await db?.end();
    });

    describe("stamps view", () => {
      it("counts a user's meals per dish, leaving out undone meals (AC-06-02, AC-06-03)", async () => {
        await mealLog(A, DISH);
        await mealLog(A, DISH);
        await mealLog(A, DISH, true);
        await mealLog(A, OTHER_DISH, true);
        const { rows } = await db.query(
          `select dish_id, eat_count from public.stamps where user_id = $1 order by dish_id`,
          [A],
        );
        expect(rows).toEqual([{ dish_id: DISH, eat_count: 2 }]);
      });

      it("shows a signed-in user only their own stamps, and a signed-out visitor none", async () => {
        await mealLog(A, DISH);
        await mealLog(B, OTHER_DISH);
        const asA = await signedInClient("A");
        const mine = await asA.from("stamps").select("user_id, dish_id, eat_count");
        expect(mine.error).toBeNull();
        expect(mine.data).toEqual([{ user_id: A, dish_id: DISH, eat_count: 1 }]);

        const anon = await apiClient().from("stamps").select("*");
        expect(anon.error !== null || anon.data!.length === 0).toBe(true);
      });
    });

    describe("child rows belong to the same user as their parent", () => {
      it("a swap cannot point at another user's Today session", async () => {
        const bSession = await todaySession(B);
        expect(
          await errorCode(
            `insert into public.swaps (user_id, session_id, slot, from_dish_id, kind, to_dish_id)
             values ($1, $2, 1, $3, 'milder', $4)`,
            [A, bSession, DISH, OTHER_DISH],
          ),
        ).toBe("23503");
      });

      it("a swipe action cannot point at another user's batch", async () => {
        const bBatch = await swipeBatch(B);
        expect(
          await errorCode(
            `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
             values ($1, $2, 1, $3, 'want', 'button')`,
            [A, bBatch, DISH],
          ),
        ).toBe("23503");
      });

      it("feedback cannot point at another user's meal log", async () => {
        const bMeal = await mealLog(B, DISH);
        expect(
          await errorCode(
            `insert into public.feedback (user_id, meal_log_id, rating) values ($1, $2, 'loved')`,
            [A, bMeal],
          ),
        ).toBe("23503");
      });

      it("deleting a parent deletes its children (Start over can delete in any order)", async () => {
        const meal = await mealLog(A, DISH);
        await db.query(`insert into public.feedback (user_id, meal_log_id, rating) values ($1, $2, 'fine')`, [
          A,
          meal,
        ]);
        const session = await todaySession(A);
        await db.query(
          `insert into public.swaps (user_id, session_id, slot, from_dish_id, kind, to_dish_id)
           values ($1, $2, 1, $3, 'veggie', $4)`,
          [A, session, DISH, OTHER_DISH],
        );
        const batch = await swipeBatch(A);
        await db.query(
          `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
           values ($1, $2, 1, $3, 'nope', 'gesture')`,
          [A, batch, DISH],
        );
        await cleanup();
        for (const t of ["feedback", "swaps", "swipe_actions"]) {
          const { rows } = await db.query(`select 1 from public.${t} where user_id = $1`, [A]);
          expect(rows, t).toEqual([]);
        }
      });
    });

    describe("value rules", () => {
      it("Today sessions hold at most 6 picks, as a JSON array", async () => {
        const seven = JSON.stringify(Array.from({ length: 7 }, (_, i) => ({ slot: i + 1, dish_id: DISH })));
        const sql = `insert into public.today_sessions (user_id, hunger, mode, picks) values ($1, 'hungry', 'cook', $2)`;
        expect(await errorCode(sql, [A, seven])).toBe("23514");
        expect(await errorCode(sql, [A, JSON.stringify({ slot: 1 })])).toBe("23514");
        expect(await errorCode(sql.replace("'hungry'", "'ravenous'"), [A, "[]"])).toBe("23514");
      });

      it("a user has at most one Swipe batch in progress (AC-03-05)", async () => {
        const first = await swipeBatch(A);
        expect(
          await errorCode(`insert into public.swipe_batches (user_id, dish_ids) values ($1, $2)`, [A, [DISH]]),
        ).toBe("23505");
        await db.query(`update public.swipe_batches set completed_at = now() where id = $1`, [first]);
        expect(
          await errorCode(`insert into public.swipe_batches (user_id, dish_ids) values ($1, $2)`, [A, [DISH]]),
        ).toBeNull();
      });

      it("a batch has 1 to 13 dishes (10 onboarding cards plus up to 3 replacements, AC-01-24), and a position has one live action (AC-03-13)", async () => {
        const tooMany = Array.from({ length: 14 }, () => DISH);
        expect(
          await errorCode(`insert into public.swipe_batches (user_id, dish_ids) values ($1, $2)`, [A, tooMany]),
        ).toBe("23514");
        expect(
          await errorCode(`insert into public.swipe_batches (user_id, dish_ids) values ($1, $2)`, [A, []]),
        ).toBe("23514");

        const batch = await swipeBatch(A);
        const act = `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input)
                     values ($1, $2, $3, $4, 'curious', 'keyboard')`;
        await db.query(act, [A, batch, 1, DISH]);
        expect(await errorCode(act, [A, batch, 1, DISH])).toBe("23505");
        // Positions run 1 to 13 (migration 20261227440000, AC-01-24): 13 is the last replacement card, 14 is refused.
        expect(await errorCode(act, [A, batch, 13, DISH])).toBeNull();
        expect(await errorCode(act, [A, batch, 14, DISH])).toBe("23514");
        // After undo the position can be swiped again.
        await db.query(`update public.swipe_actions set undone_at = now() where batch_id = $1`, [batch]);
        expect(await errorCode(act, [A, batch, 1, DISH])).toBeNull();
      });

      it("feedback reasons come only with Not for me, from the five chips (AC-04-07)", async () => {
        const meal = await mealLog(A, DISH);
        const sql = `insert into public.feedback (user_id, meal_log_id, rating, reasons) values ($1, $2, $3, $4)`;
        expect(await errorCode(sql, [A, meal, "loved", ["too_spicy"]])).toBe("23514");
        expect(await errorCode(sql, [A, meal, "not_for_me", ["too_salty"]])).toBe("23514");
        expect(await errorCode(sql, [A, meal, "not_for_me", ["too_spicy", "too_heavy"]])).toBeNull();
        expect(await errorCode(sql, [A, meal, "not_for_me", []])).toBeNull();
      });

      it("a meal log has at most one live answer; an undone answer does not count (AC-04-09)", async () => {
        const meal = await mealLog(A, DISH);
        const sql = `insert into public.feedback (user_id, meal_log_id, rating) values ($1, $2, 'fine')`;
        await db.query(sql, [A, meal]);
        expect(await errorCode(sql, [A, meal])).toBe("23505");
        await db.query(`update public.feedback set undone_at = now() where meal_log_id = $1`, [meal]);
        expect(await errorCode(sql, [A, meal])).toBeNull();
      });

      it("meal logs record where Eat this was tapped and a known prompt state (AC-06-01, AC-04-03)", async () => {
        const sql = `insert into public.meal_logs (user_id, dish_id, source, feedback_state) values ($1, $2, $3, $4)`;
        expect(await errorCode(sql, [A, DISH, "today", "pending"])).toBeNull();
        expect(await errorCode(sql, [A, DISH, "share", "pending"])).toBe("23514");
        expect(await errorCode(sql, [A, DISH, "swipe", "maybe"])).toBe("23514");
        expect(await errorCode(sql, [A, "", "recipe", "pending"])).toBe("23514");
      });
    });
  });
});
