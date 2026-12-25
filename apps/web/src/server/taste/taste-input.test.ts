/**
 * Issue #266 round 2, coordinator ruling B1 (spec audit 2026-12-25): the one adapter from a `public.dishes` row to
 * the taste engine's row (`engineRowOf`, src/server/taste/taste-input.ts), reached through the real `dishFromRow`.
 *
 * Specs: docs/features/11-data-model.md (field table, AC-11-42, AC-11-44); docs/features/12-taste-model.md AC-12-09
 * (P(eaten)), AC-12-13 (layer-3 slots), AC-12-23 (family), AC-12-27 (home tier); owner answer 3 (2026-12-25): a row
 * missing a taste-model field has no engine row, so it is hidden on Swipe and Today. Constants from
 * src/engine/config/taste-constants.ts. Synthetic rows only.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { dishRow } from "../../../tests/taste/route-fixtures";
import { TASTE_CONSTANTS as K } from "../../engine/config/taste-constants";
import { createProfile, pEaten } from "../../engine/taste";
import { dishFromRow, type DishRow } from "../catalog/snapshot";
import { engineRowOf } from "./taste-input";

const china = dishRow({
  id: "cnrow/common",
  country: "CN",
  format: "noodle_soup",
  main: "beef",
  pattern: "mala",
  carrier: "broth",
  sources: { spicy_warm: 0.9, roasted_smoky: 0.5, numbing: 0.8 },
  popGlobal: 0.4,
  popHomeCn: 0.6,
  chinaTier: "well_known",
  gated: true,
  makeTimeMin: 40,
});

describe("engineRowOf: catalog row -> engine row (coordinator ruling B1)", () => {
  it("renames the database columns to the engine's field names", () => {
    const row = engineRowOf(dishFromRow(china));
    expect(row).not.toBeNull();
    expect(row).toMatchObject({
      version_id: "cnrow/common", // dish_id
      concept_id: "cnrow",
      country: "CN", // country_code
      pop_global: 0.4,
      pop_home_CN: 0.6, // pop_home_cn
      home_tier: "well_known", // china_tier
      gated: true, // is_gated
      name: "Synthetic cnrow/common", // canonical_name
      meal_eligible: true,
      is_common_version: true,
      make_time_min: 40,
    });
  });

  it("derives family as eat_format·main_ingredient, or eat_format alone when the main is varies (AC-12-23)", () => {
    expect(engineRowOf(dishFromRow(china))?.family).toBe("noodle_soup·beef");
    const varies = { ...china, dish_id: "varies/common", concept_id: "varies", main_ingredient: "varies" } as DishRow;
    expect(engineRowOf(dishFromRow(varies))?.family).toBe("noodle_soup");
  });

  it("derives the layer-3 slots from the columns (AC-12-13)", () => {
    const slots = engineRowOf(dishFromRow(china))?.slots;
    expect(slots).toMatchObject({
      pattern: "mala",
      carrier: "broth",
      main: "beef",
      texture: "none",
      format: "noodle_soup",
    });
    // Aroma: the top AROMA_SOURCES_MAX aroma families at or above AROMA_SOURCE_MIN; `numbing` is never an aroma family.
    expect(slots?.aroma).toContain("spicy_warm");
    expect(slots?.aroma).toContain("roasted_smoky");
    expect(slots?.aroma).not.toContain("numbing");
  });

  it("a null country_code becomes an empty country, never a home", () => {
    const row = engineRowOf(dishFromRow({ ...china, country_code: null, pop_home_cn: null, pop_home_cn_source: null, china_tier: null } as DishRow));
    expect(row?.country).toBe("");
  });

  it("a China-home user gets a finite P(eaten) = P_HOME_WEIGHT x pop_home_CN for a China dish (AC-12-09; audit NaN case)", () => {
    const row = engineRowOf(dishFromRow(china))!;
    const p = pEaten(row, createProfile({ home_countries: ["CN"] }));
    expect(Number.isFinite(p)).toBe(true);
    // 0.9 x 0.6 = 0.54
    expect(p).toBeCloseTo(K.P_HOME_WEIGHT * 0.6, 9);
  });

  it("a non-China home reads pop_global for the same dish: P_GLOBAL_WEIGHT x pop_global (AC-12-09)", () => {
    const row = engineRowOf(dishFromRow(china))!;
    // 0.7 x 0.4 = 0.28
    expect(pEaten(row, createProfile({ home_countries: ["JP"] }))).toBeCloseTo(K.P_GLOBAL_WEIGHT * 0.4, 9);
  });

  const REQUIRED = [
    "pattern",
    "carrier",
    "main_ingredient",
    "main_seasoned",
    "eat_format",
    "crisp_element",
    "flavour_sources",
    "meal_eligible",
  ] as const;

  it.each(REQUIRED)("a row with %s null has no engine row (owner answer 3)", (column) => {
    const row = { ...china, [column]: null } as DishRow;
    expect(engineRowOf(dishFromRow(row))).toBeNull();
  });

  it.each(REQUIRED)("a row without the %s column has no engine row (owner answer 3)", (column) => {
    const row = { ...china } as Record<string, unknown>;
    delete row[column];
    expect(engineRowOf(dishFromRow(row as DishRow))).toBeNull();
  });
});
