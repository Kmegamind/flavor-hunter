/**
 * AC-09-07: every table holding user data has row level security with owner-only policies for select, insert,
 * update and delete, a `fh:user_data reset=...` comment, and a user_id that cascades from auth.users.
 * User tables are discovered from the catalog, so a new migration is checked without editing this file.
 * One exception (AC-08-28): public.ai_calls has no update or delete policy and no update or delete grant for
 * `authenticated` (RLS_EXCEPTIONS in helpers.ts); every other user table keeps all four policies.
 *
 * Study tables (issue #77, comment `fh:study`) hold rating-study rows of raters without an app account. They are
 * server-only: row level security on, no policies, no privileges for anon or authenticated (only the service role
 * on the server reads and writes them), and no user_id column. findStudyViolations checks exactly that.
 * Runs against the local Supabase stack (see helpers.ts); skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  connectDb,
  MANAGED_SCHEMAS,
  discoverUserTables,
  findRlsViolations,
  hasStack,
  isLocalUrl,
  required,
  RLS_EXCEPTIONS,
  USER_TABLE_FIXTURES,
} from "./helpers";

const STUDY_COMMENT = /\bfh:study\b/;
const CLIENT_ROLES = ["anon", "authenticated"] as const;
const TABLE_PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"] as const;

/** Every ordinary or partitioned table outside the managed schemas whose comment contains `fh:study`, sorted. */
async function discoverStudyTables(db: pg.ClientBase): Promise<string[]> {
  const { rows } = await db.query<{ qualified: string }>(
    `select n.nspname || '.' || c.relname as qualified
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p')
        and n.nspname <> all ($1::text[]) and n.nspname not like 'pg\\_%'
        and obj_description(c.oid, 'pg_class') ~ '\\mfh:study\\M'
      order by 1`,
    [MANAGED_SCHEMAS],
  );
  return rows.map((r) => r.qualified);
}

/**
 * Every way the study tables break the server-only rules, one message per problem ("schema.table: ..."). Empty
 * means every `fh:study` table is closed to the browser roles. Reads the catalog through `db`, so a caller can test
 * it inside a transaction it rolls back.
 */
async function findStudyViolations(db: pg.ClientBase): Promise<string[]> {
  const problems: string[] = [];
  for (const qualified of await discoverStudyTables(db)) {
    const p = (msg: string) => problems.push(`${qualified}: ${msg}`);
    const {
      rows: [info],
    } = await db.query<{ rls: boolean; has_user_id: boolean }>(
      `select c.relrowsecurity as rls,
              exists (select 1 from pg_attribute a
                       where a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped) as has_user_id
         from pg_class c where c.oid = $1::regclass`,
      [qualified],
    );
    if (!info.rls) p("row level security is not enabled");
    if (info.has_user_id) p("a study table must not point at an app account (user_id column)");

    const { rows: policies } = await db.query<{ policyname: string; cmd: string }>(
      `select policyname, cmd from pg_policies where schemaname || '.' || tablename = $1 order by policyname`,
      [qualified],
    );
    for (const pol of policies) p(`policy "${pol.policyname}" (${pol.cmd}): study tables have no policies`);

    for (const role of CLIENT_ROLES) {
      const { rows } = await db.query<{ privilege: string }>(
        `select pr.privilege from unnest($3::text[]) as pr(privilege)
          where has_table_privilege($1, $2::regclass, pr.privilege) order by 1`,
        [role, qualified, TABLE_PRIVILEGES],
      );
      if (rows.length > 0) p(`${role} has ${rows.map((r) => r.privilege).join(", ")}; expected no privileges`);
      const {
        rows: [col],
      } = await db.query<{ any: boolean }>(
        `select has_any_column_privilege($1, $2::regclass, 'SELECT')
             or has_any_column_privilege($1, $2::regclass, 'INSERT')
             or has_any_column_privilege($1, $2::regclass, 'UPDATE') as any`,
        [role, qualified],
      );
      if (rows.length === 0 && col.any) p(`${role} has column privileges; expected none`);
    }
  }
  return problems;
}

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

    it("names public.ai_calls as its one exception: no update or delete for users (AC-08-28)", () => {
      expect(Object.keys(RLS_EXCEPTIONS)).toEqual(["public.ai_calls"]);
      expect([...RLS_EXCEPTIONS["public.ai_calls"].noUserCommands].sort()).toEqual(["DELETE", "UPDATE"]);
      expect(RLS_EXCEPTIONS["public.ai_calls"].reason).toMatch(/AC-08-28/);
    });

    it("public.ai_calls has select and insert policies only, and no update or delete grant (AC-08-28)", async () => {
      const v = await findRlsViolations(db);
      expect(v.filter((m) => m.startsWith("public.ai_calls: "))).toEqual([]);
      const { rows } = await db.query<{ cmd: string }>(
        "select cmd from pg_policies where schemaname = 'public' and tablename = 'ai_calls' order by cmd",
      );
      expect(rows.map((r) => r.cmd)).toEqual(["INSERT", "SELECT"]);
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

      it("public.ai_calls given back a delete policy, an update policy or the grants (AC-08-28)", async () => {
        const v = await violationsWith(`
          create policy fh_probe_delete on public.ai_calls for delete to authenticated
            using ((select auth.uid()) = user_id);
          create policy fh_probe_update on public.ai_calls for update to authenticated
            using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
          grant update, delete on public.ai_calls to authenticated;
        `);
        expect(v.filter((m) => m.startsWith("public.ai_calls: "))).toEqual(
          expect.arrayContaining([
            "public.ai_calls: expected exactly 0 UPDATE policy, found 1",
            "public.ai_calls: expected exactly 0 DELETE policy, found 1",
            "public.ai_calls: authenticated has UPDATE; expected none (RLS_EXCEPTIONS)",
            "public.ai_calls: authenticated has DELETE; expected none (RLS_EXCEPTIONS)",
          ]),
        );
      });

      it("the exception is for ai_calls only: another table without a delete policy is still caught", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_nodelete (
            user_id uuid not null references auth.users (id) on delete cascade
          );
          comment on table public.fh_probe_nodelete is 'Probe. fh:user_data reset=keep';
          alter table public.fh_probe_nodelete enable row level security;
          create policy s on public.fh_probe_nodelete for select to authenticated using ((select auth.uid()) = user_id);
          create policy i on public.fh_probe_nodelete for insert to authenticated
            with check ((select auth.uid()) = user_id);
        `);
        expect(v.filter((m) => m.startsWith("public.fh_probe_nodelete: "))).toEqual([
          "public.fh_probe_nodelete: expected exactly 1 UPDATE policy, found 0",
          "public.fh_probe_nodelete: expected exactly 1 DELETE policy, found 0",
        ]);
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

describe("study tables are server-only (fh:study)", () => {
  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      await db?.end();
    });

    it("discovers the rating-study tables", async () => {
      expect(await discoverStudyTables(db)).toEqual(
        expect.arrayContaining([
          "public.study_annotation_dishes",
          "public.study_annotations",
          "public.study_band_rank_answers",
          "public.study_band_rank_dimensions",
          "public.study_band_rank_dishes",
          "public.study_events",
          "public.study_participants",
          "public.study_ratings",
        ]),
      );
    });

    it("every study table has RLS on, no policies, no client privileges and no user_id", async () => {
      expect(await findStudyViolations(db)).toEqual([]);
    });

    it("comments the study tables with fh:study", async () => {
      const { rows } = await db.query<{ comment: string | null }>(
        "select obj_description('public.study_participants'::regclass, 'pg_class') as comment",
      );
      expect(rows[0].comment).toMatch(STUDY_COMMENT);
    });

    describe("catches broken tables (created in a transaction that is rolled back)", () => {
      async function violationsWith(ddl: string): Promise<string[]> {
        await db.query("begin");
        try {
          await db.query(ddl);
          return await findStudyViolations(db);
        } finally {
          await db.query("rollback");
        }
      }
      const mine = (v: string[], table: string) => v.filter((m) => m.startsWith(`public.${table}: `));

      it("a study table with RLS off, a policy, client grants and a user_id", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_study (id int, user_id uuid);
          comment on table public.fh_probe_study is 'fh:study';
          create policy anon_read on public.fh_probe_study for select to anon using (true);
          grant select, insert on public.fh_probe_study to anon;
          grant select on public.fh_probe_study to authenticated;
        `);
        expect(mine(v, "fh_probe_study")).toEqual(
          expect.arrayContaining([
            "public.fh_probe_study: row level security is not enabled",
            "public.fh_probe_study: a study table must not point at an app account (user_id column)",
            'public.fh_probe_study: policy "anon_read" (SELECT): study tables have no policies',
            expect.stringMatching(/^public\.fh_probe_study: anon has .*INSERT.*SELECT.*; expected no privileges$/),
            expect.stringMatching(/^public\.fh_probe_study: authenticated has .*SELECT.*; expected no privileges$/),
          ]),
        );
      });

      it("a column grant to a client role", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_study_col (id int);
          comment on table public.fh_probe_study_col is 'fh:study';
          alter table public.fh_probe_study_col enable row level security;
          revoke all on public.fh_probe_study_col from anon, authenticated;
          grant select (id) on public.fh_probe_study_col to authenticated;
        `);
        expect(mine(v, "fh_probe_study_col")).toEqual([
          "public.fh_probe_study_col: authenticated has column privileges; expected none",
        ]);
      });

      it("a correct study table produces no messages", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_study_ok (id int);
          comment on table public.fh_probe_study_ok is 'Probe. fh:study';
          alter table public.fh_probe_study_ok enable row level security;
          revoke all on public.fh_probe_study_ok from anon, authenticated;
        `);
        expect(mine(v, "fh_probe_study_ok")).toEqual([]);
      });
    });
  });
});
