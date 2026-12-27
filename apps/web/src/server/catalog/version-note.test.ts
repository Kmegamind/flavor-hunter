/**
 * Issue #300 (AC-11-44, AC-02-14, AC-03-06): the catalog snapshot reads `public.dishes.version_note` once, maps it onto
 * the engine's Dish as `versionNote`, and counts how many shown (source = catalog) versions each concept has, so the
 * Today and Swipe cards can show the version line only when the concept has more than one version.
 *
 * Interface these tests fix (the implementer may choose anything else inside):
 * - `DishRow.version_note: string | null`, read with the other `dishes` columns (one `select`, the column once);
 * - `Dish.versionNote: string | null` from `dishFromRow`; a missing column, '' or spaces only map to null (AC-11-44:
 *   a blank note is never published, so the app never shows one either);
 * - `Dish.conceptVersionCount: number`, set by `buildCatalogSnapshot` (not by `dishFromRow`): the number of dishes in
 *   the snapshot with the same `concept_id`. relabel_pending rows are not in the snapshot (AC-11-49), so they never
 *   count as a version.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { SupabaseClient } from "@supabase/supabase-js";

import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS } from "../../engine/types";
import { buildCatalogSnapshot, dishFromRow, supabaseCatalogSource, type CatalogRows, type DishRow } from "./snapshot";

function dishRow(overrides: Record<string, unknown> = {}): DishRow {
  return {
    dish_id: "SYN-001/ref",
    concept_id: "SYN-001",
    source: "catalog",
    batch: "b01",
    canonical_name: "Synthetic noodles",
    variant_label: null,
    version_note: null,
    region: "Testland",
    subregion: null,
    country_code: "XT",
    meal_role: "main",
    is_gated: false,
    is_eligible_after_consensus: true,
    rating_source: "llm_draft",
    label_version: "v2.4",
    ...(Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.5])) as Record<string, number>),
    hidden_ingredient_risks: null,
    flavour_grammar: { base: [], body: [{ ingredient: "noodles", prominence: 1, drives: [] }], accent: [] },
    numbing_level: 0,
    make_time_min: 20,
    home_make_difficulty: 1,
    eat_out_us: 3,
    dish_dietary: DIETARY_RULES.map((rule) => ({ rule, status: "compatible" })),
    ...overrides,
  } as DishRow;
}

function rows(dishes: DishRow[]): CatalogRows {
  return { engineConfig: { version: "v1", config: { ...DEFAULT_ENGINE_CONFIG, version: "v1" } }, dishes, regionPriors: [] };
}

describe("dishFromRow reads version_note (#300, AC-11-44)", () => {
  it("maps a published note onto Dish.versionNote", () => {
    const dish = dishFromRow(dishRow({ dish_id: "SYN-001/egg", variant_label: "With egg", version_note: "The street-stall way, with a fried egg." }));
    expect(dish.versionNote).toBe("The street-stall way, with a fried egg.");
  });

  it("maps a null note to null, not undefined or an empty string", () => {
    expect(dishFromRow(dishRow({ version_note: null })).versionNote).toBeNull();
  });

  it("maps a row read without the column (an older row shape) to null", () => {
    const row = dishRow() as unknown as Record<string, unknown>;
    delete row.version_note;
    expect(dishFromRow(row as unknown as DishRow).versionNote).toBeNull();
  });

  it.each(["", "   ", "\t"])("maps a blank note (%j) to null, so no card draws an empty line", (note) => {
    expect(dishFromRow(dishRow({ version_note: note })).versionNote).toBeNull();
  });
});

describe("buildCatalogSnapshot counts the shown versions of each concept (#300, AC-02-14, AC-03-06)", () => {
  it("gives every version of a two-version concept a count of 2 and a single-version concept a count of 1", () => {
    const snap = buildCatalogSnapshot(
      rows([
        dishRow({ dish_id: "SYN-001/ref", concept_id: "SYN-001", variant_label: "Classic", version_note: "Broth only." }),
        dishRow({ dish_id: "SYN-001/egg", concept_id: "SYN-001", variant_label: "With egg", version_note: "Topped with egg." }),
        dishRow({ dish_id: "SYN-002/ref", concept_id: "SYN-002", variant_label: "Synthetic stew", version_note: null }),
      ]),
      1,
    );
    expect(snap.dishById.get("SYN-001/ref")?.conceptVersionCount).toBe(2);
    expect(snap.dishById.get("SYN-001/egg")?.conceptVersionCount).toBe(2);
    expect(snap.dishById.get("SYN-002/ref")?.conceptVersionCount).toBe(1);
    expect(snap.dishById.get("SYN-001/egg")?.versionNote).toBe("Topped with egg.");
  });

  it("does not count a relabel_pending row as a version: it is hidden from every user (AC-11-49)", () => {
    const snap = buildCatalogSnapshot(
      rows([
        dishRow({ dish_id: "SYN-003/ref", concept_id: "SYN-003", variant_label: "Classic", version_note: "The usual." }),
        dishRow({ dish_id: "SYN-003/new", concept_id: "SYN-003", source: "relabel_pending", version_note: "Not reviewed." }),
      ]),
      1,
    );
    expect(snap.dishById.has("SYN-003/new")).toBe(false);
    expect(snap.dishById.get("SYN-003/ref")?.conceptVersionCount).toBe(1);
  });
});

describe("supabaseCatalogSource reads version_note once (#300)", () => {
  it("asks public.dishes for version_note exactly once, in the one dishes select", async () => {
    const selects: string[] = [];
    const query = (table: string) => {
      const q: Record<string, unknown> = {
        select: (cols: string) => {
          if (table === "dishes") selects.push(cols);
          return q;
        },
        eq: () => q,
        order: () => q,
        maybeSingle: () =>
          Promise.resolve({ data: { version: "v1", config: { ...DEFAULT_ENGINE_CONFIG, version: "v1" } }, error: null }),
        range: () =>
          Promise.resolve({
            data: table === "dishes" ? [dishRow({ variant_label: "Classic", version_note: "Broth only." })] : [],
            error: null,
          }),
      };
      return q;
    };
    const client = { from: query } as unknown as SupabaseClient;
    const snap = await supabaseCatalogSource(client).load();
    expect(selects).toHaveLength(1);
    const columns = selects[0].split(",").map((c) => c.trim());
    expect(columns.filter((c) => c === "version_note")).toHaveLength(1);
    expect(snap.dishes[0].versionNote).toBe("Broth only.");
  });
});
