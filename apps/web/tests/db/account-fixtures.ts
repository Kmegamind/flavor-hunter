/**
 * Helpers for the Start over and Delete account tests (issues #105, #106): throwaway Auth users, and one sample row
 * per user table for any user. USER_TABLE_FIXTURES is written for the seeded users A and B (their parent rows have
 * fixed ids); fixtureRowsFor() re-keys those rows to another user and fresh parent ids, so the account tests never
 * change A's or B's data.
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";

import { apiClient, TEST_USERS, USER_TABLE_FIXTURES } from "./helpers";

/** A Supabase client with the local stack's secret key (bypasses RLS; local only, see helpers.hasStack). */
export function secretClient(): SupabaseClient {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("SUPABASE_SECRET_KEY is not set (npm run -s db:env)");
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export type ThrowawayUser = { id: string; email: string; password: string };

/** A new confirmed Auth user on the reserved .test domain (its profile row comes from the sign-up trigger). */
export async function createThrowawayUser(admin: SupabaseClient, tag: string): Promise<ThrowawayUser> {
  const email = `${tag}-${randomUUID().slice(0, 8)}@account-reset.flavor-hunter.test`;
  const password = `local-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`creating a test user failed: ${error?.message}`);
  return { id: data.user.id, email, password };
}

/** A Data API client signed in as `user`, or the sign-in error message. */
export async function signIn(user: ThrowawayUser): Promise<{ client: SupabaseClient; error: string | null }> {
  const client = apiClient();
  const { error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
  return { client, error: error?.message ?? null };
}

type FixtureRow = { table: string; row: Record<string, unknown> };

/**
 * One row per user table for `userId`, parents first: USER_TABLE_FIXTURES built for user A, with A's id and A's
 * parent row ids swapped for `userId` and fresh ids.
 */
export function fixtureRowsFor(userId: string): FixtureRow[] {
  const A = TEST_USERS.A.id;
  const out: FixtureRow[] = [];
  for (const [table, fixture] of Object.entries(USER_TABLE_FIXTURES)) {
    const parents = fixture.parents?.(A) ?? [];
    const swaps = new Map<string, string>([[A, userId]]);
    for (const p of parents) if (typeof p.row.id === "string") swaps.set(p.row.id, randomUUID());
    const rekey = <T>(value: T): T => {
      let text = JSON.stringify(value);
      for (const [from, to] of swaps) text = text.split(from).join(to);
      return JSON.parse(text) as T;
    };
    for (const p of parents) out.push({ table: p.table, row: rekey(p.row) });
    out.push({ table, row: rekey(fixture.row(A)) });
  }
  return out;
}

/** Inserts fixtureRowsFor(userId) as the database owner; the profile row is replaced. A row that clashes with one
 * already there (a parent row is also its own table's sample, e.g. the one open swipe batch) is skipped. */
export async function fillUserTables(db: pg.ClientBase, userId: string): Promise<void> {
  await db.query("delete from public.profiles where user_id = $1", [userId]);
  for (const { table, row } of fixtureRowsFor(userId)) {
    const [schema, name] = table.split(".");
    const cols = Object.keys(row);
    try {
      await db.query(
        `insert into ${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(name)}
           (${cols.map((c) => pg.escapeIdentifier(c)).join(", ")})
         values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
        cols.map((c) => row[c]),
      );
    } catch (err) {
      if ((err as { code?: string }).code !== "23505") throw err; // unique_violation: an equal row is there
    }
  }
}

/** Rows of `userId` in every user table (any table outside auth with a user_id column), keyed by table name. */
export async function rowCounts(db: pg.ClientBase, userId: string): Promise<Record<string, number>> {
  const { rows: tables } = await db.query<{ qualified: string }>(
    `select format('%I.%I', n.nspname, c.relname) as qualified
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped
      where c.relkind in ('r', 'p') and n.nspname not in ('auth', 'pg_catalog', 'information_schema')
        and n.nspname not like 'pg\\_%'
      order by 1`,
  );
  const counts: Record<string, number> = {};
  for (const { qualified } of tables) {
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from ${qualified} where user_id = $1`, [
      userId,
    ]);
    counts[qualified] = rows[0].n;
  }
  return counts;
}

/** The reset tag of every table with an `fh:user_data reset=...` comment, keyed by schema.table. */
export async function resetTags(db: pg.ClientBase): Promise<Record<string, "delete" | "keep">> {
  const { rows } = await db.query<{ qualified: string; reset: "delete" | "keep" }>(
    `select format('%I.%I', n.nspname, c.relname) as qualified,
            substring(obj_description(c.oid, 'pg_class') from 'fh:user_data reset=(delete|keep)') as reset
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and obj_description(c.oid, 'pg_class') ~ 'fh:user_data reset=(delete|keep)'`,
  );
  return Object.fromEntries(rows.map((r) => [r.qualified, r.reset]));
}

/** Deletes throwaway Auth users (their rows go with them through the cascade). */
export async function dropUsers(db: pg.ClientBase, ids: string[]): Promise<void> {
  if (ids.length > 0) await db.query("delete from auth.users where id = any ($1::uuid[])", [ids]);
}
