/**
 * Start over (issue #105; AC-09-12, AC-06-16): public.start_over() deletes the signed-in user's rows in every
 * `fh:user_data reset=delete` table, keeps the profile row and display name (onboarding back to step 1) and the
 * `reset=keep` history, and leaves every other user alone. User tables come from the catalog, so a table added later
 * is covered: a new `reset=delete` table is emptied, and an untagged or unknown `reset=keep` table makes Start over
 * fail instead of being skipped. Runs against the local Supabase stack; skipped without one unless
 * FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createThrowawayUser,
  dropUsers,
  fillUserTables,
  resetTags,
  rowCounts,
  secretClient,
  signIn,
  type ThrowawayUser,
} from "./account-fixtures";
import { apiClient, connectDb, discoverUserTables, hasStack, required, USER_TABLE_FIXTURES } from "./helpers";

describe("Start over", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let me: ThrowawayUser;
    let other: ThrowawayUser;

    beforeAll(async () => {
      db = await connectDb();
      const admin = secretClient();
      [me, other] = await Promise.all([createThrowawayUser(admin, "start-over"), createThrowawayUser(admin, "other")]);
    });
    afterAll(async () => {
      await dropUsers(db, [me?.id, other?.id].filter(Boolean));
      await db?.end();
    });

    beforeEach(async () => {
      for (const user of [me, other]) {
        for (const t of await discoverUserTables(db)) await db.query(`delete from ${t.qualified} where user_id = $1`, [user.id]);
        await fillUserTables(db, user.id);
        await db.query(
          `update public.profiles
              set display_name = 'Kept name', onboarding_step = 5, onboarding_completed_at = now(),
                  my_taste_badge = true, today_mode = 'eat_out'
            where user_id = $1`,
          [user.id],
        );
      }
    });

    it("every user table has a row for both users before the reset (the fixtures cover every table)", async () => {
      const counts = await rowCounts(db, me.id);
      expect(Object.keys(USER_TABLE_FIXTURES).filter((t) => !(counts[t] > 0))).toEqual([]);
    });

    it("deletes every reset=delete row of the user, keeps the reset=keep rows, and returns days since sign-up", async () => {
      const tags = await resetTags(db);
      const otherBefore = await rowCounts(db, other.id);
      const keptBefore = await rowCounts(db, me.id);

      const { client } = await signIn(me);
      const { data, error } = await client.rpc("start_over");
      expect(error).toBeNull();
      expect(data).toBe(0);

      const after = await rowCounts(db, me.id);
      const deleteTables = Object.keys(tags).filter((t) => tags[t] === "delete");
      expect(deleteTables.length).toBeGreaterThan(10);
      expect(Object.fromEntries(deleteTables.map((t) => [t, after[t]]))).toEqual(
        Object.fromEntries(deleteTables.map((t) => [t, 0])),
      );
      for (const t of Object.keys(tags).filter((x) => tags[x] === "keep")) expect(after[t], t).toBe(keptBefore[t]);
      // AC-06-16: meal logs gone, so no stamps and no counts.
      const { rows: stamps } = await db.query("select * from public.stamps where user_id = $1", [me.id]);
      expect(stamps).toEqual([]);
      // Nobody else's rows changed.
      expect(await rowCounts(db, other.id)).toEqual(otherBefore);
    });

    it("keeps the profile row and display name and sends onboarding back to step 1", async () => {
      const { client } = await signIn(me);
      expect((await client.rpc("start_over")).error).toBeNull();

      const { rows } = await db.query(
        `select display_name, onboarding_step, onboarding_completed_at, my_taste_badge, today_mode
           from public.profiles where user_id = $1`,
        [me.id],
      );
      expect(rows).toEqual([
        {
          display_name: "Kept name",
          onboarding_step: 1,
          onboarding_completed_at: null,
          my_taste_badge: false,
          today_mode: null,
        },
      ]);
      const { rows: theirs } = await db.query(
        "select onboarding_step, today_mode from public.profiles where user_id = $1",
        [other.id],
      );
      expect(theirs).toEqual([{ onboarding_step: 5, today_mode: "eat_out" }]);
    });

    it("refuses a signed-out caller", async () => {
      const { error } = await apiClient().rpc("start_over");
      expect(error).not.toBeNull();
      expect(await rowCounts(db, me.id)).toMatchObject({ "public.user_rules": 1 });
    });

    describe("a user table added later (created in a transaction that is rolled back)", () => {
      async function startOverWith(ddl: string): Promise<{ error: string | null; probeRows: number | null }> {
        await db.query("begin");
        try {
          await db.query(ddl);
          await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: me.id })]);
          await db.query("savepoint before_reset");
          let error: string | null = null;
          try {
            await db.query("select public.start_over()");
          } catch (err) {
            error = err instanceof Error ? err.message : String(err);
            await db.query("rollback to savepoint before_reset");
          }
          const { rows } = await db.query<{ n: number }>(
            "select count(*)::int as n from public.fh_probe_reset where user_id = $1",
            [me.id],
          );
          return { error, probeRows: rows[0].n };
        } finally {
          await db.query("rollback");
        }
      }
      const probe = (comment: string) => `
        create table public.fh_probe_reset (user_id uuid not null references auth.users (id) on delete cascade);
        ${comment ? `comment on table public.fh_probe_reset is '${comment}';` : ""}
        insert into public.fh_probe_reset values ('${me.id}');`;

      it("a reset=delete table is emptied without editing start_over()", async () => {
        expect(await startOverWith(probe("Probe. fh:user_data reset=delete"))).toEqual({ error: null, probeRows: 0 });
      });

      it("an untagged table makes Start over fail instead of being skipped", async () => {
        const result = await startOverWith(probe(""));
        expect(result.error).toMatch(/fh:user_data reset tag: public\.fh_probe_reset/);
        expect(result.probeRows).toBe(1);
      });

      it("an unknown reset=keep table makes Start over fail until start_over() handles it", async () => {
        const result = await startOverWith(probe("Probe. fh:user_data reset=keep"));
        expect(result.error).toMatch(/does not know what to reset in public\.fh_probe_reset/);
      });
    });
  });
});
