/**
 * Shared helpers for the database tests in tests/db/ (`npm run test:db`), which run against the local Supabase
 * stack (`npm run db:start`), never the real project.
 *
 * Conventions every table holding user data follows (issue #30, AC-09-07):
 * - a `user_id uuid not null references auth.users (id) on delete cascade` column;
 * - row level security enabled, with exactly one policy each for select, insert, update and delete, for the
 *   `authenticated` role, limited to `(select auth.uid()) = user_id`;
 * - a table comment containing `fh:user_data reset=delete` or `fh:user_data reset=keep`: what Start over does
 *   with the table's rows (delete them, or keep the row and reset its fields in the Start over function).
 *
 * User tables are discovered from the catalog (every table with a `user_id` column outside the schemas Supabase
 * manages), so a new table is checked without editing these tests. The isolation test also needs one sample row
 * per table: add it to USER_TABLE_FIXTURES below (the coverage test fails until you do).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";

// Must match supabase/seed.sql. Local-only test accounts on the reserved .test domain.
export const TEST_USERS = {
  A: {
    id: "00000000-0000-4000-a000-00000000000a",
    email: "user-a@flavor-hunter.test",
    password: "local-test-user-a",
  },
  B: {
    id: "00000000-0000-4000-a000-00000000000b",
    email: "user-b@flavor-hunter.test",
    password: "local-test-user-b",
  },
} as const;
export type TestUser = keyof typeof TEST_USERS;

/**
 * The local stack's Postgres (port from supabase/config.jsonc, the stack's built-in local password: the same on
 * every machine, not a secret). FH_SUPABASE_DB_URL overrides it; it must still be a local address.
 */
export const LOCAL_STACK_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/** Schemas whose tables the Data API serves (supabase/config.jsonc `api.schemas`). */
export const API_SCHEMAS = ["public"];

/** Schemas owned by Supabase or Postgres; their tables are not ours (auth.sessions has a user_id, for example). */
export const MANAGED_SCHEMAS = [
  "auth",
  "storage",
  "realtime",
  "_realtime",
  "supabase_functions",
  "supabase_migrations",
  "extensions",
  "graphql",
  "graphql_public",
  "vault",
  "pgsodium",
  "pgsodium_masks",
  "pgbouncer",
  "net",
  "cron",
  "_analytics",
  "information_schema",
];

export const POLICY_COMMANDS = ["SELECT", "INSERT", "UPDATE", "DELETE"] as const;

/**
 * User tables that, by a named criterion, have no policy and no `authenticated` privilege for some commands. Every
 * other user table needs all four policies. Keyed by schema.table; the commands listed must have exactly 0 policies
 * and `authenticated` must hold neither the table privilege nor (for UPDATE) any column privilege for them.
 */
export const RLS_EXCEPTIONS: Readonly<
  Record<string, { readonly noUserCommands: readonly (typeof POLICY_COMMANDS)[number][]; readonly reason: string }>
> = {
  "public.ai_calls": {
    noUserCommands: ["UPDATE", "DELETE"],
    reason:
      "AC-08-28: a signed-in user cannot delete or update their own ai_calls rows (that would reset the rate limits); " +
      "only the server inserts them and delete_account removes them",
  },
};

export const USER_DATA_COMMENT = /\bfh:user_data reset=(delete|keep)\b/;

/** True only for this machine; guards against running these tests against a real project by mistake. */
export function isLocalUrl(value: string): boolean {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname);
  } catch {
    return false;
  }
}

export const dbUrl = process.env.FH_SUPABASE_DB_URL || LOCAL_STACK_DB_URL;
const hasApiEnv =
  !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
/** The stack is configured: API env vars set, and both the API and the database are local. */
export const hasStack =
  hasApiEnv && isLocalUrl(process.env.NEXT_PUBLIC_SUPABASE_URL!) && isLocalUrl(dbUrl);
/** CI sets FH_REQUIRE_SUPABASE_TESTS=1: a missing stack is then a failure, not a skip. */
export const required = process.env.FH_REQUIRE_SUPABASE_TESTS === "1";

/** A direct Postgres connection as the `postgres` role (bypasses RLS): for catalog checks, setup and cleanup. */
export async function connectDb(): Promise<pg.Client> {
  if (!isLocalUrl(dbUrl)) throw new Error("refusing to connect to a non-local database");
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  return client;
}

/** A Data API client with the publishable key: signed out (anon) until signIn is called. */
export function apiClient(): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

/** A Data API client signed in as test user A or B; its requests run as `authenticated` with that user's id. */
export async function signedInClient(user: TestUser): Promise<SupabaseClient> {
  const client = apiClient();
  const { email, password } = TEST_USERS[user];
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign-in as user ${user} failed: ${error.message}`);
  return client;
}

export interface UserTable {
  schema: string;
  name: string;
  /** schema.name */
  qualified: string;
}

/** Every ordinary or partitioned table with a `user_id` column outside the managed schemas, sorted. */
export async function discoverUserTables(db: pg.ClientBase): Promise<UserTable[]> {
  const { rows } = await db.query<{ schema: string; name: string }>(
    `select n.nspname as schema, c.relname as name
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped
      where c.relkind in ('r', 'p')
        and n.nspname <> all ($1::text[])
        and n.nspname not like 'pg\\_%'
      order by 1, 2`,
    [MANAGED_SCHEMAS],
  );
  return rows.map((r) => ({ ...r, qualified: `${r.schema}.${r.name}` }));
}

/** `(select auth.uid()) = user_id` or `auth.uid() = user_id`, as pg_policies prints them, spaces removed. */
const OWNER_EXPRESSIONS = new Set(["((selectauth.uid()asuid)=user_id)", "(auth.uid()=user_id)"]);

function isOwnerExpression(expr: string | null): boolean {
  return expr !== null && OWNER_EXPRESSIONS.has(expr.replace(/\s+/g, "").toLowerCase());
}

/**
 * Every way the user tables break the conventions above, one message per problem ("schema.table: ..."). Empty
 * means every user table is covered. Reads the catalog through `db`, so a caller can test it inside a
 * transaction it rolls back.
 */
export async function findRlsViolations(db: pg.ClientBase): Promise<string[]> {
  const tables = await discoverUserTables(db);
  const problems: string[] = [];
  for (const t of tables) {
    const p = (msg: string) => problems.push(`${t.qualified}: ${msg}`);
    const {
      rows: [info],
    } = await db.query<{
      rls: boolean;
      comment: string | null;
      user_id_type: string;
      user_id_not_null: boolean;
      cascade_fk: boolean;
    }>(
      `select c.relrowsecurity as rls,
              obj_description(c.oid, 'pg_class') as comment,
              format_type(a.atttypid, a.atttypmod) as user_id_type,
              a.attnotnull as user_id_not_null,
              exists (
                select 1 from pg_constraint k
                 where k.conrelid = c.oid and k.contype = 'f' and k.conkey = array[a.attnum]
                   and k.confrelid = 'auth.users'::regclass and k.confdeltype = 'c'
                   and k.confkey = array[(select attnum from pg_attribute
                                           where attrelid = 'auth.users'::regclass and attname = 'id')]
              ) as cascade_fk
         from pg_class c
         join pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id'
        where c.oid = format('%I.%I', $1::text, $2::text)::regclass`,
      [t.schema, t.name],
    );
    if (!info.rls) p("row level security is not enabled");
    if (info.user_id_type !== "uuid") p(`user_id is ${info.user_id_type}, not uuid`);
    if (!info.user_id_not_null) p("user_id is nullable");
    if (!info.cascade_fk) p("user_id does not reference auth.users (id) on delete cascade");
    if (!USER_DATA_COMMENT.test(info.comment ?? "")) {
      p("table comment lacks 'fh:user_data reset=delete' or 'fh:user_data reset=keep'");
    }

    const { rows: policies } = await db.query<{
      policyname: string;
      permissive: string;
      roles: string[];
      cmd: string;
      qual: string | null;
      with_check: string | null;
    }>(
      `select policyname, permissive, roles::text[] as roles, cmd, qual, with_check
         from pg_policies where schemaname = $1 and tablename = $2 order by policyname`,
      [t.schema, t.name],
    );
    const noUser: readonly string[] = RLS_EXCEPTIONS[t.qualified]?.noUserCommands ?? [];
    for (const cmd of POLICY_COMMANDS) {
      const n = policies.filter((pol) => pol.cmd === cmd).length;
      const want = noUser.includes(cmd) ? 0 : 1;
      if (n !== want) p(`expected exactly ${want} ${cmd} policy, found ${n}`);
    }
    for (const cmd of noUser) {
      const {
        rows: [priv],
      } = await db.query<{ tbl: boolean; col: boolean }>(
        `select has_table_privilege('authenticated', $1::regclass, $2) as tbl,
                ($2 = 'UPDATE' and has_any_column_privilege('authenticated', $1::regclass, 'UPDATE')) as col`,
        [t.qualified, cmd],
      );
      if (priv.tbl || priv.col) p(`authenticated has ${cmd}; expected none (RLS_EXCEPTIONS)`);
    }
    for (const pol of policies) {
      const where = `policy "${pol.policyname}" (${pol.cmd})`;
      if (!(POLICY_COMMANDS as readonly string[]).includes(pol.cmd)) {
        p(`${where}: use one policy per command, not ${pol.cmd}`);
        continue;
      }
      if (pol.permissive !== "PERMISSIVE") p(`${where}: is ${pol.permissive}, expected PERMISSIVE`);
      if (pol.roles.length !== 1 || pol.roles[0] !== "authenticated") {
        p(`${where}: applies to {${pol.roles.join(",")}}, expected {authenticated}`);
      }
      const needsUsing = pol.cmd !== "INSERT";
      const needsCheck = pol.cmd === "INSERT" || pol.cmd === "UPDATE";
      if (needsUsing && !isOwnerExpression(pol.qual)) {
        p(`${where}: USING is ${pol.qual ?? "missing"}, expected (select auth.uid()) = user_id`);
      }
      if (needsCheck && !isOwnerExpression(pol.with_check)) {
        p(`${where}: WITH CHECK is ${pol.with_check ?? "missing"}, expected (select auth.uid()) = user_id`);
      }
    }
  }
  return problems;
}

export interface UserTableFixture {
  /** A valid row owned by userId; must include user_id. */
  row: (userId: string) => Record<string, unknown>;
  /** A change another user will try to make to this row; must differ from row(). */
  patch: Record<string, unknown>;
  /**
   * Rows that must exist before row(userId) can be inserted (the parent a child row points at), in insert order.
   * The isolation test deletes the user's rows in each parent table first (children go with them), then inserts these.
   */
  parents?: (userId: string) => { table: string; row: Record<string, unknown> }[];
}

/** Fixed ids for the parent rows that child-table fixtures point at, one set per test user. */
const PARENT_IDS: Record<string, { mealLog: string; todaySession: string; swipeBatch: string }> = {
  [TEST_USERS.A.id]: {
    mealLog: "00000000-0000-4000-d033-00000000001a",
    todaySession: "00000000-0000-4000-d033-00000000002a",
    swipeBatch: "00000000-0000-4000-d033-00000000003a",
  },
  [TEST_USERS.B.id]: {
    mealLog: "00000000-0000-4000-d033-00000000001b",
    todaySession: "00000000-0000-4000-d033-00000000002b",
    swipeBatch: "00000000-0000-4000-d033-00000000003b",
  },
};
const FIXTURE_DISH = "EA-JP-044/ref";
const FIXTURE_OTHER_DISH = "EA-CN-001/ref";

/** One sample row per user table, keyed by schema.table. Every discovered user table needs an entry. */
export const USER_TABLE_FIXTURES: Record<string, UserTableFixture> = {
  "public.ai_calls": {
    row: (userId) => ({
      user_id: userId,
      kind: "reasons",
      outcome: "ok",
      latency_ms: 1200,
      model: "deepseek-flash",
      tokens_in: 120,
      tokens_out: 30,
    }),
    patch: { outcome: "timeout", latency_ms: 8000 },
  },
  "public.app_events": {
    row: (userId) => ({
      user_id: userId,
      event_name: "isolation_test",
      props: { n: 1 },
      session_id: "00000000-0000-4000-c000-000000000031",
      app_version: "0.0.0-test",
    }),
    patch: { event_name: "changed_by_another_user", props: { n: 2 } },
  },
  "public.feedback": {
    parents: (userId) => [
      {
        table: "public.meal_logs",
        row: { id: PARENT_IDS[userId].mealLog, user_id: userId, dish_id: FIXTURE_DISH, source: "today" },
      },
    ],
    // Issue #247: answers on the shared scale with a version id (AC-04-16, AC-12-02).
    row: (userId) => ({
      user_id: userId,
      meal_log_id: PARENT_IDS[userId].mealLog,
      version_id: FIXTURE_DISH,
      answer: "would_order",
    }),
    patch: { answer: "wouldnt_order", reasons: ["too_spicy"] },
  },
  "public.meal_logs": {
    row: (userId) => ({ user_id: userId, dish_id: FIXTURE_DISH, source: "today" }),
    patch: { feedback_state: "shown" },
  },
  "public.custom_dishes": {
    row: (userId) => ({
      user_id: userId,
      name: "Isolation test dish",
      flavour_grammar: { base: [], body: [], accent: [] },
      flavour: { sweet: 0.5 },
    }),
    patch: { name: "Changed by another user" },
  },
  "public.profiles": {
    row: (userId) => ({ user_id: userId, display_name: "Isolation test", onboarding_step: 1 }),
    patch: { display_name: "Changed by another user", onboarding_step: 2 },
  },
  "public.swaps": {
    parents: (userId) => [
      {
        table: "public.today_sessions",
        row: { id: PARENT_IDS[userId].todaySession, user_id: userId, hunger: "hungry", mode: "cook" },
      },
    ],
    row: (userId) => ({
      user_id: userId,
      session_id: PARENT_IDS[userId].todaySession,
      slot: 1,
      from_dish_id: FIXTURE_DISH,
      kind: "milder",
      to_dish_id: FIXTURE_OTHER_DISH,
    }),
    patch: { reverted_at: "2026-12-18T12:00:00+00:00" },
  },
  "public.swipe_actions": {
    parents: (userId) => [
      {
        table: "public.swipe_batches",
        row: { id: PARENT_IDS[userId].swipeBatch, user_id: userId, dish_ids: [FIXTURE_DISH, FIXTURE_OTHER_DISH] },
      },
    ],
    row: (userId) => ({
      user_id: userId,
      batch_id: PARENT_IDS[userId].swipeBatch,
      position: 1,
      dish_id: FIXTURE_DISH,
      // Issue #247: the shared answer scale with a version id and reason chips (AC-03-31, AC-03-34, AC-12-02).
      version_id: FIXTURE_DISH,
      action: "wouldnt_order",
      reasons: ["too_sweet"],
      input: "button",
    }),
    patch: { undone_at: "2026-12-18T12:00:00+00:00" },
  },
  "public.swipe_batches": {
    row: (userId) => ({ user_id: userId, dish_ids: [FIXTURE_DISH, FIXTURE_OTHER_DISH] }),
    patch: { completed_at: "2026-12-18T12:00:00+00:00" },
  },
  "public.today_sessions": {
    // picks keeps its default (an empty JSON array): the pg driver would send a JS array as a Postgres array.
    row: (userId) => ({ user_id: userId, hunger: "hungry", mode: "cook" }),
    patch: { mode: "eat_out" },
  },
  "public.taste_profile_snapshots": {
    row: (userId) => ({
      user_id: userId,
      engine_version: "isolation-test",
      trigger: "onboarding",
      snapshot: { n: 1 },
    }),
    patch: { trigger: "refresh", snapshot: { n: 2 } },
  },
  "public.user_favourites": {
    row: (userId) => ({ user_id: userId, position: 1, dish_id: "EA-JP-044/ref" }),
    patch: { dish_id: "EA-CN-112/ref" },
  },
  "public.user_heat": {
    row: (userId) => ({ user_id: userId, level: 2, numbing: 1 }),
    patch: { level: 3, numbing: 0 },
  },
  "public.user_homes": {
    row: (userId) => ({ user_id: userId, place_code: "JP", position: 1 }),
    patch: { place_code: "KR" },
  },
  "public.user_rules": {
    row: (userId) => ({ user_id: userId, vegan: true }),
    patch: { vegan: false, peanut_free: true },
  },
  // Signals are append-only for the app: authenticated may update undone_at alone, so the patch is an undo.
  "public.user_signals": {
    // Issue #247: answer kinds with a version id and a reason chip (04 data dependencies, AC-12-02).
    row: (userId) => ({
      user_id: userId,
      kind: "wouldnt_order",
      dish_id: "EA-JP-044/ref",
      version_id: "EA-JP-044/ref",
      chip: "too_spicy",
      source: "card",
    }),
    patch: { undone_at: "2099-01-01T00:00:00Z" },
  },
  "public.user_skip_terms": {
    row: (userId) => ({ user_id: userId, term: "cilantro" }),
    patch: { term: "coriander" },
  },
  // Issue #282: "Not the version I know" picks (version_choice, AC-12-05, AC-12-24); Undo sets undone_at (AC-02-36).
  "public.user_version_choices": {
    row: (userId) => ({ user_id: userId, concept_id: "EA-JP-044", version_id: FIXTURE_DISH }),
    patch: { undone_at: "2026-12-25T12:00:00.000Z" },
  },
  // Issue #76: per-user AI cache (reasons, recipes).
  "public.ai_user_cache": {
    row: (userId) => ({
      user_id: userId,
      kind: "reasons",
      key_hash: "a".repeat(64),
      model: "deepseek-flash",
      output: { reasons: [] },
      expires_at: "2099-01-01T00:00:00Z",
    }),
    patch: { output: { reasons: ["Planted by another user."] } },
  },
  // Issue #83: "Report this reason" (AC-08-14).
  "public.reason_reports": {
    row: (userId) => ({ user_id: userId, dish_id: FIXTURE_DISH, text: "Crisp and bright. We're still learning your taste." }),
    patch: { text: "Changed by another user" },
  },
  // Issue #101: Recipe screen ticks and servings per dish per day (AC-08-18, AC-08-19).
  "public.recipe_state": {
    row: (userId) => ({ user_id: userId, dish_id: FIXTURE_DISH, day: "2026-12-20", servings: 2, ticks: ["i:0", "s:1"] }),
    patch: { servings: 4 },
  },
  // Issue #247: the My dishes lists (AC-05-17, AC-05-30): Liked (crave = ★), Want to eat, Not for me.
  "public.user_dish_lists": {
    row: (userId) => ({
      user_id: userId,
      list: "want_to_eat",
      dish_id: FIXTURE_DISH,
      version_id: FIXTURE_DISH,
      crave: false,
      source: "swipe",
    }),
    patch: { list: "liked", crave: true },
  },
  // Issue #247: taste-profile tags hidden with "Not right" (AC-05-28, AC-12-20).
  "public.user_hidden_tags": {
    row: (userId) => ({ user_id: userId, tag_id: "slot:broth_noodle" }),
    patch: { undone_at: "2099-01-01T00:00:00Z" },
  },
  // Issue #247: a saved recipe tweak, "My version" (AC-08-26).
  "public.my_versions": {
    row: (userId) => ({
      user_id: userId,
      version_id: FIXTURE_DISH,
      adjustments: { less_chili: true },
      recipe: { steps: ["Boil the noodles."] },
    }),
    patch: { recipe: { steps: ["Changed by another user."] } },
  },
};

/** Insert a row as the `postgres` role (bypasses RLS). */
export async function insertAsOwner(
  db: pg.ClientBase,
  table: UserTable,
  row: Record<string, unknown>,
): Promise<void> {
  const cols = Object.keys(row);
  await db.query(
    `insert into ${pg.escapeIdentifier(table.schema)}.${pg.escapeIdentifier(table.name)}
       (${cols.map((c) => pg.escapeIdentifier(c)).join(", ")})
     values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
    cols.map((c) => row[c]),
  );
}

/** Every row of `userId` in `table`, as JSON objects sorted by their text form (bypasses RLS). */
export async function rowsOf(db: pg.ClientBase, table: UserTable, userId: string): Promise<unknown[]> {
  const { rows } = await db.query<{ row: unknown }>(
    `select to_jsonb(t) as row
       from ${pg.escapeIdentifier(table.schema)}.${pg.escapeIdentifier(table.name)} t
      where user_id = $1
      order by to_jsonb(t)::text`,
    [userId],
  );
  return rows.map((r) => r.row);
}

/** Delete the rows of the given test users (default: A and B) from `table` (bypasses RLS). */
export async function deleteTestUserRows(
  db: pg.ClientBase,
  table: UserTable,
  userIds: string[] = [TEST_USERS.A.id, TEST_USERS.B.id],
): Promise<void> {
  await db.query(
    `delete from ${pg.escapeIdentifier(table.schema)}.${pg.escapeIdentifier(table.name)}
      where user_id = any ($1::uuid[])`,
    [userIds],
  );
}

/**
 * Makes sure `public.places` has a row for each code (a minimal test row where one is missing) and returns a cleanup
 * that removes only the rows it added. Homes are saved through `public.save_homes`, which refuses a code the places
 * table lacks (docs/features/05-my-taste.md AC-05-39), so a test that saves homes needs its codes there.
 */
export async function ensureTestPlaces(db: pg.ClientBase, codes: readonly string[]): Promise<() => Promise<void>> {
  const { rows } = await db.query<{ iso2: string }>("select iso2 from public.places where iso2 = any ($1::text[])", [
    [...codes],
  ]);
  const present = new Set(rows.map((r) => r.iso2));
  const added = [...new Set(codes)].filter((c) => !present.has(c));
  for (const iso2 of added) {
    await insertAsOwner(db, { schema: "public", name: "places", qualified: "public.places" }, {
      iso2,
      display_name: `Test place ${iso2}`,
      display_name_source: "place_overrides",
      flag_emoji: null,
      cuisine_region: "Test Region",
      alt_names: [],
      n_catalog_dishes: 0,
      n_catalog_mains: 0,
      n_wc_dishes: 0,
      n_wd_items: 0,
    });
  }
  return async () => {
    if (added.length > 0) await db.query("delete from public.places where iso2 = any ($1::text[])", [added]);
  };
}
