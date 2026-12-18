/**
 * Issue #50 (AC-07-17): the one server entry point for eligible dishes (src/server/eligibility/service.ts) against
 * the local Supabase stack: the real catalog tables, user A's rules read through row level security, and the
 * `eligibility_summary` row in app_events. The pure half is src/server/eligibility/service.test.ts.
 *
 * Seeds its own catalog rows (ids starting with FHTEST-ELIG-) and an engine_config row as the table owner, and
 * deletes them and user A's rows afterwards. Any engine_config row that was active before is made active again.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type DietaryRule } from "../../src/engine/types";
import { createCatalogCache, supabaseCatalogSource } from "../../src/server/catalog/snapshot";
import { EligibilitySessionError, getEligibleDishes } from "../../src/server/eligibility/service";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { saveHeat, saveRules, saveSkipTerms } from "../../src/server/repos/onboarding";
import { recordSignal } from "../../src/server/signals/signals";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const PREFIX = "FHTEST-ELIG-";
const VERSION = "fh-eligibility-test-v1";
const A = TEST_USERS.A.id;
const USER_TABLES = ["user_rules", "user_skip_terms", "user_heat", "user_signals", "app_events"];

const RICE = { base: [], body: [{ ingredient: "rice", prominence: 0.9, drives: [] }], accent: [] };
const CILANTRO = { base: [], body: [{ ingredient: "cilantro", prominence: 0.8, drives: [] }], accent: [] };

interface SeedDish {
  readonly id: string;
  /** Rules with a dish_dietary row, and their status; a rule left out has no row (unknown). */
  readonly statuses: Partial<Record<DietaryRule, string>>;
  readonly chiliHeat?: number;
  readonly grammar?: unknown;
}

const ALL_COMPATIBLE = Object.fromEntries(DIETARY_RULES.map((r) => [r, "compatible"])) as Record<DietaryRule, string>;
const WITHOUT_PEANUT = Object.fromEntries(Object.entries(ALL_COMPATIBLE).filter(([rule]) => rule !== "peanut_free"));

const DISHES: readonly SeedDish[] = [
  { id: `${PREFIX}SAFE`, statuses: ALL_COMPATIBLE },
  { id: `${PREFIX}PEANUT`, statuses: { ...ALL_COMPATIBLE, peanut_free: "not_compatible" } },
  { id: `${PREFIX}UNKNOWN`, statuses: WITHOUT_PEANUT },
  { id: `${PREFIX}CILANTRO`, statuses: ALL_COMPATIBLE, grammar: CILANTRO },
  { id: `${PREFIX}HOT`, statuses: ALL_COMPATIBLE, chiliHeat: 0.9 },
  { id: `${PREFIX}NFM`, statuses: ALL_COMPATIBLE },
];

async function seedDish(db: pg.ClientBase, d: SeedDish): Promise<void> {
  const flavour = FLAVOUR_DIMENSIONS.map((dim) => (dim === "chili_heat" ? (d.chiliHeat ?? 0) : 0.5));
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates)
     values ($1, $1, 'catalog', 'flavor_hunter_catalog', 'test', 'Eligibility test dish', null,
             'eligibility test dish ' || $1, 'Test', null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 3}`).join(", ")}, null, $2::jsonb, 0, false, array[]::text[],
             'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled', '[]'::jsonb)`,
    [d.id, JSON.stringify(d.grammar ?? RICE), ...flavour],
  );
  for (const [rule, status] of Object.entries(d.statuses)) {
    await db.query(
      `insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from, labelled_status)
       values ($1, $2, $3, 'label', 'test', $3)`,
      [d.id, rule, status],
    );
  }
}

async function cleanup(db: pg.ClientBase): Promise<void> {
  for (const table of USER_TABLES) await db.query(`delete from public.${table} where user_id = $1`, [A]);
  await db.query(`delete from public.dishes where dish_id like $1`, [`${PREFIX}%`]); // dietary rows cascade
  await db.query(`delete from public.engine_config where version = $1`, [VERSION]);
}

describe("eligibility entry point on the local stack", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("with seeded catalog rows and user A's rules", () => {
    let db: pg.Client;
    let clientA: SupabaseClient;
    let clientB: SupabaseClient;
    let previouslyActive: string | null = null;
    const catalogFor = (client: SupabaseClient) => {
      const cache = createCatalogCache(supabaseCatalogSource(client), { log: () => {} });
      return () => cache.get();
    };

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
      for (const d of DISHES) await seedDish(db, d);

      clientA = await signedInClient("A");
      clientB = await signedInClient("B");
      await saveRules(clientA, A, ["peanut_free"]);
      await saveSkipTerms(clientA, A, ["cilantro"]);
      await saveHeat(clientA, A, { heat: "mild", numbing: "no_numbing" });
      await recordSignal(clientA, A, { kind: "negative", dishId: `${PREFIX}NFM`, source: "card" });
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

    it("returns only the dish that passes user A's stored rule, skip term, heat and Not for me", async () => {
      const result = await getEligibleDishes(A, "today", supabaseEligibilityDeps(clientA, catalogFor(clientA)));

      const mine = result.dishes.map((d) => d.dish.dishId).filter((id) => id.startsWith(PREFIX));
      expect(mine).toEqual([`${PREFIX}SAFE`]);
      expect(result.engineVersion).toBe(VERSION);
      expect(result.rules).toMatchObject({ dietary: ["peanut_free"], heat: "mild", skipTerms: ["cilantro"] });
    });

    it("writes one eligibility_summary event for user A with the exclusion counts", async () => {
      await db.query(`delete from public.app_events where user_id = $1`, [A]);
      const result = await getEligibleDishes(A, "swipe", supabaseEligibilityDeps(clientA, catalogFor(clientA)));

      const { rows } = await db.query<{ event_name: string; props: Record<string, unknown>; engine_version: string }>(
        `select event_name, props, engine_version from public.app_events where user_id = $1`,
        [A],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].event_name).toBe("eligibility_summary");
      expect(rows[0].engine_version).toBe(VERSION);
      expect(rows[0].props).toEqual({
        surface: "swipe",
        n_candidates: result.summary.nCandidates,
        n_eligible: result.summary.nEligible,
        excluded_by: result.summary.excludedBy,
      });
      // At least the seeded exclusions (a locally loaded catalog may add more).
      const counts = rows[0].props.excluded_by as Record<string, number>;
      expect(counts.peanut_free).toBeGreaterThanOrEqual(2);
      for (const key of ["unknown", "skip", "heat", "not_for_me"]) expect(counts[key]).toBeGreaterThanOrEqual(1);
    });

    it("refuses to build user A's dishes from user B's session (A's rules are not readable there)", async () => {
      await expect(
        getEligibleDishes(A, "today", supabaseEligibilityDeps(clientB, catalogFor(clientB))),
      ).rejects.toBeInstanceOf(EligibilitySessionError);
    });
  });
});
