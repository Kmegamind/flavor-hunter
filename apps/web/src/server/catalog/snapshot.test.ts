/**
 * Issue #49: the pure half of the catalog snapshot (row mapping into the engine's types, and the per-engine_version
 * cache). The database half, against the local Supabase stack, is tests/db/catalog-snapshot.test.ts (the same
 * split as the onboarding repository, #32).
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type Dish } from "../../engine/types";
import {
  buildCatalogSnapshot,
  createCatalogCache,
  dishFromRow,
  type CatalogRows,
  type CatalogSnapshot,
  type CatalogSource,
  type DishRow,
} from "./snapshot";

function dishRow(overrides: Partial<DishRow> = {}): DishRow {
  return {
    dish_id: "EA-JP-001/ref",
    concept_id: "EA-JP-001",
    source: "catalog",
    batch: "b01",
    canonical_name: "Oyakodon",
    variant_label: null,
    region: "Japan",
    subregion: "National",
    country_code: "JP",
    meal_role: "main",
    is_gated: false,
    is_eligible_after_consensus: true,
    rating_source: "llm_draft",
    label_version: "v2.0.2-draft",
    ...(Object.fromEntries(FLAVOUR_DIMENSIONS.map((d, i) => [d, i / 20])) as Record<string, number>),
    hidden_ingredient_risks: "Dashi contains fish",
    flavour_grammar: {
      base: [{ ingredient: "dashi", prominence: 0.6, drives: ["umami", "not_a_dimension"] }],
      body: [
        { ingredient: "chicken", prominence: 0.9, drives: ["umami"] },
        { ingredient: "egg", prominence: 0.8, drives: ["richness"], optional: false },
      ],
      accent: [{ ingredient: "mitsuba", prominence: 0.1, drives: ["herbaceous_green"], optional: true }],
    },
    numbing_level: 0,
    make_time_min: 25,
    home_make_difficulty: 1,
    eat_out_us: 3,
    dish_dietary: DIETARY_RULES.map((rule) => ({ rule, status: "compatible" })),
    ...overrides,
  } as DishRow;
}

describe("dishFromRow", () => {
  it("maps a dishes row and its dish_dietary rows into the engine's Dish shape", () => {
    const dish = dishFromRow(
      dishRow({
        dish_dietary: [
          ...DIETARY_RULES.filter((r) => r !== "vegan").map((rule) => ({ rule, status: "compatible" })),
          { rule: "vegan", status: "not_compatible" },
        ],
      }),
    );
    const expected: Dish = {
      dishId: "EA-JP-001/ref",
      conceptId: "EA-JP-001",
      source: "catalog",
      batch: "b01",
      canonicalName: "Oyakodon",
      variantLabel: null,
      // Issue #300 (AC-11-44, AC-02-14): read once into the snapshot; null when the catalog has no note.
      versionNote: null,
      region: "Japan",
      subregion: "National",
      countryCode: "JP",
      mealRole: "main",
      isGated: false,
      isEligibleAfterConsensus: true,
      ratingSource: "llm_draft",
      labelVersion: "v2.0.2-draft",
      flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d, i) => [d, i / 20])) as Dish["flavour"],
      dietary: { ...Object.fromEntries(DIETARY_RULES.map((r) => [r, "compatible"])), vegan: "not_compatible" } as Dish["dietary"],
      hiddenIngredientRisks: "Dashi contains fish",
      flavourGrammar: {
        base: [{ ingredient: "dashi", prominence: 0.6, drives: ["umami"], optional: false }],
        body: [
          { ingredient: "chicken", prominence: 0.9, drives: ["umami"], optional: false },
          { ingredient: "egg", prominence: 0.8, drives: ["richness"], optional: false },
        ],
        accent: [{ ingredient: "mitsuba", prominence: 0.1, drives: ["herbaceous_green"], optional: true }],
      },
      numbingLevel: 0,
      makeTimeMin: 25,
      homeMakeDifficulty: 1,
      eatOutUs: 3,
      // #365 (AC-08-27): a row without native_name_none maps to false
      nativeNameNone: false,
    };
    expect(dish).toEqual(expected);
  });

  it("treats a rule with no dish_dietary row, or a status it does not know, as unknown (hidden, never compatible)", () => {
    const dish = dishFromRow(
      dishRow({
        dish_dietary: [
          { rule: "vegetarian", status: "compatible" },
          { rule: "halal", status: "probably_fine" },
        ],
      }),
    );
    expect(dish.dietary.vegetarian).toBe("compatible");
    expect(dish.dietary.halal).toBe("unknown");
    for (const rule of DIETARY_RULES.filter((r) => r !== "vegetarian")) expect(dish.dietary[rule]).toBe("unknown");
  });

  it("reads a grammar item as optional only when it says optional: true, and tolerates a missing tier", () => {
    const dish = dishFromRow(
      dishRow({
        flavour_grammar: {
          base: [{ ingredient: "chili oil", prominence: 0.5, drives: ["chili_heat"], optional: "true" }],
          body: [{ ingredient: "noodles", prominence: null }],
        },
      }),
    );
    expect(dish.flavourGrammar).toEqual({
      base: [{ ingredient: "chili oil", prominence: 0.5, drives: ["chili_heat"], optional: false }],
      body: [{ ingredient: "noodles", prominence: 0, drives: [], optional: false }],
      accent: [],
    });
  });

  it("leaves the origin out while the catalog has no origin columns", () => {
    expect(dishFromRow(dishRow()).origin).toBeUndefined();
  });

  it("reads the origin columns when the row has them, and drops a kind or code it cannot use", () => {
    const row = dishRow();
    const withOrigin = {
      ...row,
      origin_kind: "fusion",
      inspired_by: ["NL", "", 7, "jp"],
      origin_story: "Born in a port-city diner.",
      origin_blurb: "A diner classic.",
    } as DishRow;
    expect(dishFromRow(withOrigin).origin).toEqual({
      kind: "fusion",
      inspiredBy: ["NL", "JP"],
      story: "Born in a port-city diner.",
      blurb: "A diner classic.",
    });
    const odd = { ...row, origin_kind: "invented", inspired_by: null, origin_story: " ", origin_blurb: null } as DishRow;
    expect(dishFromRow(odd).origin).toEqual({ kind: null, inspiredBy: [], story: null, blurb: null });
  });

  it("rejects a row the engine cannot use rather than guessing", () => {
    expect(() => dishFromRow(dishRow({ meal_role: "brunch" }))).toThrow(/meal_role/);
    expect(() => dishFromRow(dishRow({ sweet: null as unknown as number }))).toThrow(/sweet/);
    expect(() => dishFromRow(dishRow({ flavour_grammar: [] }))).toThrow(/flavour_grammar/);
  });
});

function rows(version = "v1", dishes: DishRow[] = [dishRow()]): CatalogRows {
  return {
    engineConfig: { version, config: { ...DEFAULT_ENGINE_CONFIG, version } },
    dishes,
    regionPriors: [
      { region: "Japan", meal_group: "main", dimension: "umami", prior_mean: 0.6, prior_sd: 0.2 },
      { region: "Japan", meal_group: "main", dimension: "bitter", prior_mean: null, prior_sd: null },
    ],
  };
}

describe("buildCatalogSnapshot", () => {
  it("parses engine_config, indexes dishes by id and keeps region priors that have a mean", () => {
    const snap = buildCatalogSnapshot(rows("v1", [dishRow(), dishRow({ dish_id: "EA-JP-002/ref" })]), 42);
    expect(snap.engineVersion).toBe("v1");
    expect(snap.engineConfig.version).toBe("v1");
    expect(snap.engineConfig.dimensionWeights).toEqual(DEFAULT_ENGINE_CONFIG.dimensionWeights);
    expect(snap.dishes.map((d) => d.dishId)).toEqual(["EA-JP-001/ref", "EA-JP-002/ref"]);
    expect(snap.dishById.get("EA-JP-002/ref")?.canonicalName).toBe("Oyakodon");
    expect(snap.regionPriors).toEqual([
      { region: "Japan", mealGroup: "main", dimension: "umami", priorMean: 0.6, priorSd: 0.2 },
    ]);
    expect(snap.loadMs).toBe(42);
    expect(Object.isFrozen(snap.dishes)).toBe(true);
    expect(Object.isFrozen(snap.dishes[0])).toBe(true);
  });

  it("refuses an invalid engine configuration, so the engine never runs on unvalidated weights", () => {
    const bad = rows();
    expect(() =>
      buildCatalogSnapshot({ ...bad, engineConfig: { version: "v1", config: { version: "v1", dimensionWeights: { bitter: 1 } } } }, 1),
    ).toThrow(/bitter/);
  });

  it("refuses a config whose version differs from its row", () => {
    expect(() => buildCatalogSnapshot({ ...rows(), engineConfig: { version: "v1", config: { ...DEFAULT_ENGINE_CONFIG, version: "v2" } } }, 1)).toThrow(
      /version/,
    );
  });
});

/** A fake catalog whose active version the test controls; counts full loads. */
function fakeSource(start = "v1") {
  const state = { version: start, loads: 0, fail: false };
  const source: CatalogSource = {
    activeEngineVersion: async () => state.version,
    load: async () => {
      state.loads += 1;
      await new Promise((r) => setTimeout(r, 5));
      if (state.fail) throw new Error("database down");
      return buildCatalogSnapshot(rows(state.version), 5);
    },
  };
  return { state, source };
}

describe("createCatalogCache", () => {
  it("loads the catalog once per engine_version and reuses it", async () => {
    const { state, source } = fakeSource();
    const cache = createCatalogCache(source, { log: () => {} });
    const a = await cache.get();
    const b = await cache.get();
    expect(a).toBe(b);
    expect(state.loads).toBe(1);
  });

  it("reloads when the active engine_version changes", async () => {
    const { state, source } = fakeSource();
    const cache = createCatalogCache(source, { log: () => {} });
    const v1 = await cache.get();
    state.version = "v2";
    const v2: CatalogSnapshot = await cache.get();
    expect(v1.engineVersion).toBe("v1");
    expect(v2.engineVersion).toBe("v2");
    expect(state.loads).toBe(2);
    expect(await cache.get()).toBe(v2);
  });

  it("shares one load between concurrent callers", async () => {
    const { state, source } = fakeSource();
    const cache = createCatalogCache(source, { log: () => {} });
    const [a, b, c] = await Promise.all([cache.get(), cache.get(), cache.get()]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(state.loads).toBe(1);
  });

  it("does not cache a failed load", async () => {
    const { state, source } = fakeSource();
    const cache = createCatalogCache(source, { log: () => {} });
    state.fail = true;
    await expect(cache.get()).rejects.toThrow("database down");
    state.fail = false;
    expect((await cache.get()).engineVersion).toBe("v1");
    expect(state.loads).toBe(2);
  });

  it("logs the load time with the version and dish count", async () => {
    const { source } = fakeSource();
    const log = vi.fn();
    await createCatalogCache(source, { log }).get();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^catalog snapshot loaded: engine_version=v1 dishes=1 region_priors=1 in \d+ ms$/);
  });
});
