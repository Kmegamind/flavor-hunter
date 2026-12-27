/**
 * Issue #63 (AC-02-03, AC-02-04): the Today picks service (src/server/today/picks.ts) against the local Supabase
 * stack: eligible dishes from the real entry point, sessions stored in today_sessions through row level security,
 * the same-day refresh exclusion read back from the database, and the picks_shown row in app_events.
 * The pure half is src/server/today/picks.test.ts.
 *
 * Seeds its own catalog rows (ids starting with FHTEST-TODAY-) and an engine_config row as the table owner, and
 * deletes them and user A's rows afterwards. Any engine_config row that was active before is made active again.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS } from "../../src/engine/types";
import { createCatalogCache, supabaseCatalogSource } from "../../src/server/catalog/snapshot";
import { saveRules } from "../../src/server/repos/onboarding";
import { buildTodayPicks, TODAY_PICKS_BUDGET_MS, type TodayPicksRequest } from "../../src/server/today/picks";
import { supabaseTodayPicksDeps } from "../../src/server/today/supabase-deps";
import { tasteColumns } from "../taste/route-fixtures";
import { connectDb, hasStack, insertAsOwner, required, signedInClient, TEST_USERS } from "./helpers";

/**
 * Issue #266: the catalog snapshot reads `public.dishes.meal_eligible`, which the #281 migration adds. On a stack
 * without it these tests are skipped (they cannot load the catalog); with FH_REQUIRE_SUPABASE_TESTS=1 the missing
 * column is a failure, so CI goes red until #281 is merged first.
 */
async function hasMealEligibleColumn(): Promise<boolean> {
  if (!hasStack) return false;
  const db = await connectDb();
  try {
    const { rows } = await db.query(
      `select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'dishes' and column_name = 'meal_eligible'`,
    );
    return rows.length === 1;
  } finally {
    await db.end();
  }
}
const mealEligibleReady = await hasMealEligibleColumn();

/** Sets the taste-model columns (#258 layer 3, #259 popularity, #281 meal_eligible) on a seeded row, as the owner. */
async function seedTaste(db: pg.ClientBase, id: string, index: number): Promise<void> {
  const columns = Object.entries(tasteColumns(index, "main"));
  const assignments = columns.map(([column, value], i) =>
    typeof value === "object" && value !== null ? `${column} = $${i + 2}::jsonb` : `${column} = $${i + 2}`,
  );
  await db.query(`update public.dishes set ${assignments.join(", ")} where dish_id = $1`, [
    id,
    ...columns.map(([, value]) => (typeof value === "object" && value !== null ? JSON.stringify(value) : value)),
  ]);
}

const PREFIX = "FHTEST-TODAY-";
const VERSION = "fh-today-picks-test-v1";
const A = TEST_USERS.A.id;
const USER_TABLES = ["today_sessions", "user_rules", "app_events"];
/** ISO 3166 user-assigned code (never a real place): user A's home in the #288 test; seeded into public.places. */
const HOME_CODE = "XH";
const RICE = { base: [], body: [{ ingredient: "rice", prominence: 0.9, drives: [] }], accent: [] };

/** 12 safe mains and 6 that break peanut_free; user A keeps peanut_free. */
const SAFE = Array.from({ length: 12 }, (_, i) => `${PREFIX}SAFE-${String(i).padStart(2, "0")}`);
const PEANUT = Array.from({ length: 6 }, (_, i) => `${PREFIX}PEANUT-${i}`);

async function seedDish(db: pg.ClientBase, id: string, peanut: string): Promise<void> {
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates)
     values ($1, $1, 'catalog', 'flavor_hunter_catalog', 'test', 'Today test dish', null,
             'today test dish ' || $1, 'Test', null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 3}`).join(", ")}, null, $2::jsonb, 0, false, array[]::text[],
             'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled', '[]'::jsonb)`,
    // Issue #266: bitter 0, since a dish at bitter >= BITTER_LED_MIN is bitter-led and gated (AC-12-15).
    [id, JSON.stringify(RICE), ...FLAVOUR_DIMENSIONS.map((dim) => (dim === "chili_heat" || dim === "bitter" ? 0 : 0.5))],
  );
  for (const rule of DIETARY_RULES) {
    const status = rule === "peanut_free" ? peanut : "compatible";
    await db.query(
      `insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from, labelled_status)
       values ($1, $2, $3, 'label', 'test', $3)`,
      [id, rule, status],
    );
  }
}

async function cleanup(db: pg.ClientBase): Promise<void> {
  for (const table of USER_TABLES) await db.query(`delete from public.${table} where user_id = $1`, [A]);
  await db.query(`delete from public.dishes where dish_id like $1`, [`${PREFIX}%`]);
  await db.query(`delete from public.engine_config where version = $1`, [VERSION]);
  await db.query(`delete from public.user_homes where user_id = $1`, [A]);
  await db.query(`delete from public.places where iso2 = $1`, [HOME_CODE]);
}

describe("Today picks on the local stack", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  it.runIf(required)("the local stack has public.dishes.meal_eligible (needs #281) when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(mealEligibleReady, "public.dishes.meal_eligible missing: apply the #281 migration").toBe(true);
  });

  describe.runIf(hasStack && mealEligibleReady)("with seeded catalog rows and user A's rules", () => {
    let db: pg.Client;
    let clientA: SupabaseClient;
    let clientB: SupabaseClient;
    let previouslyActive: string | null = null;
    const depsFor = (client: SupabaseClient) => {
      const cache = createCatalogCache(supabaseCatalogSource(client), { log: () => {} });
      return { ...supabaseTodayPicksDeps(client, () => cache.get()), warn: () => {} };
    };
    const request: TodayPicksRequest = { hunger: "hungry", mode: "cook", isRefresh: false, utcOffsetMinutes: 0 };

    beforeAll(async () => {
      db = await connectDb();
      await cleanup(db);
      const { rows } = await db.query<{ version: string }>(
        `update public.engine_config set is_active = false where is_active returning version`,
      );
      previouslyActive = rows[0]?.version ?? null;
      await db.query(`insert into public.engine_config (version, config, is_active) values ($1, $2, true)`, [
        VERSION,
        JSON.stringify({ ...DEFAULT_ENGINE_CONFIG, version: VERSION }),
      ]);
      for (const id of SAFE) await seedDish(db, id, "compatible");
      for (const id of PEANUT) await seedDish(db, id, "not_compatible");
      // One distinct family per dish, so the no-shared-family rule never shortens the six (AC-12-17).
      for (const [i, id] of [...SAFE, ...PEANUT].entries()) await seedTaste(db, id, i);
      // Issue #288: saveMyHomes refuses a code not in public.places (AC-05-32, AC-05-35).
      await insertAsOwner(db, { schema: "public", name: "places", qualified: "public.places" }, {
        iso2: HOME_CODE,
        display_name: "Home Test Land",
        flag_emoji: null,
        display_name_source: "place_overrides",
        cuisine_region: "Home Test Region",
        alt_names: [],
        n_catalog_dishes: 0,
        n_catalog_mains: 0,
        n_wc_dishes: 0,
        n_wd_items: 0,
      });
      clientA = await signedInClient("A");
      clientB = await signedInClient("B");
      await saveRules(clientA, A, ["peanut_free"]);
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

    it("stores the six picks as a Today session and never picks a dish that breaks the rule", async () => {
      await db.query(`delete from public.today_sessions where user_id = $1`, [A]);
      const r = await buildTodayPicks(A, request, depsFor(clientA));

      expect(r.picks).toHaveLength(6);
      const ids = r.picks.map((p) => p.dish.dishId);
      for (const id of ids) expect(PEANUT).not.toContain(id);
      const { rows } = await db.query<{ id: string; hunger: string; mode: string; is_refresh: boolean; picks: unknown }>(
        `select id, hunger, mode, is_refresh, picks from public.today_sessions where user_id = $1`,
        [A],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: r.sessionId, hunger: "hungry", mode: "cook", is_refresh: false });
      expect((rows[0].picks as { dish_id: string }[]).map((p) => p.dish_id)).toEqual(ids);
    });

    it("a same-day refresh excludes the previous six (12 eligible dishes or more)", async () => {
      const deps = depsFor(clientA);
      const first = await buildTodayPicks(A, request, deps);
      const second = await buildTodayPicks(A, { ...request, isRefresh: true }, deps);
      const firstIds = first.picks.map((p) => p.dish.dishId);
      expect(second.picks).toHaveLength(6);
      expect(second.picks.filter((p) => firstIds.includes(p.dish.dishId))).toEqual([]);
    });

    it("answers within the 2 s budget and logs picks_shown for user A", async () => {
      await db.query(`delete from public.app_events where user_id = $1`, [A]);
      const started = performance.now();
      const r = await buildTodayPicks(A, request, depsFor(clientA));
      expect(performance.now() - started).toBeLessThan(TODAY_PICKS_BUDGET_MS);

      const { rows } = await db.query<{ props: Record<string, unknown>; engine_version: string }>(
        `select props, engine_version from public.app_events where user_id = $1 and event_name = 'picks_shown'`,
        [A],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].engine_version).toBe(VERSION);
      expect(rows[0].props).toMatchObject({
        hunger: "hungry",
        is_refresh: false,
        partial: false,
        dish_ids: r.picks.map((p) => p.dish.dishId),
        after_first_batch: false,
      });
    });

    // Issue #288 (05 AC-05-37, 12 AC-12-27, 02 AC-02-13): after the user removes their last home in My Taste, the next
    // picks build has no home slot: it is a best match pick, and no pick is a Taste of home pick. Imported lazily so
    // only this test fails until src/server/my-taste/homes.ts exists.
    it("removing the last home makes the next picks' home slot a best match pick (AC-05-37, AC-12-27)", async () => {
      const { saveMyHomes } = await import("../../src/server/my-taste/homes");
      const { supabaseOnboardingStore } = await import("../../src/server/onboarding/supabase-store");
      const { supabaseEventStore } = await import("../../src/server/events/supabase-store");
      const { getPlaces } = await import("../../src/server/places/places");
      const save = (homes: string[], action: string) =>
        saveMyHomes(supabaseOnboardingStore(clientA), supabaseEventStore(clientA), A, { homes, action }, () =>
          getPlaces(clientA),
        );
      try {
        expect(await save(["XH"], "add")).toEqual({ ok: true, homes: ["XH"] });
        const withHome = await buildTodayPicks(A, request, depsFor(clientA));
        // A home is set: the engine looked for a home dish (none of the seeded dishes has a country).
        expect(withHome.home.status).not.toBe("no_home");

        expect(await save([], "remove")).toEqual({ ok: true, homes: [] });
        const after = await buildTodayPicks(A, { ...request, isRefresh: true }, depsFor(clientA));
        expect(after.home.status).toBe("no_home");
        expect(after.picks).toHaveLength(6);
        expect(after.picks.filter((p) => p.isHomePick)).toEqual([]);
        expect(after.picks.map((p) => p.tag)).not.toContain("taste_of_home");
        for (const id of after.picks.map((p) => p.dish.dishId)) expect(PEANUT).not.toContain(id);
      } finally {
        await db.query(`delete from public.user_homes where user_id = $1`, [A]);
      }
    });

    it("user B's session cannot read or build user A's picks", async () => {
      await expect(buildTodayPicks(A, request, depsFor(clientB))).rejects.toThrow();
      const { data } = await clientB.from("today_sessions").select("id").eq("user_id", A);
      expect(data ?? []).toEqual([]);
    });
  });
});
