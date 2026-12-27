/**
 * Issue #264, AC-11-56 / AC-11-49 [safety]: after the owner's spot check passes, an approved relabel_pending dish is
 * published as `source = catalog` with its draft dietary rows, which are only `unknown` or `not_compatible`
 * (AC-11-55; coordinator default Q1) and the fixed note (Q2). The eligibility core does not change. Through the real
 * catalog snapshot and the shared eligibility entry point (getEligibleDishes), on every eligibility surface:
 * - a user with no rules sees a switched dish and never an unswitched pending one;
 * - a user with any one rule never sees a switched dish whose status for that rule is `unknown` or `not_compatible`
 *   (CLAUDE.md hard rule: a dish breaking a rule, or with unknown composition for it, never appears).
 * Synthetic rows only.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type DietaryRule, type UserRules } from "../../engine/types";
import { ELIGIBILITY_SURFACES, getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import { buildCatalogSnapshot, type CatalogSnapshot, type DishRow } from "./snapshot";
import { tasteColumns } from "../../../tests/taste/route-fixtures";

const USER = "22222222-2222-4222-8222-222222222222";
const PENDING_NOTE = "Composition not reviewed yet: ask about every allergen.";

function row(i: number, overrides: Partial<DishRow> = {}): DishRow {
  return {
    dish_id: `CAT-${String(i).padStart(3, "0")}/ref`,
    concept_id: `CAT-${String(i).padStart(3, "0")}`,
    source: "catalog",
    batch: "b01",
    canonical_name: `Catalog dish ${i}`,
    variant_label: null,
    region: "Testregion",
    subregion: null,
    country_code: "NL",
    meal_role: "main",
    is_gated: false,
    is_eligible_after_consensus: true,
    rating_source: "llm_draft",
    label_version: "v2.4",
    ...(Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.5])) as Record<string, number>),
    bitter: 0,
    hidden_ingredient_risks: null,
    flavour_grammar: { base: [{ ingredient: "rice", prominence: 0.8, drives: [] }], body: [], accent: [] },
    numbing_level: 0,
    make_time_min: 30,
    home_make_difficulty: 1,
    eat_out_us: 3,
    dish_dietary: DIETARY_RULES.map((rule) => ({ rule, status: "compatible" })),
    ...tasteColumns(i, (overrides.meal_role as string | undefined) ?? "main"),
    ...overrides,
  } as DishRow;
}

/** A dish switched to catalog by the #264 gate: draft rows only, unknown except shellfish (shrimp paste). */
function switchedRow(i: number): DishRow {
  return row(200 + i, {
    dish_id: `SW-${String(i).padStart(3, "0")}/alt`,
    concept_id: `SW-${String(i).padStart(3, "0")}`,
    source: "catalog",
    hidden_ingredient_risks: PENDING_NOTE,
    flavour_grammar: {
      base: [{ ingredient: "shrimp paste", prominence: 0.6, drives: ["umami"] }],
      body: [{ ingredient: "rice noodles", prominence: 0.8, drives: ["richness"] }],
      accent: [],
    },
    dish_dietary: DIETARY_RULES.map((rule) => ({
      rule,
      status: rule === "shellfish_free" ? "not_compatible" : "unknown",
    })),
  });
}

/** Its sibling the gate did not approve (draft changed, no country, or no body): still relabel_pending. */
function stillPendingRow(i: number): DishRow {
  return row(300 + i, {
    dish_id: `SW-${String(i).padStart(3, "0")}/other`,
    concept_id: `SW-${String(i).padStart(3, "0")}`,
    source: "relabel_pending",
    hidden_ingredient_risks: PENDING_NOTE,
    flavour_grammar: { base: [], body: [], accent: [] },
    dish_dietary: DIETARY_RULES.map((rule) => ({ rule, status: "compatible" })), // worst case: only source keeps it out
  });
}

const catalog = Array.from({ length: 12 }, (_, i) => row(i));
const switched = Array.from({ length: 6 }, (_, i) => switchedRow(i));
const pending = Array.from({ length: 6 }, (_, i) => stillPendingRow(i));
const SWITCHED_IDS = new Set(switched.map((r) => r.dish_id));
const PENDING_IDS = new Set(pending.map((r) => r.dish_id));

function snapshot(): CatalogSnapshot {
  return buildCatalogSnapshot(
    {
      engineConfig: { version: DEFAULT_ENGINE_CONFIG.version, config: DEFAULT_ENGINE_CONFIG },
      dishes: [...catalog, ...switched, ...pending].sort((a, b) => (a.dish_id < b.dish_id ? -1 : 1)),
      regionPriors: [],
    },
    1,
  );
}

function events(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return {
    rows,
    lastEvent: async () => null,
    async insert(r) {
      rows.push(r);
    },
  };
}

function deps(rules: UserRules): EligibilityDeps {
  return {
    sessionUserId: async () => USER,
    userRules: async () => rules,
    catalog: async () => snapshot(),
    events: events(),
    warn: () => {},
  };
}

describe("switched draft dishes (AC-11-56, AC-11-49)", () => {
  it.each(ELIGIBILITY_SURFACES)("surface %s: a user with no rules sees switched dishes, never a pending one", async (surface) => {
    const ids = (await getEligibleDishes(USER, surface, deps(makeRules()))).dishes.map((d) => d.dish.dishId);
    expect(ids.filter((id) => PENDING_IDS.has(id))).toEqual([]);
    for (const id of SWITCHED_IDS) expect(ids).toContain(id);
  });

  const cases = ELIGIBILITY_SURFACES.flatMap((s) => DIETARY_RULES.map((r) => [s, r] as const));
  it.each(cases)("surface %s, rule %s: no switched dish (unknown or not_compatible) and no pending dish", async (surface, rule) => {
    const result = await getEligibleDishes(USER, surface, deps(makeRules([rule as DietaryRule])));
    const ids = result.dishes.map((d) => d.dish.dishId);
    expect(ids.filter((id) => SWITCHED_IDS.has(id) || PENDING_IDS.has(id))).toEqual([]);
  });
});
