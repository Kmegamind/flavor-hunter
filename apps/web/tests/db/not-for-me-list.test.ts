/**
 * Issue #352 (data loss; PRD rule 4, AC-02-27, AC-04-11, AC-11-58, AC-12-08): a Today card's Not for me list writes,
 * and their rollback, are one database transaction each.
 *
 * Migration `20261227430000_not_for_me_list.sql` (coordinator design) adds two functions, security invoker (they run
 * as the caller, so row level security limits them to the caller's own rows), `search_path` fixed, executable by
 * `authenticated` only (revoked from public and anon), the caller taken from `auth.uid()` (no user id argument):
 *
 *   public.not_for_me_list(p_dish_id text, p_version_id text)
 *       returns (not_for_me_id uuid, moved_from_id uuid)   [a one-row table or a composite; both are read below]
 *     - the version's live row is Liked or Want to eat: ends it as `move` and inserts a live card-sourced Not for me
 *       row with moved_from = that row; returns both ids;
 *     - no live row: inserts the Not for me row with moved_from null; returns (id, null);
 *     - the live row is already Not for me: changes nothing; returns (null, null);
 *     - all or nothing; a concurrent second call ends with exactly one live Not for me row and the Liked row ended
 *       once, and neither call raises (no 23505 from the one-live-row index reaches the caller).
 *
 *   public.undo_not_for_me_list(p_not_for_me_id uuid) returns boolean
 *     - ends the caller's live card-sourced Not for me row with that id as `undo` and, in the same transaction,
 *       restores the row named by its moved_from (only when that row was ended as `move` and no other row of the
 *       version is live); true when it ended the row, false (nothing changed) otherwise; a second call is a no-op.
 *
 * The argument and column names are the test writer's choice for the coordinator's design; a rename goes through a
 * test change request. `version_id` is text in `user_dish_lists` (not uuid), so `p_version_id` is text.
 *
 * Runs against the local Supabase stack as the signed-in user; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 * Synthetic ids only (`FHTEST-NFL-...`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { supabaseCardListStore } from "../../src/server/signals/card-signals-deps";
import { apiClient, connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const d = (n: number) => `FHTEST-NFL-${n}/ref`;
/** Dish ids the failure triggers below act on; no other test writes them. */
const boom = (n: number) => `FHTEST-NFL-BOOM-${n}/ref`;

type Row = {
  id: string;
  user_id: string;
  list: string;
  dish_id: string;
  version_id: string;
  source: string;
  created_at: Date | null;
  removed_at: Date | null;
  removal_reason: string | null;
  moved_from: string | null;
};
type Answer = { not_for_me_id: string | null; moved_from_id: string | null };

/** The function's answer, whether PostgREST hands back a one-row array (returns table) or an object (composite). */
const answerOf = (data: unknown): Answer | undefined => (Array.isArray(data) ? (data[0] as Answer | undefined) : (data as Answer));

const notForMeList = (client: SupabaseClient, version: string, dish: string = version) =>
  client.rpc("not_for_me_list", { p_dish_id: dish, p_version_id: version });
const undoNotForMeList = (client: SupabaseClient, id: string) =>
  client.rpc("undo_not_for_me_list", { p_not_for_me_id: id });

describe("not_for_me_list / undo_not_for_me_list: Not for me list writes in one transaction (#352, AC-11-58)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asA2: SupabaseClient;
    let asB: SupabaseClient;

    // Rows that point at others (moved_from) first, so the foreign key never blocks the clean-up.
    const clear = async () => {
      await db.query(
        "update public.user_dish_lists set moved_from = null where user_id = any ($1::uuid[]) and dish_id like 'FHTEST-NFL-%'",
        [[A, B]],
      );
      await db.query("delete from public.user_dish_lists where user_id = any ($1::uuid[]) and dish_id like 'FHTEST-NFL-%'", [
        [A, B],
      ]);
    };
    const insertRow = async (row: {
      dish: string;
      list: "liked" | "want_to_eat" | "not_for_me";
      createdAt?: string;
      removedAt?: string | null;
      reason?: string | null;
      movedFrom?: string | null;
      source?: string;
      user?: string;
    }) =>
      (
        await db.query<{ id: string }>(
          `insert into public.user_dish_lists
             (user_id, list, dish_id, version_id, source, created_at, removed_at, removal_reason, moved_from)
           values ($1, $2, $3, $3, $4, coalesce($5::timestamptz, now()), $6, $7, $8) returning id`,
          [
            row.user ?? A,
            row.list,
            row.dish,
            row.source ?? "card",
            row.createdAt ?? null,
            row.removedAt ?? null,
            row.reason ?? null,
            row.movedFrom ?? null,
          ],
        )
      ).rows[0]!.id;
    const rowOf = async (id: string) =>
      (
        await db.query<Row>(
          `select id, user_id, list, dish_id, version_id, source, created_at, removed_at, removal_reason, moved_from
             from public.user_dish_lists where id = $1`,
          [id],
        )
      ).rows[0];
    const rowsOf = async (dish: string, user: string = A) =>
      (
        await db.query<Row>(
          `select id, user_id, list, dish_id, version_id, source, created_at, removed_at, removal_reason, moved_from
             from public.user_dish_lists where user_id = $1 and version_id = $2 order by created_at, id`,
          [user, dish],
        )
      ).rows;
    const liveIds = async (dish: string, user: string = A) =>
      (await rowsOf(dish, user)).filter((r) => r.removed_at === null).map((r) => r.id);
    const fn = async (name: string) =>
      (
        await db.query<{ oid: number; secdef: boolean; config: string[] | null; args: string; result: string }>(
          `select p.oid, p.prosecdef as secdef, p.proconfig as config,
                  pg_get_function_identity_arguments(p.oid) as args, pg_get_function_result(p.oid) as result
             from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`,
          [name],
        )
      ).rows;

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
      asA2 = await signedInClient("A");
      asB = await signedInClient("B");
      await clear();
    });
    beforeEach(async () => {
      await clear();
    });
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    describe("the functions' shape and grants", () => {
      it.each([
        ["not_for_me_list", "p_dish_id text, p_version_id text"],
        ["undo_not_for_me_list", "p_not_for_me_id uuid"],
      ])("%s(%s) exists once, takes no user id, runs as security invoker with a fixed search_path", async (name, args) => {
        const rows = await fn(name);
        expect(rows.map((r) => r.args), `public.${name}`).toEqual([args]);
        expect(rows[0]!.secdef, "security invoker, so row level security applies").toBe(false);
        expect((rows[0]!.config ?? []).some((c) => c.startsWith("search_path=")), "search_path is set").toBe(true);
      });

      it("not_for_me_list answers not_for_me_id and moved_from_id; undo_not_for_me_list answers a boolean", async () => {
        const [nfl] = await fn("not_for_me_list");
        expect(nfl?.result ?? "").toMatch(/not_for_me_id uuid/);
        expect(nfl?.result ?? "").toMatch(/moved_from_id uuid/);
        const [undo] = await fn("undo_not_for_me_list");
        expect(undo?.result).toBe("boolean");
      });

      it.each(["not_for_me_list", "undo_not_for_me_list"])(
        "only authenticated may execute %s, not anon or public",
        async (name) => {
          const { rows } = await db.query<{ anon: boolean; auth: boolean; pub: boolean }>(
            `select has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as auth,
                    coalesce((select bool_or(a.grantee = 0 and a.privilege_type = 'EXECUTE')
                                from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a), false) as pub
               from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`,
            [name],
          );
          expect(rows).toEqual([{ anon: false, auth: true, pub: false }]);
        },
      );

      it("a signed-out (anon) call of either function fails and changes nothing", async () => {
        const liked = await insertRow({ dish: d(1), list: "liked" });
        const nfm = await insertRow({ dish: d(2), list: "not_for_me" });
        const anon = apiClient();
        expect((await notForMeList(anon, d(1))).error, "anon not_for_me_list").not.toBeNull();
        expect((await undoNotForMeList(anon, nfm)).error, "anon undo_not_for_me_list").not.toBeNull();
        expect(await liveIds(d(1))).toEqual([liked]);
        expect(await liveIds(d(2))).toEqual([nfm]);
      });
    });

    describe("not_for_me_list: the three cases", () => {
      it.each(["liked", "want_to_eat"] as const)(
        "a live %s row is ended as move and a live card Not for me row with moved_from = it is written; both ids returned",
        async (list) => {
          const old = await insertRow({ dish: d(10), list, createdAt: "2026-12-20T08:00:00Z" });
          const { data, error } = await notForMeList(asA, d(10));
          expect(error, `not_for_me_list: ${error?.message}`).toBeNull();
          const answer = answerOf(data)!;
          expect(answer.moved_from_id).toBe(old);
          expect(answer.not_for_me_id, "the Not for me row's id").toEqual(expect.any(String));
          const oldRow = await rowOf(old);
          expect(oldRow!.removed_at, `the ${list} row is ended`).not.toBeNull();
          expect(oldRow!.removal_reason).toBe("move");
          const nfm = await rowOf(answer.not_for_me_id!);
          expect(nfm).toMatchObject({
            user_id: A,
            list: "not_for_me",
            dish_id: d(10),
            version_id: d(10),
            source: "card",
            removed_at: null,
            removal_reason: null,
            moved_from: old,
          });
          // Spec rule 4: every field the app reads is non-null after the write.
          expect(nfm!.created_at).not.toBeNull();
          expect(await liveIds(d(10)), "one live row per version (AC-12-08)").toEqual([answer.not_for_me_id]);
        },
      );

      it("no live row: a live card Not for me row with moved_from null is written; moved_from_id is null", async () => {
        // An ended earlier row of the version is not a live row and is not moved again.
        const ended = await insertRow({
          dish: d(11),
          list: "liked",
          createdAt: "2026-12-19T08:00:00Z",
          removedAt: "2026-12-19T09:00:00Z",
          reason: "remove",
        });
        const { data, error } = await notForMeList(asA, d(11));
        expect(error, `not_for_me_list: ${error?.message}`).toBeNull();
        const answer = answerOf(data)!;
        expect(answer.not_for_me_id).toEqual(expect.any(String));
        expect(answer.moved_from_id).toBeNull();
        expect(await rowOf(answer.not_for_me_id!)).toMatchObject({
          user_id: A,
          list: "not_for_me",
          dish_id: d(11),
          version_id: d(11),
          source: "card",
          removed_at: null,
          moved_from: null,
        });
        expect((await rowOf(ended))!.removal_reason, "the ended row is untouched").toBe("remove");
        expect(await liveIds(d(11))).toEqual([answer.not_for_me_id]);
      });

      it.each(["card", "my_taste"])(
        "the live row is already Not for me (source %s): nothing changes and both ids are null",
        async (source) => {
          const nfm = await insertRow({ dish: d(12), list: "not_for_me", source });
          const before = await rowsOf(d(12));
          const { data, error } = await notForMeList(asA, d(12));
          expect(error, `not_for_me_list: ${error?.message}`).toBeNull();
          expect(answerOf(data)).toEqual({ not_for_me_id: null, moved_from_id: null });
          expect(await rowsOf(d(12))).toEqual(before);
          expect(await liveIds(d(12))).toEqual([nfm]);
        },
      );

      it("a Liked row whose created_at is ahead of the database clock is still ended (removed_at never before created_at)", async () => {
        const ahead = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        const liked = await insertRow({ dish: d(13), list: "liked", createdAt: ahead });
        const { data, error } = await notForMeList(asA, d(13));
        expect(error, `not_for_me_list: ${error?.message}`).toBeNull();
        expect(answerOf(data)!.moved_from_id).toBe(liked);
        const row = await rowOf(liked);
        expect(row!.removal_reason).toBe("move");
        expect(row!.removed_at!.getTime()).toBeGreaterThanOrEqual(row!.created_at!.getTime());
      });
    });

    describe("all or nothing", () => {
      /** Installs a trigger that raises on one kind of write to the FHTEST-NFL-BOOM rows only; dropped afterwards. */
      async function withFailingTrigger(when: "insert_not_for_me" | "revive", body: () => Promise<void>) {
        const condition =
          when === "insert_not_for_me"
            ? "tg_op = 'INSERT' and new.list = 'not_for_me'"
            : "tg_op = 'UPDATE' and old.removed_at is not null and new.removed_at is null";
        await db.query(`
          create or replace function public.fhtest_nfl_boom() returns trigger language plpgsql as $f$
          begin
            if new.dish_id like 'FHTEST-NFL-BOOM-%' and ${condition} then
              raise exception 'fhtest forced failure' using errcode = 'P0001';
            end if;
            return new;
          end $f$;
          drop trigger if exists fhtest_nfl_boom on public.user_dish_lists;
          create trigger fhtest_nfl_boom before insert or update on public.user_dish_lists
            for each row execute function public.fhtest_nfl_boom();
          grant execute on function public.fhtest_nfl_boom() to authenticated;`);
        try {
          await body();
        } finally {
          await db.query(`
            drop trigger if exists fhtest_nfl_boom on public.user_dish_lists;
            drop function if exists public.fhtest_nfl_boom();`);
        }
      }

      it.each(["liked", "want_to_eat"] as const)(
        "the Not for me insert fails after the %s row was ended: the call errors and the row is still live, untouched",
        async (list) => {
          const old = await insertRow({ dish: boom(1), list, createdAt: "2026-12-20T08:00:00Z" });
          const before = await rowsOf(boom(1));
          await withFailingTrigger("insert_not_for_me", async () => {
            const { error } = await notForMeList(asA, boom(1));
            expect(error, "the forced failure reaches the caller").not.toBeNull();
            expect(error!.message, "it fails in the insert, not because the function is missing").toMatch(/fhtest forced failure/);
          });
          expect(await rowsOf(boom(1)), "nothing changed: the end as move was rolled back").toEqual(before);
          expect(await liveIds(boom(1))).toEqual([old]);
        },
      );

      it("a refused Not for me row (blank dish id) leaves the Liked row live and writes nothing", async () => {
        const liked = await insertRow({ dish: d(20), list: "liked" });
        const before = await rowsOf(d(20));
        const { error } = await notForMeList(asA, d(20), " ");
        expect(error, "a blank dish id is refused").not.toBeNull();
        expect(error!.message).not.toMatch(/Could not find the function|does not exist/i);
        expect(await rowsOf(d(20))).toEqual(before);
        expect(await liveIds(d(20))).toEqual([liked]);
      });

      it("undo: the restore of the moved row fails: the call errors and the Not for me row is still live", async () => {
        const liked = await insertRow({
          dish: boom(2),
          list: "liked",
          createdAt: "2026-12-20T08:00:00Z",
          removedAt: "2026-12-20T09:00:00Z",
          reason: "move",
        });
        const nfm = await insertRow({ dish: boom(2), list: "not_for_me", createdAt: "2026-12-20T09:00:00Z", movedFrom: liked });
        const before = await rowsOf(boom(2));
        await withFailingTrigger("revive", async () => {
          const { error } = await undoNotForMeList(asA, nfm);
          expect(error, "the forced failure reaches the caller").not.toBeNull();
          expect(error!.message).toMatch(/fhtest forced failure/);
        });
        expect(await rowsOf(boom(2)), "nothing changed: the end as undo was rolled back").toEqual(before);
        expect(await liveIds(boom(2))).toEqual([nfm]);
      });
    });

    describe("a concurrent double call (double tap, two requests)", () => {
      it.each(["liked", "want_to_eat"] as const)(
        "on a %s row: both calls return without error, one live Not for me row, the old row ended once, no row lost",
        async (list) => {
          const old = await insertRow({ dish: d(30), list, createdAt: "2026-12-20T08:00:00Z" });
          // A third session holds the old row's lock until both calls are waiting, so they really race.
          const holder = await connectDb();
          let calls: Promise<{ data: unknown; error: { message: string } | null }[]> | undefined;
          try {
            await holder.query("begin");
            await holder.query("select id from public.user_dish_lists where id = $1 for update", [old]);
            calls = Promise.all([notForMeList(asA, d(30)), notForMeList(asA2, d(30))]);
            let settled = false;
            void calls.then(
              () => (settled = true),
              () => (settled = true),
            );
            for (let i = 0; i < 100 && !settled; i++) {
              const waiting = await db.query<{ n: number }>(
                `select count(*)::int as n from pg_stat_activity
                  where wait_event_type = 'Lock' and query ilike '%not_for_me_list%' and pid <> pg_backend_pid()`,
              );
              if (waiting.rows[0]!.n >= 2) break;
              await new Promise((r) => setTimeout(r, 50));
            }
            await holder.query("commit");
          } catch (err) {
            await holder.query("rollback").catch(() => undefined);
            throw err;
          } finally {
            await holder.end();
          }
          const results = await calls!;
          for (const r of results) expect(r.error, `no error reaches the caller: ${r.error?.message}`).toBeNull();
          const answers = results.map((r) => answerOf(r.data));
          const wrote = answers.filter((a) => a?.not_for_me_id);
          expect(wrote, "exactly one call wrote the Not for me row").toHaveLength(1);
          expect(wrote[0]!.moved_from_id).toBe(old);
          expect(
            answers.filter((a) => !a?.not_for_me_id),
            "the other call wrote nothing and names nothing, so its rollback cannot undo the first call's row",
          ).toEqual([{ not_for_me_id: null, moved_from_id: null }]);
          const rows = await rowsOf(d(30));
          expect(rows.filter((r) => r.list === "not_for_me"), "one Not for me row in all").toHaveLength(1);
          expect(rows.filter((r) => r.list === list), "the old row is kept (PRD rule 4)").toHaveLength(1);
          expect(rows).toHaveLength(2);
          expect(await liveIds(d(30))).toEqual([wrote[0]!.not_for_me_id]);
          const oldRow = await rowOf(old);
          expect(oldRow!.removal_reason, "ended once, as move").toBe("move");
        },
      );

      it("with no live row (ten tries): both calls return without error and one live Not for me row is written", async () => {
        for (let n = 40; n < 50; n++) {
          const results = await Promise.all([notForMeList(asA, d(n)), notForMeList(asA2, d(n))]);
          for (const r of results) expect(r.error, `${d(n)}: no error reaches the caller: ${r.error?.message}`).toBeNull();
          const rows = await rowsOf(d(n));
          expect(rows, `${d(n)}: one Not for me row in all`).toHaveLength(1);
          expect(rows[0]).toMatchObject({ list: "not_for_me", removed_at: null, moved_from: null });
          const ids = results.map((r) => answerOf(r.data)?.not_for_me_id ?? null);
          expect(ids.filter((id) => id !== null), `${d(n)}: exactly one call wrote it`).toEqual([rows[0]!.id]);
        }
      });
    });

    describe("undo_not_for_me_list", () => {
      it.each(["liked", "want_to_eat"] as const)(
        "reverses not_for_me_list exactly: the Not for me row ends as undo, the same %s row is live again; a second call changes nothing",
        async (list) => {
          const old = await insertRow({ dish: d(50), list, createdAt: "2026-12-20T08:00:00Z" });
          const answer = answerOf((await notForMeList(asA, d(50))).data);
          expect(answer?.not_for_me_id, "not_for_me_list wrote the row").toEqual(expect.any(String));
          const nfm = answer!.not_for_me_id!;
          const first = await undoNotForMeList(asA, nfm);
          expect(first.error, `undo_not_for_me_list: ${first.error?.message}`).toBeNull();
          expect(first.data).toBe(true);
          const nfmRow = await rowOf(nfm);
          expect(nfmRow!.removed_at).not.toBeNull();
          expect(nfmRow!.removal_reason).toBe("undo");
          const oldRow = await rowOf(old);
          expect(oldRow!.removed_at, `the ${list} row is live again`).toBeNull();
          expect(oldRow!.removal_reason).toBeNull();
          expect(oldRow!.list).toBe(list);
          expect(await liveIds(d(50))).toEqual([old]);

          const after = await rowsOf(d(50));
          const second = await undoNotForMeList(asA, nfm);
          expect(second.error, `second undo_not_for_me_list: ${second.error?.message}`).toBeNull();
          expect(second.data, "nothing left to undo").toBe(false);
          expect(await rowsOf(d(50)), "a second call changes nothing").toEqual(after);
        },
      );

      it("with moved_from null: ends the Not for me row as undo and revives nothing", async () => {
        const ended = await insertRow({
          dish: d(51),
          list: "liked",
          createdAt: "2026-12-20T08:00:00Z",
          removedAt: "2026-12-20T09:00:00Z",
          reason: "move",
        });
        const nfm = await insertRow({ dish: d(51), list: "not_for_me", createdAt: "2026-12-20T09:00:00Z" });
        const { data, error } = await undoNotForMeList(asA, nfm);
        expect(error, `undo_not_for_me_list: ${error?.message}`).toBeNull();
        expect(data).toBe(true);
        expect((await rowOf(nfm))!.removal_reason).toBe("undo");
        expect((await rowOf(ended))!.removed_at, "a row not named by moved_from stays ended").not.toBeNull();
        expect(await liveIds(d(51))).toEqual([]);
      });

      it.each(["remove", "undo"])("does not revive the moved_from row when it was ended as %s (not move)", async (reason) => {
        const liked = await insertRow({
          dish: d(52),
          list: "liked",
          createdAt: "2026-12-20T08:00:00Z",
          removedAt: "2026-12-20T09:00:00Z",
          reason,
        });
        const nfm = await insertRow({ dish: d(52), list: "not_for_me", createdAt: "2026-12-20T09:00:00Z", movedFrom: liked });
        expect((await undoNotForMeList(asA, nfm)).data).toBe(true);
        const row = await rowOf(liked);
        expect(row!.removed_at).not.toBeNull();
        expect(row!.removal_reason).toBe(reason);
        expect(await liveIds(d(52))).toEqual([]);
      });

      it("returns false and changes nothing for a row that is not a live card Not for me row", async () => {
        const liked = await insertRow({ dish: d(53), list: "liked" });
        const fromMyTaste = await insertRow({ dish: d(54), list: "not_for_me", source: "my_taste" });
        const before = [...(await rowsOf(d(53))), ...(await rowsOf(d(54)))];
        for (const id of [liked, fromMyTaste, "00000000-0000-4000-8000-000000000352"]) {
          const { data, error } = await undoNotForMeList(asA, id);
          expect(error, `${id}: ${error?.message}`).toBeNull();
          expect(data, id).toBe(false);
        }
        expect([...(await rowsOf(d(53))), ...(await rowsOf(d(54)))]).toEqual(before);
      });
    });

    describe("[RLS] each user acts only on their own rows", () => {
      it("user B's not_for_me_list on a version A has Liked never touches A's rows", async () => {
        const aLiked = await insertRow({ dish: d(60), list: "liked" });
        const before = await rowsOf(d(60), A);
        const { error } = await notForMeList(asB, d(60));
        expect(error, `B acts on B's own list: ${error?.message}`).toBeNull();
        expect(await rowsOf(d(60), A), "A's rows are unchanged").toEqual(before);
        expect(await liveIds(d(60), A)).toEqual([aLiked]);
        const bRows = await rowsOf(d(60), B);
        expect(bRows, "the row B's call wrote is B's, with no moved_from into A's rows").toEqual([
          expect.objectContaining({ user_id: B, list: "not_for_me", moved_from: null }),
        ]);
      });

      it("user B's undo_not_for_me_list of A's Not for me row changes nothing", async () => {
        const aLiked = await insertRow({
          dish: d(61),
          list: "liked",
          createdAt: "2026-12-20T08:00:00Z",
          removedAt: "2026-12-20T09:00:00Z",
          reason: "move",
        });
        const aNfm = await insertRow({ dish: d(61), list: "not_for_me", createdAt: "2026-12-20T09:00:00Z", movedFrom: aLiked });
        const before = await rowsOf(d(61), A);
        const { data, error } = await undoNotForMeList(asB, aNfm);
        // Either a clean false or a refusal; never an undo of A's row.
        if (!error) expect(data).toBe(false);
        else expect(error.message).not.toMatch(/Could not find the function|does not exist/i);
        expect(await rowsOf(d(61), A)).toEqual(before);
        expect(await liveIds(d(61), A)).toEqual([aNfm]);
      });
    });

    describe("supabaseCardListStore: the RPC-backed store calls notForMe uses (#352)", () => {
      type RpcStore = {
        notForMe(userId: string, row: { dishId: string; versionId: string }): Promise<{ notForMeId: string | null; movedFromId: string | null }>;
        undoNotForMe(userId: string, notForMeId: string): Promise<boolean>;
      };
      const store = (client: SupabaseClient) => supabaseCardListStore(client) as unknown as RpcStore;

      it("notForMe(userId, { dishId, versionId }) moves the Liked row in one call; undoNotForMe(userId, id) reverses it", async () => {
        const liked = await insertRow({ dish: d(70), list: "liked", createdAt: "2026-12-20T08:00:00Z" });
        expect(typeof store(asA).notForMe, "CardListStore.notForMe").toBe("function");
        const answer = await store(asA).notForMe(A, { dishId: d(70), versionId: d(70) });
        expect(answer.movedFromId).toBe(liked);
        expect(answer.notForMeId).toEqual(expect.any(String));
        expect(await liveIds(d(70))).toEqual([answer.notForMeId]);
        expect(await store(asA).undoNotForMe(A, answer.notForMeId!)).toBe(true);
        expect(await liveIds(d(70))).toEqual([liked]);
        expect(await store(asA).undoNotForMe(A, answer.notForMeId!)).toBe(false);
      });

      it("notForMe answers both ids null when the version is already on Not for me", async () => {
        await insertRow({ dish: d(71), list: "not_for_me" });
        expect(await store(asA).notForMe(A, { dishId: d(71), versionId: d(71) })).toEqual({ notForMeId: null, movedFromId: null });
      });
    });
  });
});
