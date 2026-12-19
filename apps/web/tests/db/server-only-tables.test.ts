/**
 * Issue #76: server-only tables. A table whose comment contains `fh:server_only` holds no user data and is read and
 * written only by the server with the secret key (service_role); signed-in and signed-out clients get nothing.
 * Rules, checked for every such table in the API schemas:
 *   1. no user_id column (per-user data belongs in a user table, checked by rls-coverage.test.ts)
 *   2. row level security enabled, with no policies at all
 *   3. no privilege of any kind for anon or authenticated
 * catalog-readonly.test.ts accepts `fh:server_only` as the third kind of API table (besides user and catalog).
 * Runs against the local Supabase stack (see helpers.ts); skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_SCHEMAS, connectDb, hasStack, required } from "./helpers";

const SERVER_ONLY_COMMENT = /\bfh:server_only\b/;

async function findServerOnlyViolations(db: pg.ClientBase): Promise<{ tables: string[]; problems: string[] }> {
  const { rows: tables } = await db.query<{
    qualified: string;
    rls: boolean;
    comment: string | null;
    has_user_id: boolean;
  }>(
    `select n.nspname || '.' || c.relname as qualified, c.relrowsecurity as rls,
            obj_description(c.oid, 'pg_class') as comment,
            exists (select 1 from pg_attribute a
                     where a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped) as has_user_id
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname = any ($1::text[])
      order by 1`,
    [API_SCHEMAS],
  );
  const problems: string[] = [];
  const found: string[] = [];
  for (const t of tables.filter((x) => SERVER_ONLY_COMMENT.test(x.comment ?? ""))) {
    found.push(t.qualified);
    const p = (msg: string) => problems.push(`${t.qualified}: ${msg}`);
    if (t.has_user_id) p("a server-only table must not hold user data (user_id column)");
    if (!t.rls) p("row level security is not enabled");
    const { rows: policies } = await db.query<{ policyname: string }>(
      `select policyname from pg_policies where schemaname || '.' || tablename = $1 order by 1`,
      [t.qualified],
    );
    for (const pol of policies) p(`policy "${pol.policyname}": server-only tables have no policies`);
    const { rows: grants } = await db.query<{ role: string; privilege: string }>(
      `select r.role, pr.privilege
         from unnest(array['anon', 'authenticated']) as r(role)
         cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'])
              as pr(privilege)
        where has_table_privilege(r.role, $1::regclass, pr.privilege)
        order by 1, 2`,
      [t.qualified],
    );
    for (const g of grants) p(`${g.role} has ${g.privilege}, expected nothing`);
  }
  return { tables: found, problems };
}

describe("server-only tables (fh:server_only)", () => {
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

    it("finds the shared AI cache and every server-only table follows the rules", async () => {
      const { tables, problems } = await findServerOnlyViolations(db);
      expect(tables).toContain("public.ai_cache");
      expect(problems).toEqual([]);
    });

    it("catches a broken server-only table (created in a transaction that is rolled back)", async () => {
      await db.query("begin");
      try {
        await db.query(`
          create table public.fh_probe_server_only (id int, user_id uuid);
          comment on table public.fh_probe_server_only is 'Probe. fh:server_only';
          create policy open_read on public.fh_probe_server_only for select to authenticated using (true);
          grant select on public.fh_probe_server_only to authenticated;
        `);
        const { problems } = await findServerOnlyViolations(db);
        expect(problems.filter((m) => m.startsWith("public.fh_probe_server_only: "))).toEqual(
          expect.arrayContaining([
            "public.fh_probe_server_only: a server-only table must not hold user data (user_id column)",
            "public.fh_probe_server_only: row level security is not enabled",
            'public.fh_probe_server_only: policy "open_read": server-only tables have no policies',
            "public.fh_probe_server_only: authenticated has SELECT, expected nothing",
          ]),
        );
      } finally {
        await db.query("rollback");
      }
    });
  });
});
