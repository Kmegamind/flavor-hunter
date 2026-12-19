/**
 * Issue #27: the app catalog tables (supabase/migrations/20261218140000_app_catalog_tables.sql) are read-only for
 * signed-in users and closed to signed-out visitors; only the pipeline (the table owner) writes them.
 *
 * Catalog tables hold no user data, so rls-coverage.test.ts (which finds user tables by their user_id column) does
 * not check them. This file does, with the catalog-table rules from the migration header:
 *   1. a table comment containing `fh:catalog`
 *   2. row level security enabled, with exactly one policy: SELECT, to authenticated, USING (true)
 *   3. privileges: SELECT for authenticated (and service_role) only; anon none
 * and one rule that closes the gap between them: every table in an API schema is a user table (user_id), a
 * catalog table (fh:catalog) or a server-only study table (fh:study, checked in rls-coverage.test.ts), so a new
 * public table cannot skip every check.
 * Then, through the Data API: a signed-in user can select every catalog table but not insert, update or delete.
 * Runs against the local Supabase stack (see helpers.ts); skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  API_SCHEMAS,
  apiClient,
  connectDb,
  hasStack,
  insertAsOwner,
  required,
  signedInClient,
  type UserTable,
} from "./helpers";

const CATALOG_COMMENT = /\bfh:catalog\b/;
/** Server-only tables (no user data, no client access; issue #76): checked by server-only-tables.test.ts. */
const SERVER_ONLY_COMMENT = /\bfh:server_only\b/;
const STUDY_COMMENT = /\bfh:study\b/;
const DENIED = "42501"; // insufficient_privilege

/** Every ordinary or partitioned table in `schemas` whose comment marks it as a catalog table, sorted. */
async function discoverCatalogTables(db: pg.ClientBase, schemas = API_SCHEMAS): Promise<string[]> {
  const { rows } = await db.query<{ qualified: string }>(
    `select n.nspname || '.' || c.relname as qualified
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname = any ($1::text[])
        and obj_description(c.oid, 'pg_class') ~ '\\mfh:catalog\\M'
      order by 1`,
    [schemas],
  );
  return rows.map((r) => r.qualified);
}

/**
 * Every way the tables in the API schemas break the catalog-table rules, one message per problem
 * ("schema.table: ..."). Reads the catalog through `db`, so a caller can test it inside a transaction it rolls back.
 */
async function findCatalogViolations(db: pg.ClientBase): Promise<string[]> {
  const problems: string[] = [];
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
  for (const t of tables) {
    const p = (msg: string) => problems.push(`${t.qualified}: ${msg}`);
    const isCatalog = CATALOG_COMMENT.test(t.comment ?? "");
    if (!isCatalog) {
      // user and fh:study tables are checked by rls-coverage.test.ts, fh:server_only tables by server-only-tables.test.ts
      const c = t.comment ?? "";
      if (!t.has_user_id && !SERVER_ONLY_COMMENT.test(c) && !STUDY_COMMENT.test(c)) {
        p("neither a user table (user_id column), a catalog table ('fh:catalog'), a server-only table ('fh:server_only') nor a study table ('fh:study')");
      }
      continue;
    }
    if (t.has_user_id) p("a catalog table must not hold user data (user_id column)");
    if (!t.rls) p("row level security is not enabled");

    const { rows: policies } = await db.query<{
      policyname: string;
      permissive: string;
      roles: string[];
      cmd: string;
      qual: string | null;
    }>(
      `select policyname, permissive, roles::text[] as roles, cmd, qual from pg_policies
        where schemaname || '.' || tablename = $1 order by policyname`,
      [t.qualified],
    );
    for (const pol of policies) {
      const where = `policy "${pol.policyname}" (${pol.cmd})`;
      if (pol.cmd !== "SELECT") p(`${where}: catalog tables allow SELECT only`);
      else {
        if (pol.permissive !== "PERMISSIVE") p(`${where}: is ${pol.permissive}, expected PERMISSIVE`);
        if (pol.roles.length !== 1 || pol.roles[0] !== "authenticated") {
          p(`${where}: applies to {${pol.roles.join(",")}}, expected {authenticated}`);
        }
        if (pol.qual !== "true") p(`${where}: USING is ${pol.qual ?? "missing"}, expected true`);
      }
    }
    if (policies.filter((pol) => pol.cmd === "SELECT").length !== 1) {
      p(`expected exactly 1 SELECT policy, found ${policies.filter((pol) => pol.cmd === "SELECT").length}`);
    }

    const { rows: grants } = await db.query<{ role: string; privilege: string }>(
      `select r.role, pr.privilege
         from unnest(array['anon', 'authenticated', 'service_role']) as r(role)
         cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'])
              as pr(privilege)
        where has_table_privilege(r.role, $1::regclass, pr.privilege)
        order by 1, 2`,
      [t.qualified],
    );
    for (const g of grants) {
      const allowed = g.privilege === "SELECT" && g.role !== "anon";
      if (!allowed) p(`${g.role} has ${g.privilege}, expected ${g.role === "anon" ? "nothing" : "SELECT only"}`);
    }
    if (!grants.some((g) => g.role === "authenticated" && g.privilege === "SELECT")) {
      p("authenticated cannot SELECT");
    }
  }
  return problems;
}

const EXPECTED_TABLES = [
  "public.dish_aliases",
  "public.dish_dietary",
  "public.dish_external_refs",
  "public.dish_ingredients",
  "public.dish_search_names",
  "public.dishes",
  "public.engine_config",
  "public.places",
  "public.region_priors",
];

// One test row per catalog table, keyed so it cannot collide with loaded catalog rows, and removed afterwards.
const PLACE = "XT"; // ISO 3166 user-assigned range: never a real place
const DISH = "ZZ-XT-999/catalog-readonly-test";
const DIMENSIONS = [
  "sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat", "warm_earthy_spice",
  "herbaceous_green", "allium_pungent", "hardness", "elasticity", "fracturability", "adhesiveness_viscosity",
  "serving_temp", "funky_ferment", "bitter",
];

interface CatalogFixture {
  /** Column that identifies the test row, and its value. */
  key: [string, string];
  row: Record<string, unknown>;
  /** A change a signed-in user will try to make. */
  patch: Record<string, unknown>;
}

// In insert order (foreign keys: places before dishes, dishes before their child tables).
const FIXTURES: Record<string, CatalogFixture> = {
  "public.places": {
    key: ["iso2", PLACE],
    row: {
      iso2: PLACE, display_name: "Catalog read-only test place", display_name_source: "place_overrides",
      flag_emoji: "🇽🇹", cuisine_region: null, alt_names: [], n_catalog_dishes: 1, n_catalog_mains: 1,
      n_wc_dishes: 0, n_wd_items: 0,
    },
    patch: { display_name: "Changed by a signed-in user" },
  },
  "public.region_priors": {
    key: ["region", "fh_catalog_readonly_test"],
    row: {
      region: "fh_catalog_readonly_test", parent_region: "ZZ", meal_group: "main", dimension: "sweet",
      n_region_dishes: 1, prior_level: "global", n_prior_dishes: 1, prior_mean: 0.5, prior_sd: null,
    },
    patch: { prior_mean: 0.9 },
  },
  "public.dishes": {
    key: ["dish_id", DISH],
    row: {
      dish_id: DISH, concept_id: "ZZ-XT-999", source: "catalog", catalog_source: "flavor_hunter_catalog",
      batch: null, canonical_name: "Catalog read-only test dish", variant_label: null,
      name_norm: "catalog read only test dish", region: "Test", subregion: null, country_code: PLACE,
      meal_role: "main", course_group: "main", is_gated: false, is_eligible_after_consensus: true,
      rating_source: "llm_draft", label_version: "test",
      ...Object.fromEntries(DIMENSIONS.map((d) => [d, 0.5])),
      hidden_ingredient_risks: null,
      flavour_grammar: JSON.stringify({ base: [], body: [{ ingredient: "rice", prominence: 1 }], accent: [] }),
      numbing_level: 0, numbing_is_optional: false, numbing_ingredients: [],
      numbing_level_source: "ingredient_lexicon", numbing_level_version: "test",
      make_time_min: null, make_time_min_source: "unlabelled", make_time_min_version: null,
      home_make_difficulty: null, home_make_difficulty_source: "unlabelled", home_make_difficulty_version: null,
      eat_out_us: null, eat_out_us_source: "unlabelled", eat_out_us_version: null,
      native_name_candidates: "[]",
    },
    patch: { canonical_name: "Changed by a signed-in user" },
  },
  "public.dish_dietary": {
    key: ["dish_id", DISH],
    row: {
      dish_id: DISH, rule: "vegan", status: "not_compatible", status_source: "label",
      derived_from: "vegan_status", labelled_status: "not_compatible", hidden_ingredient_risks: null,
    },
    // the change that would matter most: marking a dish safe for a rule it breaks
    patch: { status: "compatible" },
  },
  "public.dish_ingredients": {
    key: ["dish_id", DISH],
    row: {
      dish_id: DISH, tier: "body", position: 1, ingredient: "rice", ingredient_norm: "rice", prominence: 1,
      drives: [], is_optional: false,
    },
    patch: { is_optional: true },
  },
  "public.dish_aliases": {
    key: ["dish_id", DISH],
    row: {
      dish_id: DISH, alias: "Test alias", alias_norm: "test alias", language: "en", source: "wikidata_alias",
      external_id: "Q0", match_tier: "exact", licence: "CC0 1.0", is_displayable: true,
    },
    patch: { alias: "Changed by a signed-in user" },
  },
  "public.dish_search_names": {
    key: ["dish_id", DISH],
    row: {
      dish_id: DISH, name: "Catalog read-only test dish", name_norm: "catalog read only test dish", lang: "en",
      kind: "english", source: "catalog",
    },
    patch: { name: "Changed by a signed-in user" },
  },
  "public.dish_external_refs": {
    key: ["dish_id", DISH],
    row: {
      ref_key: `wikidata:${DISH}:Q0`, dish_id: DISH, source: "wikidata", external_id: "Q0",
      external_name: "Test item", tier: "exact", tier_rank: 1, score: 100, via: "name=name",
      country_agree: "unknown", is_best_for_dish: true, is_best_for_external: true, matcher_version: "test",
      external_url: null, enwiki_url: null, wd_sitelinks: 0, licence: "CC0 1.0",
    },
    patch: { external_name: "Changed by a signed-in user" },
  },
  "public.engine_config": {
    key: ["version", "fh-catalog-readonly-test"],
    row: {
      version: "fh-catalog-readonly-test",
      config: JSON.stringify({ version: "fh-catalog-readonly-test", dimensionWeights: {} }),
      is_active: false,
      created_at: "2026-12-18T00:00:00Z", // fixed, so a re-inserted row equals the original
    },
    patch: { is_active: true },
  },
};

function tableOf(qualified: string): UserTable {
  const [schema, name] = qualified.split(".");
  return { schema, name, qualified };
}

async function deleteFixtureRows(db: pg.ClientBase): Promise<void> {
  // children cascade from the dish; places last, after the dish that references it
  for (const qualified of ["public.dishes", "public.region_priors", "public.engine_config", "public.places"]) {
    const t = tableOf(qualified);
    const [col, value] = FIXTURES[qualified].key;
    await db.query(
      `delete from ${pg.escapeIdentifier(t.schema)}.${pg.escapeIdentifier(t.name)}
        where ${pg.escapeIdentifier(col)} = $1`,
      [value],
    );
  }
}

/** The test row of `qualified` as JSON, read as the database owner (bypasses RLS); undefined when it is gone. */
async function fixtureRow(db: pg.ClientBase, qualified: string): Promise<unknown> {
  const t = tableOf(qualified);
  const [col, value] = FIXTURES[qualified].key;
  const { rows } = await db.query<{ row: unknown }>(
    `select to_jsonb(t) as row from ${pg.escapeIdentifier(t.schema)}.${pg.escapeIdentifier(t.name)} t
      where ${pg.escapeIdentifier(col)} = $1`,
    [value],
  );
  return rows[0]?.row;
}

describe("app catalog tables are read-only", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    beforeAll(async () => {
      db = await connectDb();
      await deleteFixtureRows(db);
      for (const [qualified, f] of Object.entries(FIXTURES)) await insertAsOwner(db, tableOf(qualified), f.row);
      asA = await signedInClient("A");
    });
    afterAll(async () => {
      if (db) await deleteFixtureRows(db);
      await db?.end();
    });

    it("finds the eight catalog tables, each with a test row", async () => {
      const found = await discoverCatalogTables(db);
      expect(found).toEqual(EXPECTED_TABLES);
      expect(Object.keys(FIXTURES).sort()).toEqual(EXPECTED_TABLES);
    });

    it("every catalog table follows the catalog-table rules, and every API table is a user or catalog table", async () => {
      expect(await findCatalogViolations(db)).toEqual([]);
    });

    describe("catches broken tables (created in a transaction that is rolled back)", () => {
      async function violationsWith(ddl: string): Promise<string[]> {
        await db.query("begin");
        try {
          await db.query(ddl);
          return await findCatalogViolations(db);
        } finally {
          await db.query("rollback");
        }
      }

      it("a public table that is neither a user nor a catalog table", async () => {
        const v = await violationsWith("create table public.fh_probe_plain (id int)");
        expect(v).toContain(
          "public.fh_probe_plain: neither a user table (user_id column), a catalog table ('fh:catalog'), a server-only table ('fh:server_only') nor a study table ('fh:study')",
        );
      });

      it("a study table is left to rls-coverage.test.ts", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_study_gap (id int);
          comment on table public.fh_probe_study_gap is 'fh:study';
        `);
        expect(v.filter((m) => m.startsWith("public.fh_probe_study_gap: "))).toEqual([]);
      });

      it("a catalog table with RLS off, a write policy, an anon read and default grants", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_catalog (id int);
          comment on table public.fh_probe_catalog is 'fh:catalog';
          create policy anon_read on public.fh_probe_catalog for select to anon using (true);
          create policy writes on public.fh_probe_catalog for insert to authenticated with check (true);
          grant all on public.fh_probe_catalog to anon, authenticated;
        `);
        const mine = v.filter((m) => m.startsWith("public.fh_probe_catalog: "));
        expect(mine).toEqual(
          expect.arrayContaining([
            "public.fh_probe_catalog: row level security is not enabled",
            'public.fh_probe_catalog: policy "anon_read" (SELECT): applies to {anon}, expected {authenticated}',
            'public.fh_probe_catalog: policy "writes" (INSERT): catalog tables allow SELECT only',
            "public.fh_probe_catalog: anon has SELECT, expected nothing",
            "public.fh_probe_catalog: authenticated has INSERT, expected SELECT only",
          ]),
        );
      });

      it("a catalog table whose select policy filters rows", async () => {
        const v = await violationsWith(`
          create table public.fh_probe_filtered (id int);
          comment on table public.fh_probe_filtered is 'fh:catalog';
          alter table public.fh_probe_filtered enable row level security;
          create policy some_rows on public.fh_probe_filtered for select to authenticated using (id > 0);
          revoke all on public.fh_probe_filtered from anon, authenticated, service_role;
          grant select on public.fh_probe_filtered to authenticated;
        `);
        expect(v.filter((m) => m.startsWith("public.fh_probe_filtered: "))).toEqual([
          'public.fh_probe_filtered: policy "some_rows" (SELECT): USING is (id > 0), expected true',
        ]);
      });
    });

    describe.each(Object.keys(FIXTURES))("%s", (qualified) => {
      const f = FIXTURES[qualified];
      const [col, value] = f.key;
      const from = (client: SupabaseClient) => client.schema("public").from(tableOf(qualified).name);

      it("a signed-in user can select it", async () => {
        const res = await from(asA).select("*").eq(col, value);
        expect(res.error).toBeNull();
        expect(res.data!.length).toBeGreaterThan(0);
      });

      it("a signed-in user cannot insert, update or delete", async () => {
        const before = await fixtureRow(db, qualified);
        expect(before).toBeDefined();

        await deleteFixtureRows(db); // nothing to collide with, so only privileges can refuse the insert
        const ins = await from(asA).insert(f.row);
        expect(ins.error?.code).toBe(DENIED);
        expect(await fixtureRow(db, qualified)).toBeUndefined();
        for (const [q, fx] of Object.entries(FIXTURES)) await insertAsOwner(db, tableOf(q), fx.row);

        const upd = await from(asA).update(f.patch).eq(col, value).select();
        expect(upd.error?.code).toBe(DENIED);
        const upsert = await from(asA).upsert({ ...f.row, ...f.patch });
        expect(upsert.error?.code).toBe(DENIED);
        const del = await from(asA).delete().eq(col, value).select();
        expect(del.error?.code).toBe(DENIED);
        expect(await fixtureRow(db, qualified)).toEqual(before);
      });

      it("a signed-out visitor cannot read or change it", async () => {
        const before = await fixtureRow(db, qualified);
        const anon = apiClient();
        const read = await from(anon).select("*").eq(col, value);
        expect(read.error?.code).toBe(DENIED);
        const ins = await from(anon).insert(f.row);
        expect(ins.error).not.toBeNull();
        await from(anon).update(f.patch).eq(col, value);
        await from(anon).delete().eq(col, value);
        expect(await fixtureRow(db, qualified)).toEqual(before);
      });
    });
  });
});
