/**
 * Issue #49: the catalog snapshot read from the real catalog tables (supabase/migrations/20261218140000_app_catalog_
 * tables.sql) on the local Supabase stack. The pure half (row mapping, cache rules) is
 * src/server/catalog/snapshot.test.ts.
 *
 * The catalog tables are empty locally until the pipeline loads them, so this file seeds its own rows (ids starting
 * with FHTEST-SNAP-) as the table owner and deletes them afterwards. Any engine_config row that was active before the
 * test is made active again at the end.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type Dish } from "../../src/engine/types";
import { createCatalogCache, supabaseCatalogSource } from "../../src/server/catalog/snapshot";
import { connectDb, hasStack, required, signedInClient } from "./helpers";

const PREFIX = "FHTEST-SNAP-";
const SAFE = `${PREFIX}0001`;
const PARTIAL = `${PREFIX}0002`;
const V1 = "fh-snapshot-test-v1";
const V2 = "fh-snapshot-test-v2";
/** About the size of the full catalog (2,237 dishes in data/staging/catalog_dishes.csv), with headroom. */
const FULL_CATALOG_DISHES = 2500;

/** The keys of the engine's Dish type, so a mapping that drops or adds a field fails here. */
const DISH_KEYS: (keyof Dish)[] = [
  "dishId", "conceptId", "source", "batch", "canonicalName", "variantLabel", "region", "subregion", "countryCode",
  "mealRole", "isGated", "isEligibleAfterConsensus", "ratingSource", "labelVersion", "flavour", "dietary",
  "hiddenIngredientRisks", "flavourGrammar", "numbingLevel", "makeTimeMin", "homeMakeDifficulty", "eatOutUs",
  "origin", "regionTileHue",
  // AC-11-59: version_note read once per load; AC-02-14: version count over `source = catalog` rows only.
  "versionNote", "conceptVersionCount",
  // AC-08-27 (#365): native_name_none read once per load
  "nativeNameNone",
];

/** Insert `n` dishes as the owner, with ids PREFIX + 4 digits from `first`; `rules` dietary rows each. */
async function seedDishes(db: pg.ClientBase, first: number, n: number, rules: readonly string[]): Promise<void> {
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates)
     select $1 || lpad(i::text, 4, '0'), 'ZZ-TEST-' || i, 'catalog', 'flavor_hunter_catalog', 'test',
            'Snapshot test dish ' || i, null, 'snapshot test dish ' || i, 'Test', null, null, 'main', 'main',
            false, true, 'llm_draft', 'test', ${FLAVOUR_DIMENSIONS.map(() => "0.5").join(", ")},
            'May contain shrimp paste',
            '{"base": [{"ingredient": "chili oil", "prominence": 0.4, "drives": ["chili_heat"], "optional": true}],
              "body": [{"ingredient": "rice", "prominence": 0.9, "drives": []}], "accent": []}'::jsonb,
            1, true, array['sichuan pepper'], 'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled',
            '[]'::jsonb
       from generate_series($2::int, $3::int) as i`,
    [PREFIX, first, first + n - 1],
  );
  await db.query(
    `insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from, labelled_status)
     select $1 || lpad(i::text, 4, '0'), r, 'compatible', 'label', 'test', 'compatible'
       from generate_series($2::int, $3::int) as i, unnest($4::text[]) as r`,
    [PREFIX, first, first + n - 1, rules],
  );
}

async function insertConfig(db: pg.ClientBase, version: string, active: boolean): Promise<void> {
  await db.query(
    `insert into public.engine_config (version, config, is_active) values ($1, $2, $3)`,
    [version, JSON.stringify({ ...DEFAULT_ENGINE_CONFIG, version }), active],
  );
}

async function cleanup(db: pg.ClientBase): Promise<void> {
  await db.query(`delete from public.dishes where dish_id like $1`, [`${PREFIX}%`]); // dietary rows cascade
  await db.query(`delete from public.engine_config where version = any ($1::text[])`, [[V1, V2]]);
}

describe("catalog snapshot on the local stack", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("with seeded catalog rows", () => {
    let db: pg.Client;
    let client: SupabaseClient;
    let previouslyActive: string | null = null;

    beforeAll(async () => {
      db = await connectDb();
      await cleanup(db);
      const { rows } = await db.query<{ version: string }>(
        `update public.engine_config set is_active = false where is_active returning version`,
      );
      previouslyActive = rows[0]?.version ?? null;
      await insertConfig(db, V1, true);
      await insertConfig(db, V2, false);
      await seedDishes(db, 1, 1, DIETARY_RULES); // SAFE: all 13 rules
      await seedDishes(db, 2, 1, ["vegan"]); // PARTIAL: only one rule recorded
      await seedDishes(db, 3, FULL_CATALOG_DISHES - 2, DIETARY_RULES);
      client = await signedInClient("A");
    }, 60_000);

    afterAll(async () => {
      if (db) {
        await cleanup(db);
        if (previouslyActive) {
          await db.query(`update public.engine_config set is_active = true where version = $1`, [previouslyActive]);
        }
        await db.end();
      }
    });

    it("reads every dish into the engine's Dish shape, past the 1,000-row page limit", async () => {
      const snap = await supabaseCatalogSource(client).load();
      expect(snap.engineVersion).toBe(V1);
      expect(snap.engineConfig.dimensionWeights).toEqual(DEFAULT_ENGINE_CONFIG.dimensionWeights);
      const mine = snap.dishes.filter((d) => d.dishId.startsWith(PREFIX));
      expect(mine).toHaveLength(FULL_CATALOG_DISHES);

      const safe = snap.dishById.get(SAFE)!;
      expect(Object.keys(safe).sort()).toEqual([...DISH_KEYS].sort());
      expect(Object.keys(safe.flavour).sort()).toEqual([...FLAVOUR_DIMENSIONS].sort());
      // An unlabelled dish (issue 210): the origin columns exist but are empty, so the card shows what it always did.
      expect(safe.origin).toEqual({ kind: null, inspiredBy: [], story: null, blurb: null });
      expect(safe).toMatchObject({
        source: "catalog",
        mealRole: "main",
        nativeNameNone: false, // the column default (AC-11-63)
        countryCode: null,
        numbingLevel: 1,
        makeTimeMin: 20,
        homeMakeDifficulty: 1,
        eatOutUs: null,
        hiddenIngredientRisks: "May contain shrimp paste",
        // Seeded with no version_note and one catalog row per concept (AC-11-59, AC-02-14).
        versionNote: null,
        conceptVersionCount: 1,
        flavourGrammar: {
          base: [{ ingredient: "chili oil", prominence: 0.4, drives: ["chili_heat"], optional: true }],
          body: [{ ingredient: "rice", prominence: 0.9, drives: [], optional: false }],
          accent: [],
        },
      });
      for (const rule of DIETARY_RULES) expect(safe.dietary[rule]).toBe("compatible");
    });

    it("hides unknown composition: a rule with no dish_dietary row reads as unknown", async () => {
      const snap = await supabaseCatalogSource(client).load();
      const partial = snap.dishById.get(PARTIAL)!;
      expect(partial.dietary.vegan).toBe("compatible");
      for (const rule of DIETARY_RULES.filter((r) => r !== "vegan")) expect(partial.dietary[rule]).toBe("unknown");
    });

    it("loads the full-size catalog in under 500 ms, and logs the load time", async () => {
      const log = vi.fn((m: string) => console.info(m)); // printed, so a CI log shows the time
      const cache = createCatalogCache(supabaseCatalogSource(client), { log });
      await cache.get(); // warm the connection
      cache.clear();
      const snap = await cache.get();
      expect(snap.loadMs).toBeLessThan(500);
      expect(log).toHaveBeenLastCalledWith(expect.stringMatching(/^catalog snapshot loaded: engine_version=/));
    });

    it("keeps the snapshot while the version stays, and reloads when the active engine_version changes", async () => {
      const source = supabaseCatalogSource(client);
      const load = vi.spyOn(source, "load");
      const cache = createCatalogCache(source, { log: () => {} });
      const first = await cache.get();
      expect(await cache.get()).toBe(first);
      expect(load).toHaveBeenCalledTimes(1);

      await db.query("begin");
      await db.query(`update public.engine_config set is_active = false where version = $1`, [V1]);
      await db.query(`update public.engine_config set is_active = true where version = $1`, [V2]);
      await db.query("commit");
      try {
        const second = await cache.get();
        expect(second.engineVersion).toBe(V2);
        expect(second).not.toBe(first);
        expect(load).toHaveBeenCalledTimes(2);
      } finally {
        await db.query("begin");
        await db.query(`update public.engine_config set is_active = false where version = $1`, [V2]);
        await db.query(`update public.engine_config set is_active = true where version = $1`, [V1]);
        await db.query("commit");
      }
    });
  });
});
