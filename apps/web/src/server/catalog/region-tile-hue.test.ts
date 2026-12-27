/**
 * Issue #235 (AC-11-41, serving AC-02-38): every surface that draws a dish tile takes the tile's hue from the dish's
 * catalog `region_tile_hue` (seeded per cuisine region, published on `public.dishes`), so two dishes of one region
 * show the same tile colour. A dish with no catalog row (a custom dish, an AI lookup not in the catalog) or no
 * `region_tile_hue` keeps the per-place hash used before: `tileHue(tileSeed(countryCode, name))`. Saturation and
 * lightness stay the `--tile-saturation` / `--tile-lightness` tokens (DESIGN 4.6; the hue colours the tile only).
 *
 * The interface these tests fix (camelCase of the column, as every other catalog field):
 * - `Dish.regionTileHue`, `TodayDishView.regionTileHue`, `LedgerDish.regionTileHue`,
 *   `CatalogFavouriteDish.regionTileHue`, `Suggestion.regionTileHue`, `DishSearchItem.regionTileHue`:
 *   `number | null` (optional on views built elsewhere);
 * - `dishTileHue(regionTileHue, countryCode, name)` in features/onboarding/favourites/card.ts: the one helper.
 *
 * Synthetic dishes only (Testland and invented names); no row from any staged or real data file.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { eligible } from "../../engine/eligibility/eligibility";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type Dish } from "../../engine/types";
import { dishFromRow, supabaseCatalogSource, type DishRow } from "../../server/catalog/snapshot";
import type { EligibleDish } from "../../server/eligibility/service";
import { favouriteCards, type CatalogFavouriteDish, type FavouritesDeps } from "../../server/favourites/favourites";
import { supabaseFavouritesDeps } from "../../server/favourites/supabase-deps";
import { loadLedgerList, type LedgerDeps, type LedgerDish } from "../../server/ledger/ledger";
import { supabaseLedgerDeps } from "../../server/ledger/supabase-deps";
import { placeIndex } from "../../server/places/places";
import { buildDishIndex } from "../../server/search/dishes";
import { dishSearchResponse, type SearchDeps } from "../../server/search/handlers";
import { swipeDeck, type SwipeEligibility } from "../../server/swipe/cards";
import { dishView, type TodayPickView } from "../../server/today/picks";
import { suggestionCard, type Suggestion } from "../../features/onboarding/favourites/api";
import * as card from "../../features/onboarding/favourites/card";
import { tileHue, tileSeed } from "../../features/onboarding/favourites/card";
import { todayCardModel } from "../../features/today/card-model";

/** The per-place hash used before AC-11-41 (the fallback). */
const hashed = (countryCode: string | null, name: string) => tileHue(tileSeed(countryCode, name));
/** A region hue that differs from the fallback hash, so a test cannot pass by hashing. */
const regionHueFor = (countryCode: string | null, name: string) => (hashed(countryCode, name) + 180) % 360;

const PLACES = placeIndex([
  { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] },
  { iso2: "XU", display_name: "Otherland", flag_emoji: null, alt_names: [] },
]);

// ------------------------------------------------------------------------------------------------ the one helper

describe("dishTileHue (AC-11-41)", () => {
  const dishTileHue = (card as Record<string, unknown>).dishTileHue as
    | ((regionTileHue: number | null | undefined, countryCode: string | null | undefined, name: string) => number)
    | undefined;

  it("exists next to tileHue and tileSeed", () => {
    expect(typeof dishTileHue).toBe("function");
  });

  it("uses the catalog region hue when there is one, including 0 and 359", () => {
    expect(dishTileHue?.(137, "XT", "Test rice")).toBe(137);
    expect(dishTileHue?.(0, "XT", "Test rice")).toBe(0);
    expect(dishTileHue?.(359, null, "Test rice")).toBe(359);
  });

  it("falls back to the per-place hash, else the name hash, without a region hue", () => {
    expect(dishTileHue?.(null, "XT", "Test rice")).toBe(hashed("XT", "Test rice"));
    expect(dishTileHue?.(undefined, null, "Grandma soup")).toBe(hashed(null, "Grandma soup"));
  });
});

// ------------------------------------------------------------------------------------------------ catalog loader

function dishRow(overrides: Partial<DishRow> = {}): DishRow {
  return {
    dish_id: "XT-001/ref",
    concept_id: "XT-001",
    source: "catalog",
    batch: "b01",
    canonical_name: "Test rice",
    variant_label: null,
    region: "Testregion",
    subregion: "National",
    country_code: "XT",
    meal_role: "main",
    is_gated: false,
    is_eligible_after_consensus: true,
    rating_source: "llm_draft",
    label_version: "v-test",
    ...(Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.5])) as Record<string, number>),
    hidden_ingredient_risks: null,
    flavour_grammar: { base: [], body: [{ ingredient: "rice", prominence: 0.8, drives: [] }], accent: [] },
    numbing_level: 0,
    make_time_min: 20,
    home_make_difficulty: 1,
    eat_out_us: 3,
    dish_dietary: DIETARY_RULES.map((rule) => ({ rule, status: "compatible" })),
    ...overrides,
  } as DishRow;
}

/** A fake Supabase client: every query of `table` resolves to `data[table]`; each select's columns are recorded. */
function fakeSupabase(data: Record<string, unknown>) {
  const selects: Record<string, string[]> = {};
  const client = {
    from(table: string) {
      const result = { data: data[table] ?? [], error: null };
      const chain: Record<string, unknown> = {
        select(columns: string) {
          (selects[table] ??= []).push(columns);
          return chain;
        },
        eq: () => chain,
        in: () => chain,
        order: () => chain,
        range: async () => result,
        maybeSingle: async () => result,
        then: (ok: (r: unknown) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, fail),
      };
      return chain;
    },
  };
  const columnsOf = (table: string) => (selects[table] ?? []).join(",").split(",").map((c) => c.trim());
  return { client: client as never, columnsOf };
}

describe("catalog snapshot carries region_tile_hue (AC-11-41)", () => {
  it("maps region_tile_hue to Dish.regionTileHue, and a missing value to null", () => {
    expect(dishFromRow(dishRow({ region_tile_hue: 137 })).regionTileHue).toBe(137);
    expect(dishFromRow(dishRow({ region_tile_hue: null })).regionTileHue).toBeNull();
  });

  it("selects region_tile_hue from public.dishes", async () => {
    const { client, columnsOf } = fakeSupabase({
      engine_config: { version: "v1", config: { ...DEFAULT_ENGINE_CONFIG, version: "v1" } },
      dishes: [dishRow({ region_tile_hue: 137 })],
      region_priors: [],
    });
    const snapshot = await supabaseCatalogSource(client).load();
    expect(columnsOf("dishes")).toContain("region_tile_hue");
    expect(snapshot.dishById.get("XT-001/ref")?.regionTileHue).toBe(137);
  });
});

// ------------------------------------------------------------------------------------------------------- Today

const todayPick = (dish: Partial<TodayPickView["dish"]>): TodayPickView =>
  ({
    slot: 1,
    segment: "cook",
    tag: null,
    isHomePick: false,
    dietaryRules: [],
    notes: [],
    dish: {
      dishId: "XT-001/ref",
      name: "Test rice",
      variantLabel: null,
      countryCode: "XT",
      region: "Testregion",
      mealRole: "main",
      makeTimeMin: 20,
      homeMakeDifficulty: 1,
      eatOutUs: 3,
      hiddenIngredientRisks: null,
      ...dish,
    },
  }) as TodayPickView;

const TODAY_PLACES = [{ iso2: "XT", displayName: "Testland", flag: null }];

describe("Today card (AC-11-41)", () => {
  it("dishView passes the catalog region hue to the card", () => {
    const view = dishView(makeDish({ regionTileHue: 137 } as Partial<Dish>));
    expect((view as { regionTileHue?: number | null }).regionTileHue).toBe(137);
  });

  it("tints the tile with the dish's region hue, so two dishes of one region match", () => {
    const hue = regionHueFor("XT", "Test rice");
    const a = todayCardModel(todayPick({ regionTileHue: hue } as never), TODAY_PLACES);
    const b = todayCardModel(
      todayPick({ dishId: "XU-001/ref", name: "Other stew", countryCode: "XU", regionTileHue: hue } as never),
      TODAY_PLACES,
    );
    expect(a.tileHue).toBe(hue);
    expect(b.tileHue).toBe(hue);
  });

  it("keeps the per-place hash when the pick has no region hue", () => {
    expect(todayCardModel(todayPick({ regionTileHue: null } as never), TODAY_PLACES).tileHue).toBe(
      hashed("XT", "Test rice"),
    );
    expect(todayCardModel(todayPick({}), TODAY_PLACES).tileHue).toBe(hashed("XT", "Test rice"));
  });
});

// ------------------------------------------------------------------------------------------------------- Swipe

function eligibilityOf(list: readonly Dish[]): SwipeEligibility {
  const rules = makeRules();
  const passed = list.flatMap((dish): EligibleDish[] => {
    const result = eligible(dish, rules);
    return result.ok ? [{ dish, notes: result.notes }] : [];
  });
  return { rules, dishById: new Map(passed.map((e) => [e.dish.dishId, e])) };
}

const swipeCard = (position: number, dishId: string) => ({ position, dishId, mealRole: "main" as const, action: null });

describe("Swipe card (AC-11-41; server/swipe/cards.ts hashed countryCode ?? region before)", () => {
  it("tints the tile with the dish's region hue, the same for two dishes of one region", () => {
    const hue = regionHueFor("XT", "Test rice");
    const deck = swipeDeck(
      [swipeCard(1, "S-1"), swipeCard(2, "S-2")],
      eligibilityOf([
        makeDish({ dishId: "S-1", canonicalName: "Test rice", countryCode: "XT", regionTileHue: hue } as Partial<Dish>),
        makeDish({ dishId: "S-2", canonicalName: "Other stew", countryCode: "XU", regionTileHue: hue } as Partial<Dish>),
      ]),
      PLACES,
    );
    expect(deck.map((c) => c.card.tileHue)).toEqual([hue, hue]);
  });

  it("falls back to the place-code hash, else the dish-name hash (not the region name), without a region hue", () => {
    const deck = swipeDeck(
      [swipeCard(1, "S-3"), swipeCard(2, "S-4")],
      eligibilityOf([
        makeDish({ dishId: "S-3", canonicalName: "Test rice", countryCode: "XT", regionTileHue: null } as Partial<Dish>),
        makeDish({
          dishId: "S-4",
          canonicalName: "Placeless stew",
          countryCode: null,
          region: "Testregion",
          regionTileHue: null,
        } as Partial<Dish>),
      ]),
      PLACES,
    );
    expect(deck[0].card.tileHue).toBe(hashed("XT", "Test rice"));
    expect(deck[1].card.tileHue).toBe(hashed(null, "Placeless stew"));
  });
});

// ------------------------------------------------------------------------------------------------- Favourites

const flavour = () => Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.2])) as Dish["flavour"];

describe("favourites rows (AC-11-41)", () => {
  const CUSTOM_ID = "6f1c2a52-8a7b-4c35-9d0e-6d8a3a1b2c3d";
  const deps = (dish: CatalogFavouriteDish): FavouritesDeps =>
    ({
      userId: async () => "user-1",
      catalogDishes: async (ids: readonly string[]) => [dish].filter((d) => ids.includes(d.dishId)),
      customDishes: async () => [
        {
          id: CUSTOM_ID,
          name: "Grandma soup",
          countryCode: "XT",
          flavourGrammar: { base: [], body: [], accent: [] },
          flavour: flavour(),
          source: "llm_lookup",
          createdAt: "2026-12-18T00:00:00.000Z",
        },
      ],
      places: async () => PLACES,
      logEvent: vi.fn(async () => {}),
    }) as unknown as FavouritesDeps;

  it("a catalog favourite takes its region hue; a custom dish keeps the per-place hash", async () => {
    const hue = regionHueFor("XT", "Test rice");
    const dish = {
      dishId: "XT-001/ref",
      name: "Test rice",
      variantLabel: null,
      countryCode: "XT",
      region: "Testregion",
      flavour: flavour(),
      regionTileHue: hue,
    } as CatalogFavouriteDish;
    const [catalog, custom] = await favouriteCards(deps(dish), "user-1", [
      { dishId: "XT-001/ref" },
      { customDishId: CUSTOM_ID },
    ]);
    expect(catalog?.tileHue).toBe(hue);
    expect(custom?.tileHue).toBe(hashed("XT", "Grandma soup"));
  });

  it("the favourites loader selects region_tile_hue and maps it", async () => {
    const { client, columnsOf } = fakeSupabase({ dishes: [dishRow({ region_tile_hue: 137 })] });
    const [dish] = await supabaseFavouritesDeps(client).catalogDishes(["XT-001/ref"]);
    expect(columnsOf("dishes")).toContain("region_tile_hue");
    expect((dish as { regionTileHue?: number | null }).regionTileHue).toBe(137);
  });

  it("a search suggestion row takes its region hue; without one it keeps the per-place hash", () => {
    const hue = regionHueFor("XT", "Test rice");
    const s = {
      dishId: "XT-001/ref",
      name: "Test rice",
      variantLabel: null,
      place: { iso2: "XT", displayName: "Testland", flag: null },
      tier: "exact",
    } as Suggestion;
    expect(suggestionCard({ ...s, regionTileHue: hue } as Suggestion).tileHue).toBe(hue);
    expect(suggestionCard({ ...s, regionTileHue: null } as Suggestion).tileHue).toBe(hashed("XT", "Test rice"));
  });
});

// ---------------------------------------------------------------------------------------------------- Search

describe("dish search results carry the region hue (AC-11-41)", () => {
  it("returns regionTileHue from the catalog row, null when the row has none", async () => {
    const index = buildDishIndex(
      [
        { dish_id: "XT-001/ref", canonical_name: "Test rice", variant_label: null, country_code: "XT", region_tile_hue: 137 },
        { dish_id: "XT-002/ref", canonical_name: "Test rice cake", variant_label: null, country_code: "XT" },
      ] as never,
      [],
    );
    const deps: SearchDeps = {
      userId: async () => "user-1",
      homes: async () => [],
      dishIndex: async () => index,
      places: async () => PLACES,
    } as unknown as SearchDeps;
    const res = await dishSearchResponse(new URL("http://localhost/api/search/dishes?q=test%20rice"), deps);
    const body = (await res.json()) as { results: { dishId: string; regionTileHue?: number | null }[] };
    const byId = new Map(body.results.map((r) => [r.dishId, r]));
    expect(byId.get("XT-001/ref")?.regionTileHue).toBe(137);
    expect(byId.get("XT-002/ref")?.regionTileHue ?? null).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------- Ledger

describe("My Taste ledger rows (AC-11-41)", () => {
  it("tint a row's tile with the dish's region hue, else the per-place hash", async () => {
    const hue = regionHueFor("XT", "Test rice");
    const dishes: Record<string, LedgerDish> = {
      "d-hue": { name: "Test rice", countryCode: "XT", region: "Testregion", regionTileHue: hue } as LedgerDish,
      "d-none": { name: "Test pie", countryCode: null, region: "Testregion", regionTileHue: null } as LedgerDish,
    };
    const deps = {
      signals: async () => [
        { id: "s1", kind: "negative", dishId: "d-hue", source: "swipe", createdAt: "2026-12-02T10:00:00.000Z", undoneAt: null },
        { id: "s2", kind: "negative", dishId: "d-none", source: "swipe", createdAt: "2026-12-01T10:00:00.000Z", undoneAt: null },
      ],
      dishes: async (ids: readonly string[]) =>
        new Map(ids.filter((id) => id in dishes).map((id) => [id, dishes[id]] as const)),
      places: async () => PLACES,
      eligibility: {} as LedgerDeps["eligibility"],
      logEvent: vi.fn(async () => {}),
    } as unknown as LedgerDeps;
    const rows = await loadLedgerList(deps, "u1", "not_for_me");
    expect(rows.map((r) => [r.dishId, r.tileHue])).toEqual([
      ["d-hue", hue],
      ["d-none", hashed(null, "Test pie")],
    ]);
  });

  it("the ledger loader selects region_tile_hue and maps it", async () => {
    const { client, columnsOf } = fakeSupabase({
      dishes: [{ dish_id: "XT-001/ref", canonical_name: "Test rice", country_code: "XT", region: "Testregion", region_tile_hue: 137 }],
    });
    const map = await supabaseLedgerDeps(client).dishes(["XT-001/ref"]);
    expect(columnsOf("dishes")).toContain("region_tile_hue");
    expect((map.get("XT-001/ref") as { regionTileHue?: number | null } | undefined)?.regionTileHue).toBe(137);
  });
});

// ---------------------------------------------------------------------------------------------------- Tokens

describe("tile tokens unchanged (AC-11-41: the hue goes on the tile only)", () => {
  it("keeps --tile-saturation and --tile-lightness for light and dark", () => {
    const css = readFileSync(new URL("../../app/tokens.css", import.meta.url), "utf8");
    const values = (name: string) => [...css.matchAll(new RegExp(`${name}:\\s*([^;]+);`, "g"))].map((m) => m[1].trim());
    expect(values("--tile-saturation")).toEqual(["92%", "24%"]);
    expect(values("--tile-lightness")).toEqual(["95%", "17%"]);
    expect(css).not.toMatch(/--tile-hue\s*:/);
  });
});
