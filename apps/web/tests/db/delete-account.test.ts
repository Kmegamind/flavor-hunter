/**
 * Delete account (issue #106; AC-09-14, AC-09-15, AC-06-16): public.delete_account(user_id), run by the server with
 * the secret key, deletes the user's rows in every user table and the Auth user in one operation, and adds one
 * anonymous `account_deleted` count. When it fails part-way, nothing of step 2 is kept, the account stays blocked
 * (banned, signed out everywhere) and a deletion job remains; retry_account_deletions() finishes it. Browsers cannot
 * call either function. Runs against the local Supabase stack; skipped without one unless
 * FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createThrowawayUser,
  dropUsers,
  fillUserTables,
  rowCounts,
  secretClient,
  signIn,
  type ThrowawayUser,
} from "./account-fixtures";
import { apiClient, connectDb, hasStack, required, USER_TABLE_FIXTURES } from "./helpers";

const allZero = (counts: Record<string, number>) =>
  Object.fromEntries(Object.keys(counts).map((t) => [t, 0]));

describe("Delete account", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    const created: string[] = [];
    const admin = () => secretClient();

    async function newUserWithData(tag: string): Promise<ThrowawayUser> {
      const user = await createThrowawayUser(admin(), tag);
      created.push(user.id);
      await fillUserTables(db, user.id);
      return user;
    }
    const authUser = async (id: string) =>
      (await db.query<{ banned_until: Date | null }>("select banned_until from auth.users where id = $1", [id])).rows;
    const job = async (id: string) =>
      (
        await db.query<{ attempts: number; last_error: string | null }>(
          "select attempts, last_error from public.deletion_jobs where account_id = $1",
          [id],
        )
      ).rows;
    const deletionCount = async () =>
      (await db.query<{ n: number }>("select count(*)::int as n from public.account_deletions")).rows[0].n;

    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      await db.query("delete from public.deletion_jobs where account_id = any ($1::uuid[])", [created]);
      await dropUsers(db, created);
      await db?.end();
    });

    it("deletes every row of the user in every user table and the Auth user; others are untouched", async () => {
      const me = await newUserWithData("delete-me");
      const other = await newUserWithData("keep-me");
      const before = await rowCounts(db, me.id);
      expect(Object.keys(USER_TABLE_FIXTURES).filter((t) => !(before[t] > 0))).toEqual([]);
      const otherBefore = await rowCounts(db, other.id);

      const { data, error } = await admin().rpc("delete_account", { p_user_id: me.id });
      expect(error).toBeNull();
      expect(data).toBe("deleted");

      const after = await rowCounts(db, me.id);
      expect(after).toEqual(allZero(after));
      expect(await authUser(me.id)).toEqual([]);
      expect(await job(me.id)).toEqual([]);
      const { rows: stamps } = await db.query("select * from public.stamps where user_id = $1", [me.id]);
      expect(stamps).toEqual([]);
      expect(await rowCounts(db, other.id)).toEqual(otherBefore);
      expect(await authUser(other.id)).toHaveLength(1);
    });

    it("counts the deletion without any id: account_deleted with days_since_signup only", async () => {
      const me = await newUserWithData("counted");
      const counted = await deletionCount();
      expect((await admin().rpc("delete_account", { p_user_id: me.id })).data).toBe("deleted");
      expect(await deletionCount()).toBe(counted + 1);
      const { rows } = await db.query(
        "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'account_deletions' order by 1",
      );
      expect(rows.map((r) => r.column_name)).toEqual(["days_since_signup", "deleted_on", "id"]);
      const { rows: last } = await db.query(
        "select days_since_signup from public.account_deletions order by id desc limit 1",
      );
      expect(last).toEqual([{ days_since_signup: 0 }]);
    });

    it("a signed-in user or a signed-out visitor cannot call the deletion functions", async () => {
      const me = await newUserWithData("caller");
      const { client, error: signInError } = await signIn(me);
      expect(signInError).toBeNull();
      for (const client_ of [client, apiClient()]) {
        expect((await client_.rpc("delete_account", { p_user_id: me.id })).error).not.toBeNull();
        expect((await client_.rpc("retry_account_deletions")).error).not.toBeNull();
        expect((await client_.from("deletion_jobs").select("*")).data ?? []).toEqual([]);
      }
      expect(await authUser(me.id)).toHaveLength(1);
    });

    it("a failure part-way keeps nothing of step 2, blocks the account, and the job is retried", async () => {
      const me = await newUserWithData("fails");
      const before = await rowCounts(db, me.id);
      const counted = await deletionCount();
      // Inject a failure: deleting this user's meal logs raises (only for this user, so other tests are unaffected).
      await db.query(`
        create function public.fh_test_block_delete() returns trigger language plpgsql as $f$
        begin
          if old.user_id = '${me.id}' then raise exception 'injected failure'; end if;
          return old;
        end $f$;
        create trigger fh_test_block_delete before delete on public.meal_logs
          for each row execute function public.fh_test_block_delete();`);
      try {
        const { data, error } = await admin().rpc("delete_account", { p_user_id: me.id });
        expect(error).toBeNull();
        expect(data).toBe("failed");

        expect(await rowCounts(db, me.id)).toEqual(before);
        expect(await deletionCount()).toBe(counted);
        expect(await job(me.id)).toEqual([{ attempts: 1, last_error: expect.stringContaining("injected failure") }]);
        const [user] = await authUser(me.id);
        expect(user.banned_until!.getTime()).toBeGreaterThan(Date.now() + 365 * 24 * 3600 * 1000);
        // The account cannot be used meanwhile: signing in is refused.
        expect((await signIn(me)).error).not.toBeNull();

        expect((await admin().rpc("delete_account", { p_user_id: me.id })).data).toBe("failed");
        expect(await job(me.id)).toEqual([{ attempts: 2, last_error: expect.stringContaining("injected failure") }]);
      } finally {
        await db.query("drop trigger fh_test_block_delete on public.meal_logs; drop function public.fh_test_block_delete()");
      }

      const { data, error } = await admin().rpc("retry_account_deletions");
      expect(error).toBeNull();
      expect(data).toEqual(expect.arrayContaining([{ account_id: me.id, outcome: "deleted" }]));
      const after = await rowCounts(db, me.id);
      expect(after).toEqual(allZero(after));
      expect(await authUser(me.id)).toEqual([]);
      expect(await job(me.id)).toEqual([]);
      expect(await deletionCount()).toBe(counted + 1);
    });

    it("an unknown user id deletes nothing", async () => {
      const { data } = await admin().rpc("delete_account", { p_user_id: "00000000-0000-4000-a000-0000000000ff" });
      expect(data).toBe("not_found");
    });
  });
});
