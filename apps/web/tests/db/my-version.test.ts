/**
 * Issue #254: "My version" on the local Supabase stack (docs/features/08-ai.md AC-08-26 [safety], re-checked like any
 * recipe, AC-08-16 [safety]; 07-dietary-safety.md AC-07-16, AC-07-17, AC-07-19; 09 AC-09-07 row level security).
 *
 * Every save and read goes through the app's own code as the route handlers call it, on a Supabase client signed in as
 * the user (row level security applies):
 *   - supabaseMyVersionDeps(client, catalog?, env?) from src/server/recipe/supabase-deps.ts (MyVersionDeps: the
 *     recipe deps with the shared eligibility entry point, plus readMyVersion / writeMyVersion on public.my_versions);
 *   - myVersionPut (PUT /api/recipe/my-version) and showMyVersion (GET /api/recipe/my-version) from
 *     src/server/recipe/my-version.ts (interfaces in src/server/recipe/my-version.test.ts).
 * `env` is empty, so recipes count as switched off: nothing here can reach DeepSeek, and a re-toned recipe answers
 * "unavailable" instead.
 *
 * The catalog is an in-memory snapshot (as in tests/db/my-taste-lists.test.ts); the dish with all-compatible labels is
 * also seeded into public.dishes and public.dish_dietary, so the test can prove saving never changes its labels. The
 * user's rules are the real user_rules / user_skip_terms rows, read through the shared eligibility path. Dish ids are
 * synthetic (`FHTEST-MYV-...`). Skipped without a local stack unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { makeDish } from "../../src/engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type Dish } from "../../src/engine/types";
import type { CatalogSnapshot } from "../../src/server/catalog/snapshot";
import { myVersionPut, showMyVersion } from "../../src/server/recipe/my-version";
import { supabaseMyVersionDeps } from "../../src/server/recipe/supabase-deps";
import { saveRules, saveSkipTerms } from "../../src/server/repos/onboarding";
import { withTaste } from "../taste/route-fixtures";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const PREFIX = "FHTEST-MYV-";
const SAFE_ID = `${PREFIX}SAFE/ref`;
const SESAME_UNKNOWN_ID = `${PREFIX}SESAME-UNKNOWN/ref`;
// An ingredient the English lexicon cannot read ("doubanjiang" in Chinese script): unknown composition for any rule.
const UNREADABLE = "\u8c46\u74e3\u9171";

const DISHES: Dish[] = [
  withTaste(makeDish({ dishId: SAFE_ID, conceptId: `${PREFIX}SAFE`, canonicalName: "My version test stew", countryCode: "YA" })),
  // No sesame label yet: unknown composition for a Sesame rule (hidden by default, AC-07-16).
  withTaste(
    makeDish({
      dishId: SESAME_UNKNOWN_ID,
      conceptId: `${PREFIX}SESAME-UNKNOWN`,
      canonicalName: "My version test noodles",
      countryCode: "YB",
      dietary: { sesame_free: "unknown" },
    }),
  ),
];
const CATALOG: CatalogSnapshot = {
  engineVersion: "fh-my-version-test-v1",
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishes: DISHES,
  dishById: new Map(DISHES.map((d) => [d.dishId, d])),
  regionPriors: [],
  loadMs: 1,
};
const catalog = async () => CATALOG;

const AIR_FRYER = { kind: "chip", chip: "air_fryer" } as const;

function recipe(ingredients: string[]) {
  return {
    totalMin: 30,
    handsOnMin: 10,
    difficulty: "Easy",
    servings: 2,
    tweaks: [],
    ingredients: ingredients.map((name) => ({
      part: "star",
      name,
      amount: 200,
      unit: "g",
      usAmount: 7,
      usUnit: "oz",
      checkLabel: false,
    })),
    steps: [{ text: "Air-fry everything until crisp.", minutes: 12, cue: "golden at the edges" }],
    tip: "Shake the basket halfway.",
    serveWith: "Flatbread",
  };
}

const put = (body: unknown) =>
  new Request("http://localhost/api/recipe/my-version", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** The catalog row for the safe dish (the same column set as tests/db/eligibility-service.test.ts). */
async function seedSafeDish(db: pg.ClientBase): Promise<void> {
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates)
     values ($1, $1, 'catalog', 'flavor_hunter_catalog', 'test', 'My version test stew', null,
             'my version test stew', 'Test', null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 2}`).join(", ")}, null, '{}'::jsonb, 0, false, array[]::text[],
             'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled', '[]'::jsonb)`,
    [SAFE_ID, ...FLAVOUR_DIMENSIONS.map(() => 0.3)],
  );
  for (const rule of DIETARY_RULES) {
    await db.query(
      `insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from, labelled_status)
       values ($1, $2, 'compatible', 'label', 'test', 'compatible')`,
      [SAFE_ID, rule],
    );
  }
}

/** The safe dish's catalog row and labels, as text, to compare before and after the saves. */
async function catalogLabels(db: pg.ClientBase): Promise<string> {
  const dish = await db.query("select to_jsonb(d) as row from public.dishes d where dish_id = $1", [SAFE_ID]);
  const labels = await db.query(
    "select to_jsonb(x) as row from public.dish_dietary x where dish_id = $1 order by rule",
    [SAFE_ID],
  );
  return JSON.stringify([dish.rows, labels.rows]);
}

async function cleanup(db: pg.ClientBase): Promise<void> {
  await db.query("delete from public.my_versions where user_id = any ($1::uuid[])", [[A, B]]);
  for (const t of ["user_rules", "user_skip_terms", "app_events"]) {
    await db.query(`delete from public.${t} where user_id = any ($1::uuid[])`, [[A, B]]);
  }
  await db.query("delete from public.dishes where dish_id like $1", [`${PREFIX}%`]); // dietary rows cascade
}

describe("My version on the local stack (AC-08-26, AC-08-16; #254)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("saved and read through the app's own code as the signed-in user", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;
    let labelsBefore: string;

    const depsA = () => supabaseMyVersionDeps(asA, catalog, {});
    const depsB = () => supabaseMyVersionDeps(asB, catalog, {});
    const saveA = (dishId: string, ingredients: string[]) =>
      myVersionPut(put({ dishId, adjustments: [AIR_FRYER], recipe: recipe(ingredients) }), depsA());
    const rowsOf = async (userId: string) =>
      (
        await db.query<{ user_id: string; version_id: string; recipe: unknown; adjustments: unknown; saved_at: Date }>(
          "select user_id::text, version_id, recipe, adjustments, saved_at from public.my_versions where user_id = $1",
          [userId],
        )
      ).rows;

    beforeAll(async () => {
      db = await connectDb();
      await cleanup(db);
      await seedSafeDish(db);
      labelsBefore = await catalogLabels(db);
      asA = await signedInClient("A");
      asB = await signedInClient("B");
    }, 60_000);

    beforeEach(async () => {
      // No rules and no skip terms until a test adds them "after saving".
      await saveRules(asA, A, []);
      await saveRules(asB, B, []);
      await saveSkipTerms(asA, A, []);
      await db.query("delete from public.my_versions where user_id = any ($1::uuid[])", [[A, B]]);
    });

    afterAll(async () => {
      if (db) {
        await cleanup(db);
        await db.end();
      }
    });

    it("stores one row per user and version_id, with every column My version reads non-null", async () => {
      expect((await saveA(SAFE_ID, ["onion", "chickpeas"])).status).toBe(200);
      expect((await saveA(SAFE_ID, ["onion", "crisp chickpeas"])).status).toBe(200);
      const rows = await rowsOf(A);
      expect(rows).toHaveLength(1);
      expect(rows[0].user_id).toBe(A);
      expect(rows[0].version_id).toBe(SAFE_ID);
      expect(rows[0].recipe).not.toBeNull();
      expect(rows[0].adjustments).not.toBeNull();
      expect(rows[0].saved_at).not.toBeNull();
      expect(JSON.stringify(rows[0].recipe)).toContain("crisp chickpeas");
    });

    it("reads back as My version with its changes", async () => {
      await saveA(SAFE_ID, ["onion", "chickpeas"]);
      const answer = await showMyVersion(A, SAFE_ID, depsA());
      expect(answer).toMatchObject({ status: "ok", myVersion: true, adjustments: [AIR_FRYER] });
      if (answer.status !== "ok") return;
      expect(answer.recipe.ingredients.map((i) => i.name)).toEqual(["onion", "chickpeas"]);
    });

    it("is per user: another user neither sees nor changes it, and keeps their own", async () => {
      await saveA(SAFE_ID, ["user A onion"]);
      expect(await showMyVersion(B, SAFE_ID, depsB())).toEqual({ status: "none" });

      await myVersionPut(put({ dishId: SAFE_ID, adjustments: [AIR_FRYER], recipe: recipe(["user B onion"]) }), depsB());
      const a = await showMyVersion(A, SAFE_ID, depsA());
      const b = await showMyVersion(B, SAFE_ID, depsB());
      expect(JSON.stringify(a)).toContain("user A onion");
      expect(JSON.stringify(a)).not.toContain("user B onion");
      expect(JSON.stringify(b)).toContain("user B onion");
      expect(JSON.stringify(b)).not.toContain("user A onion");
      expect((await rowsOf(A)).map((r) => r.user_id)).toEqual([A]);
      expect((await rowsOf(B)).map((r) => r.user_id)).toEqual([B]);
    });

    it("never changes the base dish's catalog row or labels", async () => {
      await saveA(SAFE_ID, ["onion", "chickpeas"]);
      await showMyVersion(A, SAFE_ID, depsA());
      expect(await catalogLabels(db)).toBe(labelsBefore);
    });

    it("row level security: user B cannot read, add, change or delete user A's row", async () => {
      await saveA(SAFE_ID, ["user A onion"]);
      const read = await asB.from("my_versions").select("*").eq("user_id", A);
      expect(read.error).toBeNull();
      expect(read.data).toEqual([]);

      const insert = await asB
        .from("my_versions")
        .insert({ user_id: A, version_id: SESAME_UNKNOWN_ID, adjustments: {}, recipe: { steps: [] } });
      expect(insert.error).not.toBeNull();

      await asB.from("my_versions").update({ recipe: { steps: ["Changed by B."] } }).eq("user_id", A);
      await asB.from("my_versions").delete().eq("user_id", A);
      const rows = await rowsOf(A);
      expect(rows).toHaveLength(1);
      expect(rows[0].version_id).toBe(SAFE_ID);
      expect(JSON.stringify(rows[0].recipe)).toContain("user A onion");
      expect(JSON.stringify(rows[0].recipe)).not.toContain("Changed by B.");
    });

    describe("[safety] re-checked against the user's current rules every time it is shown", () => {
      it("a rule added after saving hides a saved recipe that breaks it", async () => {
        expect((await saveA(SAFE_ID, ["onion", "shrimp"])).status).toBe(200);
        expect(await showMyVersion(A, SAFE_ID, depsA())).toMatchObject({ status: "ok", myVersion: true });

        await saveRules(asA, A, ["shellfish_free"]);
        const answer = await showMyVersion(A, SAFE_ID, depsA());
        expect(answer).not.toMatchObject({ myVersion: true });
        expect(JSON.stringify(answer)).not.toMatch(/shrimp/i);
      });

      it("a rule added after saving that the dish has unknown composition for hides the dish and its My version", async () => {
        expect((await saveA(SESAME_UNKNOWN_ID, ["noodles", "spring onion"])).status).toBe(200);
        expect(await showMyVersion(A, SESAME_UNKNOWN_ID, depsA())).toMatchObject({ status: "ok", myVersion: true });

        await saveRules(asA, A, ["sesame_free"]);
        const answer = await showMyVersion(A, SESAME_UNKNOWN_ID, depsA());
        expect(answer).toEqual({ status: "not_eligible" });
        expect(JSON.stringify(answer)).not.toContain("spring onion");
      });

      it("a rule added after saving hides a saved recipe with an ingredient that cannot be read for it", async () => {
        expect((await saveA(SAFE_ID, ["onion", UNREADABLE])).status).toBe(200);
        await saveRules(asA, A, ["soy_free"]);
        const answer = await showMyVersion(A, SAFE_ID, depsA());
        expect(answer).not.toMatchObject({ myVersion: true });
        expect(JSON.stringify(answer)).not.toContain(UNREADABLE);
      });

      it("a skip term added after saving hides a saved recipe that uses it", async () => {
        expect((await saveA(SAFE_ID, ["onion", "cilantro"])).status).toBe(200);
        await saveSkipTerms(asA, A, ["cilantro"]);
        const answer = await showMyVersion(A, SAFE_ID, depsA());
        expect(answer).not.toMatchObject({ myVersion: true });
        expect(JSON.stringify(answer)).not.toMatch(/cilantro/i);
      });

      it("a saved recipe that breaks a current rule is never written", async () => {
        await saveRules(asA, A, ["shellfish_free"]);
        expect((await saveA(SAFE_ID, ["onion", "prawn"])).status).toBe(409);
        expect(await rowsOf(A)).toEqual([]);
      });
    });
  });
});
