/**
 * Issue #112: the product metric views M1-M9 (PRD section 9, docs/features/README.md "Metric IDs") over
 * public.app_events, in supabase/migrations/20261220060000_metric_views.sql.
 *
 * Every view aggregates all users' events, so each check runs inside a transaction that empties app_events, seeds a
 * small hand-made event log, reads the views and rolls back (local stack only; nothing is kept). The expected numbers
 * below are computed by hand from that log; the comments show the arithmetic.
 *
 * The views are server-only: no privilege for anon or authenticated (only the service role on the server, or the
 * owner in the SQL editor, reads them).
 * Runs against the local Supabase stack (see helpers.ts); skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { apiClient, connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;

/** The helper view the metric views build on; server-only like them. */
const HELPER = "metric_today_sessions";
const VIEWS = [
  "metric_m1_time_to_eat_this",
  "metric_m2_today_sessions_eat_this",
  "metric_m3_home_pick_chosen",
  "metric_m4_swaps_per_session",
  "metric_m5_swipe_batch_completion",
  "metric_m6_acceptance_by_first_batch",
  "metric_m7_feedback_response",
  "metric_m8_not_for_me_undo",
  "metric_m9_onboarding",
] as const;

// Sessions (app_events.session_id). S1-S4 and S7 are Today sessions (they hold today_opened); S5, S6, S8 are not.
const S = {
  S1: "00000000-0000-4000-8000-000000000001",
  S2: "00000000-0000-4000-8000-000000000002",
  S3: "00000000-0000-4000-8000-000000000003",
  S4: "00000000-0000-4000-8000-000000000004",
  S5: "00000000-0000-4000-8000-000000000005",
  S6: "00000000-0000-4000-8000-000000000006",
  S7: "00000000-0000-4000-8000-000000000007",
  S8: "00000000-0000-4000-8000-000000000008",
};

type Ev = [user: string, session: string, name: string, props: Record<string, unknown>];

const today = (dish: string, home: boolean, seconds: number, afterFirstBatch: boolean) => ({
  dish_id: dish,
  source: "today",
  segment: "home",
  slot: 0,
  is_home_pick: home,
  tag: null,
  swapped: false,
  seconds_since_today_open: seconds,
  after_first_batch: afterFirstBatch,
});
const shown = (afterFirstBatch: boolean) => ({ hunger: "hungry", is_refresh: false, after_first_batch: afterFirstBatch });

/** The seeded event log, in time order (one second apart). */
const EVENTS: Ev[] = [
  // S1 (A): swap, swap back, Eat this on the home pick after 30 s. Ends in Eat this.
  [A, S.S1, "today_opened", { has_picks: true }],
  [A, S.S1, "picks_shown", shown(false)],
  [A, S.S1, "swap_applied", { dish_id: "d1", kind: "lighter", to_dish_id: "d9", home_moved: false }],
  [A, S.S1, "swap_reverted", { dish_id: "d1" }],
  [A, S.S1, "eat_this", today("d1", true, 30, false)],
  [A, S.S1, "card_signal", { dish_id: "d6", signal: "not_for_me", segment: "home" }],
  [A, S.S1, "card_signal_undone", { dish_id: "d6", signal: "not_for_me" }],
  // S2 (A): Eat this after 90 s, then undone. Does not end in Eat this.
  [A, S.S2, "today_opened", { has_picks: true }],
  [A, S.S2, "picks_shown", shown(false)],
  [A, S.S2, "eat_this", today("d2", false, 90, false)],
  [A, S.S2, "eat_this_undone", { dish_id: "d2" }],
  [A, S.S2, "card_signal", { dish_id: "d7", signal: "not_for_me", segment: "out" }],
  [A, S.S2, "card_signal", { dish_id: "d8", signal: "too_spicy", segment: "out" }],
  [A, S.S2, "card_signal_undone", { dish_id: "d8", signal: "too_spicy" }],
  // S3 (B): two swaps, Eat this on another pick after 120 s. Ends in Eat this.
  [B, S.S3, "today_opened", { has_picks: true }],
  [B, S.S3, "picks_shown", shown(true)],
  [B, S.S3, "swap_applied", { dish_id: "d3", kind: "quicker", to_dish_id: "d10", home_moved: false }],
  [B, S.S3, "swap_applied", { dish_id: "d10", kind: "lighter", to_dish_id: "d3", home_moved: false }],
  [B, S.S3, "eat_this", today("d3", false, 120, true)],
  [B, S.S3, "card_signal", { dish_id: "d11", signal: "not_for_me", segment: "home" }],
  // S4 (B): Today opened, but the only Eat this comes from Swipe (not a Today Eat this).
  [B, S.S4, "today_opened", { has_picks: true }],
  [B, S.S4, "picks_shown", shown(true)],
  [B, S.S4, "eat_this", { dish_id: "d4", source: "swipe" }],
  // S7 (A): Eat this on the home pick after 45 s. Ends in Eat this.
  [A, S.S7, "today_opened", { has_picks: true }],
  [A, S.S7, "picks_shown", shown(true)],
  [A, S.S7, "eat_this", today("d5", true, 45, true)],
  // S5 (B): Swipe. Batch b1 completed, b2 started only. Nope, want, nope; undo the last nope and the want.
  [B, S.S5, "swipe_batch_started", { batch_id: "b1", n_cards: 10, batch_index: 1 }],
  [B, S.S5, "swipe_action", { batch_id: "b1", position: 1, dish_id: "d20", action: "nope" }],
  [B, S.S5, "swipe_action", { batch_id: "b1", position: 2, dish_id: "d21", action: "want" }],
  [B, S.S5, "swipe_action", { batch_id: "b1", position: 3, dish_id: "d22", action: "nope" }],
  [B, S.S5, "swipe_undone", { batch_id: "b1", position: 3 }],
  [B, S.S5, "swipe_undone", { batch_id: "b1", position: 2 }],
  [B, S.S5, "swipe_action", { batch_id: "b1", position: 2, dish_id: "d21", action: "curious" }],
  [B, S.S5, "swipe_batch_completed", { batch_id: "b1", duration_ms: 50000, counts: {} }],
  [B, S.S5, "swipe_batch_started", { batch_id: "b2", n_cards: 10, batch_index: 2 }],
  // S6 (A): Swipe batch b3, completed. Feedback from Recently eaten.
  [A, S.S6, "swipe_batch_started", { batch_id: "b3", n_cards: 10, batch_index: 1 }],
  [A, S.S6, "swipe_batch_completed", { batch_id: "b3", duration_ms: 40000, counts: {} }],
  [A, S.S6, "feedback_opened", { meal_log_id: "m1", source: "recently_eaten" }],
  [A, S.S6, "feedback_submitted", { meal_log_id: "m1", rating: "loved", reasons: [], n_reasons: 0 }],
  [A, S.S6, "feedback_opened", { meal_log_id: "m1", source: "recently_eaten" }],
  [A, S.S6, "feedback_undone", { meal_log_id: "m1" }],
  [A, S.S6, "feedback_opened", { meal_log_id: "m2", source: "recently_eaten" }],
  [B, S.S5, "feedback_opened", { meal_log_id: "m3", source: "recently_eaten" }],
  [
    B,
    S.S5,
    "feedback_submitted",
    { meal_log_id: "m3", rating: "not_for_me", reasons: ["too_spicy"], n_reasons: 1 },
  ],
  [B, S.S5, "feedback_opened", { meal_log_id: "m4", source: "recently_eaten" }],
  [B, S.S5, "feedback_submitted", { meal_log_id: "m4", rating: "not_for_me", reasons: [], n_reasons: 0 }],
  // S8: onboarding. A finishes in 120 s, starts over and finishes in 60 s; B starts, fails, never finishes.
  [A, S.S8, "onboarding_started", {}],
  [A, S.S8, "onboarding_completed", { duration_ms: 120000 }],
  [B, S.S8, "onboarding_started", {}],
  [B, S.S8, "onboarding_failed", { step: 2, error_code: "save_failed" }],
  [A, S.S8, "onboarding_started", {}],
  [A, S.S8, "onboarding_completed", { duration_ms: 60000 }],
];

/** Numeric columns arrive as strings from pg; turn every value that looks like a number into one. */
function numbers(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k, typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]),
  );
}

describe("product metric views M1-M9", () => {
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

    /** Run `read` on an app_events table holding only `events`, then roll everything back. */
    async function withEvents<T>(events: Ev[], read: () => Promise<T>): Promise<T> {
      await db.query("begin");
      try {
        await db.query("delete from public.app_events");
        for (const [i, [user, session, name, props]] of events.entries()) {
          await db.query(
            `insert into public.app_events (user_id, event_name, props, server_ts, session_id, app_version)
             values ($1, $2, $3::jsonb, timestamptz '2026-12-01T12:00:00Z' + make_interval(secs => $4), $5, 'test')`,
            [user, name, JSON.stringify(props), i, session],
          );
        }
        return await read();
      } finally {
        await db.query("rollback");
      }
    }

    async function all(view: string): Promise<Record<string, unknown>[]> {
      const { rows } = await db.query(`select * from public.${view}`);
      return rows.map(numbers);
    }
    async function one(view: string): Promise<Record<string, unknown>> {
      const rows = await all(view);
      expect(rows).toHaveLength(1);
      return rows[0];
    }

    describe("with the seeded event log", () => {
      const seeded = <T>(read: () => Promise<T>) => withEvents(EVENTS, read);

      it("M1: time from opening Today to Eat this (Today taps: 30, 45, 90, 120 s)", async () => {
        const row = await seeded(() => one("metric_m1_time_to_eat_this"));
        // median of 30, 45, 90, 120 = (45 + 90) / 2; mean = 285 / 4
        expect(row).toEqual({ eat_this_taps: 4, median_seconds: 67.5, mean_seconds: 71.25 });
      });

      it("M2: share of Today sessions that end in Eat this (S1, S3, S7 of 5)", async () => {
        const row = await seeded(() => one("metric_m2_today_sessions_eat_this"));
        expect(row).toEqual({ today_sessions: 5, sessions_ending_in_eat_this: 3, share: 0.6 });
      });

      it("M3: Taste of home pick chosen vs other picks (2 home, 2 other)", async () => {
        const row = await seeded(() => one("metric_m3_home_pick_chosen"));
        expect(row).toEqual({ eat_this_taps: 4, home_pick_taps: 2, other_pick_taps: 2, home_share: 0.5 });
      });

      it("M4: swaps per Today session (3 swaps, 1 reverted, in 2 of 5 sessions)", async () => {
        const row = await seeded(() => one("metric_m4_swaps_per_session"));
        expect(row).toEqual({
          today_sessions: 5,
          swaps_applied: 3,
          swaps_reverted: 1,
          swaps_per_session: 0.6,
          sessions_with_swap: 2,
          share_sessions_with_swap: 0.4,
        });
      });

      it("M5: swipe batch completion (b1 and b3 of b1, b2, b3)", async () => {
        const row = await seeded(() => one("metric_m5_swipe_batch_completion"));
        expect(row.batches_started).toBe(3);
        expect(row.batches_completed).toBe(2);
        expect(row.completion_rate).toBeCloseTo(2 / 3, 4);
      });

      it("M6: Today acceptance before (S1, S2) vs after (S3, S4, S7) the first completed batch", async () => {
        const rows = await seeded(() => all("metric_m6_acceptance_by_first_batch"));
        expect(rows).toHaveLength(2);
        const [before, after] = rows;
        expect(before).toEqual({
          after_first_batch: false,
          sessions_with_picks: 2,
          sessions_ending_in_eat_this: 1,
          acceptance: 0.5,
        });
        expect(after).toMatchObject({ after_first_batch: true, sessions_with_picks: 3, sessions_ending_in_eat_this: 2 });
        expect(after.acceptance).toBeCloseTo(2 / 3, 4);
      });

      it("M7: feedback response rate (3 of 4 opened meals) and reason-chip use (1 of 2 Not for me)", async () => {
        const row = await seeded(() => one("metric_m7_feedback_response"));
        expect(row).toEqual({
          meals_opened: 4,
          meals_answered: 3,
          response_rate: 0.75,
          not_for_me_answers: 2,
          not_for_me_with_reasons: 1,
          reason_chip_share: 0.5,
          answers_undone: 1,
        });
      });

      it("M8: Not for me undo rate on Today cards (1 of 3) and on Swipe nopes (1 of 2)", async () => {
        const row = await seeded(() => one("metric_m8_not_for_me_undo"));
        expect(row.card_not_for_me).toBe(3);
        expect(row.card_not_for_me_undone).toBe(1);
        expect(row.card_undo_rate).toBeCloseTo(1 / 3, 4);
        expect(row).toMatchObject({ swipe_nopes: 2, swipe_nopes_undone: 1, swipe_undo_rate: 0.5 });
      });

      it("M9: onboarding completion (2 of 3 started) and duration (median of 60 and 120 s)", async () => {
        const row = await seeded(() => one("metric_m9_onboarding"));
        expect(row).toMatchObject({
          onboardings_started: 3,
          onboardings_completed: 2,
          onboardings_failed: 1,
          users_started: 2,
          users_completed: 1,
          median_duration_ms: 90000,
          mean_duration_ms: 90000,
        });
        expect(row.completion_rate).toBeCloseTo(2 / 3, 4);
      });
    });

    describe("with no events", () => {
      const empty = <T>(read: () => Promise<T>) => withEvents([], read);

      it("M1-M5 and M7-M9 return one row of zero counts and null rates", async () => {
        const rows = await empty(async () => {
          const out: Record<string, Record<string, unknown>> = {};
          for (const v of VIEWS.filter((x) => x !== "metric_m6_acceptance_by_first_batch")) out[v] = await one(v);
          return out;
        });
        expect(rows.metric_m1_time_to_eat_this).toEqual({ eat_this_taps: 0, median_seconds: null, mean_seconds: null });
        expect(rows.metric_m2_today_sessions_eat_this).toEqual({
          today_sessions: 0,
          sessions_ending_in_eat_this: 0,
          share: null,
        });
        expect(rows.metric_m3_home_pick_chosen).toEqual({
          eat_this_taps: 0,
          home_pick_taps: 0,
          other_pick_taps: 0,
          home_share: null,
        });
        expect(rows.metric_m4_swaps_per_session).toEqual({
          today_sessions: 0,
          swaps_applied: 0,
          swaps_reverted: 0,
          swaps_per_session: null,
          sessions_with_swap: 0,
          share_sessions_with_swap: null,
        });
        expect(rows.metric_m5_swipe_batch_completion).toEqual({
          batches_started: 0,
          batches_completed: 0,
          completion_rate: null,
        });
        expect(rows.metric_m7_feedback_response).toEqual({
          meals_opened: 0,
          meals_answered: 0,
          response_rate: null,
          not_for_me_answers: 0,
          not_for_me_with_reasons: 0,
          reason_chip_share: null,
          answers_undone: 0,
        });
        expect(rows.metric_m8_not_for_me_undo).toEqual({
          card_not_for_me: 0,
          card_not_for_me_undone: 0,
          card_undo_rate: null,
          swipe_nopes: 0,
          swipe_nopes_undone: 0,
          swipe_undo_rate: null,
        });
        expect(rows.metric_m9_onboarding).toEqual({
          onboardings_started: 0,
          onboardings_completed: 0,
          onboardings_failed: 0,
          completion_rate: null,
          users_started: 0,
          users_completed: 0,
          median_duration_ms: null,
          mean_duration_ms: null,
        });
      });

      it("M6 returns both groups with zero counts", async () => {
        const rows = await empty(() => all("metric_m6_acceptance_by_first_batch"));
        expect(rows).toEqual([
          { after_first_batch: false, sessions_with_picks: 0, sessions_ending_in_eat_this: 0, acceptance: null },
          { after_first_batch: true, sessions_with_picks: 0, sessions_ending_in_eat_this: 0, acceptance: null },
        ]);
      });
    });

    describe("are server-only", () => {
      it("every metric view exists, runs as the caller and is commented fh:server_only", async () => {
        const { rows } = await db.query<{ name: string; comment: string | null; options: string[] | null }>(
          `select c.relname as name, obj_description(c.oid, 'pg_class') as comment, c.reloptions as options
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'v' and c.relname like 'metric\\_%'
            order by 1`,
        );
        expect(rows.map((r) => r.name)).toEqual([...VIEWS, HELPER].sort());
        for (const r of rows) {
          expect(r.comment, r.name).toMatch(/\bfh:server_only\b/);
          expect(r.options, r.name).toContain("security_invoker=true");
        }
      });

      it("anon and authenticated have no privilege on any metric view; service_role can select", async () => {
        const { rows } = await db.query<{ grantee: string; view: string; privilege: string }>(
          `select r.role as grantee, c.relname as view, pr.privilege
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
             cross join unnest(array['anon', 'authenticated']) as r(role)
             cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'])
                  as pr(privilege)
            where n.nspname = 'public' and c.relkind = 'v' and c.relname like 'metric\\_%'
              and has_table_privilege(r.role, c.oid, pr.privilege)`,
        );
        expect(rows).toEqual([]);
        for (const v of [...VIEWS, HELPER]) {
          const {
            rows: [r],
          } = await db.query<{ ok: boolean }>(`select has_table_privilege('service_role', $1::regclass, 'SELECT') as ok`, [
            `public.${v}`,
          ]);
          expect(r.ok, v).toBe(true);
        }
      });

      it("the server's service_role can read every view", async () => {
        await db.query("begin");
        try {
          await db.query("set local role service_role");
          for (const v of [...VIEWS, HELPER]) await db.query(`select * from public.${v}`);
        } finally {
          await db.query("rollback");
        }
      });

      it("the Data API refuses the views to a signed-in user and to a signed-out visitor", async () => {
        const asA = await signedInClient("A");
        const anon = apiClient();
        for (const client of [asA, anon]) {
          const res = await client.from("metric_m2_today_sessions_eat_this").select("*");
          expect(res.data).toBeNull();
          expect(res.error?.code).toBe("42501");
        }
      });
    });
  });
});
