/**
 * AC-09-07: every table holding user data has row level security with owner-only policies for select, insert,
 * update and delete, a `fh:user_data reset=...` comment, and a user_id that cascades from auth.users.
 * User tables are discovered from the catalog, so a new migration is checked without editing this file.
 * Runs against the local Supabase stack (see helpers.ts); skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  connectDb,
  discoverUserTables,
  findRlsViolations,
  hasStack,
  isLocalUrl,
  required,
  USER_TABLE_FIXTURES,
} from "./helpers";

describe("isLocalUrl", () => {
  it.each(["http://127.0.0.1:54321", "postgresql://postgres:postgres@127.0.0.1:54322/postgres"])(
    "accepts %s",
    (url) => expect(isLocalUrl(url)).toBe(true),
  );
  it.each(["postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres", "nonsense"])(
    "refuses %s",
    (url) => expect(isLocalUrl(url)).toBe(false),
  );
});

describe("RLS coverage of user tables", () => {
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

    it("discovers public.profiles as a user table", async () => {
      const tables = (await discoverUserTables(db)).map((t) => t.qualified);
      expect(tables).toContain("public.profiles");
    });

    it("every user table follows the RLS conventions", async () => {
      expect(await findRlsViolations(db)).toEqual([]);
    });

    it("every user table has an isolation-test fixture, and every fixture a table", async () => {
      const tables = (await discoverUserTables(db)).map((t) => t.qualified).sort();
      expect(Object.keys(USER_TABLE_FIXTURES).sort()).toEqual(tables);
    });

    describe("catches broken tables (created in a transaction that is rolled back)", () => {
      async function violationsWith(ddl: string): Promise<string[]> {
        await db.query("begin");
        try {
          await db.query(ddl);
          return await findRlsViolations(db);
        } finally {
          await db.query("rollback");
        }
      }

      it("a user table without RLS, policies, comment or foreign key", async () => {
        const v = await violationsWith("create table public.fh_probe_bare (user_id uuid)");
        const mine = v.filter((m) => m.startsWith("public.fh_probe_bare: "));
        expect(mine).toEqual(
          expect.arrayContaining([
            "public.fh_probe_bare: row level security is not enabled",
            "public.fh_probe_bare: user_id is nullable",
            "public.fh_probe_bare: user_id does not reference auth.users (id) on delete cascade",
            "public.fh_probe_bare: table comment lacks 'fh:user_data reset=delete' or 'fh:user_data reset=keep'",
            "public.fh_probe_bare: expected exactly 1 SELECT policy, found 0",
            "public.fh_probe_bare: expected exactly 1 DELETE policy, found 0",
          ]),
        );
      });

      it("a user table in a schema other than public", async () => {
        const v = await violationsWith(
          "create schema fh_probe_schema; create table fh_probe_schema.notes (user_id uuid)",
        );
        expect(v).toContain("fh_probe_schema.notes: row level security is not enabled");
      });

      it("RLS on, but policies that are too wide or for the wrong role", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_wide (
            user_id uuid not null references auth.users (id) on delete cascade
          );
          comment on table public.fh_probe_wide is 'fh:user_data reset=delete';
          alter table public.fh_probe_wide enable row level security;
          create policy wide_select on public.fh_probe_wide for select to authenticated using (true);
          create policy anon_insert on public.fh_probe_wide for insert to anon
            with check ((select auth.uid()) = user_id);
          create policy no_check_update on public.fh_probe_wide for update to authenticated
            using ((select auth.uid()) = user_id);
          create policy all_cmds on public.fh_probe_wide for all to authenticated
            using ((select auth.uid()) = user_id);
        `);
        const mine = v.filter((m) => m.startsWith("public.fh_probe_wide: "));
        expect(mine).toEqual(
          expect.arrayContaining([
            'public.fh_probe_wide: policy "wide_select" (SELECT): USING is true, expected (select auth.uid()) = user_id',
            'public.fh_probe_wide: policy "anon_insert" (INSERT): applies to {anon}, expected {authenticated}',
            'public.fh_probe_wide: policy "no_check_update" (UPDATE): WITH CHECK is missing, expected (select auth.uid()) = user_id',
            'public.fh_probe_wide: policy "all_cmds" (ALL): use one policy per command, not ALL',
            "public.fh_probe_wide: expected exactly 1 DELETE policy, found 0",
          ]),
        );
        expect(mine.some((m) => m.includes("row level security is not enabled"))).toBe(false);
      });

      it("a correct table produces no messages", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_ok (
            user_id uuid not null references auth.users (id) on delete cascade
          );
          comment on table public.fh_probe_ok is 'Probe. fh:user_data reset=delete';
          alter table public.fh_probe_ok enable row level security;
          create policy s on public.fh_probe_ok for select to authenticated using ((select auth.uid()) = user_id);
          create policy i on public.fh_probe_ok for insert to authenticated with check ((select auth.uid()) = user_id);
          create policy u on public.fh_probe_ok for update to authenticated
            using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
          create policy d on public.fh_probe_ok for delete to authenticated using ((select auth.uid()) = user_id);
        `);
        expect(v.filter((m) => m.startsWith("public.fh_probe_ok: "))).toEqual([]);
      });
    });
  });
});
