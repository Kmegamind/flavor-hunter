/**
 * Issue #365 (docs/features/08-ai.md AC-08-27; 11-data-model.md AC-11-63): the app reads the two columns the pipeline
 * publishes for native names, once per catalog load:
 * - `dishes.native_name_none` -> `Dish.nativeNameNone` (boolean; a row read before the migration, without the
 *   column, maps to false);
 * - `dish_search_names.native_rank` -> `CatalogNativeName.nativeRank` (enrichment) and `DishSearchNameRow.native_rank`
 *   (search), read together with `source`, so both surfaces can choose the same row.
 *
 * Synthetic dishes only (Testland, invented names). Native text is written as Unicode escapes.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type Dish } from "../../engine/types";
import { supabaseEnrichDeps } from "../ai/enrich/supabase-deps";
import { getDishIndex, type CatalogReader } from "../search/catalog";
import { searchDishes } from "../search/dishes";
import { dishFromRow, supabaseCatalogSource, type DishRow } from "./snapshot";

const TRAD = "\u6ef7\u8089\u98ef";
const SIMP = "\u5364\u8089\u996d";

function dishRow(overrides: Record<string, unknown> = {}): DishRow {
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
  } as unknown as DishRow;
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

const noneOf = (d: Dish) => (d as Dish & { nativeNameNone?: boolean }).nativeNameNone;

describe("catalog snapshot carries native_name_none (AC-08-27)", () => {
  it("maps native_name_none to Dish.nativeNameNone, and a missing value to false", () => {
    expect(noneOf(dishFromRow(dishRow({ native_name_none: true })))).toBe(true);
    expect(noneOf(dishFromRow(dishRow({ native_name_none: false })))).toBe(false);
    expect(noneOf(dishFromRow(dishRow()))).toBe(false);
  });

  it("selects native_name_none from public.dishes once per load", async () => {
    const { client, columnsOf } = fakeSupabase({
      engine_config: { version: "v1", config: { ...DEFAULT_ENGINE_CONFIG, version: "v1" } },
      dishes: [dishRow({ native_name_none: true })],
      region_priors: [],
    });
    const snapshot = await supabaseCatalogSource(client).load();
    expect(columnsOf("dishes")).toContain("native_name_none");
    expect(noneOf(snapshot.dishById.get("XT-001/ref")!)).toBe(true);
  });
});

describe("enrichment reads native_rank (AC-08-27)", () => {
  it("selects native_rank and passes it on as nativeRank", async () => {
    const { client, columnsOf } = fakeSupabase({
      dish_search_names: [
        { dish_id: "XT-001/ref", name: TRAD, lang: "zh-Hant", source: "wikidata", native_rank: 2 },
        { dish_id: "XT-001/ref", name: SIMP, lang: "zh-Hans", source: "catalog", native_rank: 1 },
      ],
    });
    const deps = supabaseEnrichDeps(client);
    const got = await deps.catalogNativeNames(["XT-001/ref"]);
    expect(columnsOf("dish_search_names")).toContain("native_rank");
    const list = [...(got.get("XT-001/ref") ?? [])] as { name: string; nativeRank?: number | null; source: string }[];
    expect(list.map((n) => [n.name, n.source, n.nativeRank]).sort()).toEqual(
      [
        [TRAD, "wikidata", 2],
        [SIMP, "catalog", 1],
      ].sort(),
    );
  });
});

describe("search reads native_rank and source (AC-08-27)", () => {
  it("selects both and shows the rank-1 native name for a pinyin match", async () => {
    const { client, columnsOf } = fakeSupabase({
      dishes: [{ dish_id: "XT-001/ref", canonical_name: "Test pork rice", variant_label: null, country_code: "XT", region_tile_hue: null, source: "catalog" }],
      dish_aliases: [],
      dish_search_names: [
        { dish_id: "XT-001/ref", name: "Test pork rice", lang: "en", kind: "english", source: "catalog", native_rank: null },
        { dish_id: "XT-001/ref", name: TRAD, lang: "zh-Hant", kind: "native", source: "wikidata", native_rank: 2 },
        { dish_id: "XT-001/ref", name: SIMP, lang: "zh-Hans", kind: "native", source: "catalog", native_rank: 1 },
        { dish_id: "XT-001/ref", name: "lu rou fan", lang: "zh-Latn-pinyin", kind: "variant", source: "generated", native_rank: null },
      ],
    });
    const index = await getDishIndex(client as unknown as CatalogReader);
    expect(columnsOf("dish_search_names")).toEqual(expect.arrayContaining(["native_rank", "source"]));
    const hit = searchDishes(index, "lu rou fan", { homes: [] }).results.find((r) => r.dishId === "XT-001/ref");
    expect(hit?.native).toEqual({ name: SIMP, lang: "zh-Hans" });
  });
});
