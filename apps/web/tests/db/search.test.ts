/**
 * Issue #52: dish and place search end to end through the Data API, the way GET /api/search/dishes and
 * GET /api/search/places run it (src/server/search/supabase-deps.ts): the signed-in user's client reads the catalog
 * tables (one select policy for signed-in users) and the user's own homes (row level security); a signed-out
 * visitor gets 401. Matching rules themselves are unit-tested in src/server/search/*.test.ts.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { dishSearchResponse, placeSearchResponse } from "../../src/server/search/handlers";
import { supabaseSearchDeps } from "../../src/server/search/supabase-deps";
import { apiClient, connectDb, hasStack, insertAsOwner, required, signedInClient, TEST_USERS } from "./helpers";

// An unassigned ISO 3166 code and a dish id no catalog uses, so the test rows never meet real ones.
const PLACE = "XS";
const DISH = "ZZ-XS-952";
const DIMENSIONS = [
  "sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat", "warm_earthy_spice",
  "herbaceous_green", "allium_pungent", "hardness", "elasticity", "fracturability", "adhesiveness_viscosity",
  "serving_temp", "funky_ferment", "bitter",
];

const PLACE_ROW = {
  iso2: PLACE, display_name: "Search Test Land", display_name_source: "place_overrides", flag_emoji: "🇽🇸",
  cuisine_region: null, alt_names: ["Testonia"], n_catalog_dishes: 1, n_catalog_mains: 1, n_wc_dishes: 0,
  n_wd_items: 0,
};
const DISH_ROW = {
  dish_id: DISH, concept_id: "ZZ-XS-952", source: "catalog", catalog_source: "flavor_hunter_catalog", batch: null,
  canonical_name: "Zyxqua stew", variant_label: "Harbour", name_norm: "zyxqua stew", region: "Test",
  subregion: null, country_code: PLACE, meal_role: "main", course_group: "main", is_gated: false,
  is_eligible_after_consensus: true, rating_source: "llm_draft", label_version: "test",
  ...Object.fromEntries(DIMENSIONS.map((d) => [d, 0.5])),
  hidden_ingredient_risks: null, flavour_grammar: JSON.stringify({ base: [], body: [], accent: [] }),
  numbing_level: 0, numbing_is_optional: false, numbing_ingredients: [], numbing_level_source: "ingredient_lexicon",
  numbing_level_version: "test", make_time_min: null, make_time_min_source: "unlabelled", make_time_min_version: null,
  home_make_difficulty: null, home_make_difficulty_source: "unlabelled", home_make_difficulty_version: null,
  eat_out_us: null, eat_out_us_source: "unlabelled", eat_out_us_version: null, native_name_candidates: "[]",
};
const ALIAS_ROW = {
  dish_id: DISH, alias: "Qwzxy pot", alias_norm: "qwzxy pot", language: null, source: "worldcuisines_alias",
  external_id: "0", match_tier: "exact", licence: "none stated", is_displayable: false,
};

const insert = (db: pg.Client, name: string, row: Record<string, unknown>) =>
  insertAsOwner(db, { schema: "public", name, qualified: `public.${name}` }, row);

async function cleanUp(db: pg.Client): Promise<void> {
  await db.query("delete from public.user_homes where user_id = $1 and place_code = $2", [TEST_USERS.A.id, PLACE]);
  await db.query("delete from public.dishes where dish_id = $1", [DISH]); // aliases cascade
  await db.query("delete from public.places where iso2 = $1", [PLACE]);
}

const url = (path: string) => new URL(`http://localhost${path}`);

describe("search endpoints", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;

    beforeAll(async () => {
      db = await connectDb();
      await cleanUp(db);
      await db.query("begin");
      await insert(db, "places", PLACE_ROW);
      await insert(db, "dishes", DISH_ROW);
      await insert(db, "dish_aliases", ALIAS_ROW);
      await db.query("commit");
      await db.query("insert into public.user_homes (user_id, place_code, position) values ($1, $2, 99)", [
        TEST_USERS.A.id,
        PLACE,
      ]);
    });

    afterAll(async () => {
      if (!db) return;
      await cleanUp(db);
      await db.end();
    });

    it("finds a catalog dish by name, alias and, with a matching home, a misspelling", async () => {
      const deps = supabaseSearchDeps(await signedInClient("A"));
      const exact = await (await dishSearchResponse(url("/api/search/dishes?q=zyxqua%20stew"), deps)).json();
      expect(exact.confident).toBe(true);
      expect(exact.results).toContainEqual({
        dishId: DISH,
        name: "Zyxqua stew",
        variantLabel: "Harbour",
        place: { iso2: PLACE, displayName: "Search Test Land", flag: "🇽🇸" },
        tier: "exact",
      });

      const alias = await (await dishSearchResponse(url("/api/search/dishes?q=qwzxy%20pot"), deps)).json();
      expect(alias.results[0]).toMatchObject({ dishId: DISH, tier: "alias" });
      expect(JSON.stringify(alias)).not.toContain("Qwzxy");

      // user A's homes include XS (read through row level security), so the fuzzy match counts
      const fuzzy = await (await dishSearchResponse(url("/api/search/dishes?q=zyxqua%20stw"), deps)).json();
      expect(fuzzy.results[0]).toMatchObject({ dishId: DISH, tier: "fuzzy_high" });
    });

    it("does not count the misspelling for a user without that home", async () => {
      const deps = supabaseSearchDeps(await signedInClient("B"));
      const body = await (await dishSearchResponse(url("/api/search/dishes?q=zyxqua%20stw"), deps)).json();
      expect(body.results.map((r: { dishId: string }) => r.dishId)).not.toContain(DISH);
    });

    it("finds a place by an alternative name and shows its display name", async () => {
      const deps = supabaseSearchDeps(await signedInClient("A"));
      const body = await (await placeSearchResponse(url("/api/search/places?q=testonia"), deps)).json();
      expect(body.results).toEqual([{ iso2: PLACE, displayName: "Search Test Land", flag: "🇽🇸" }]);
    });

    it("refuses a signed-out visitor", async () => {
      const deps = supabaseSearchDeps(apiClient());
      expect((await dishSearchResponse(url("/api/search/dishes?q=zyxqua"), deps)).status).toBe(401);
      expect((await placeSearchResponse(url("/api/search/places?q=test"), deps)).status).toBe(401);
    });
  });
});
