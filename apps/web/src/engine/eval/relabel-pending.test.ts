// #258 (AC-11-49 [safety], review-correctness finding 1): a `relabel_pending` dish (published, not yet reviewed) is
// hidden from every ranking, and the offline scorer mirrors the app's rankers. `eval:score` on a study export that
// holds a pending dish must not stop, and must neither keep nor score that dish. Any other unknown source still stops.
import { describe, expect, it } from "vitest";

import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS } from "../types";
import { EVAL_EXPORT_FORMAT, parseEvalExport } from "./export";
import { EvalInputError, scoreStudy } from "./score";

const PENDING = "NEW-1/ref";

function dishRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    dish_id: id,
    concept_id: id.split("/")[0],
    source: "catalog",
    canonical_name: "Test dish",
    region: "Testland Region",
    country_code: "XT",
    meal_role: "main",
    // chili_heat 0: both raters have heat null or mild, so a hotter dish fails their heat rule (AC-07-10) and the
    // study stops for that reason; the rated dishes must be eligible so these tests reach the pending-row check.
    flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, d === "chili_heat" ? 0 : 0.4])),
    flavour_grammar: { base: [], body: [{ ingredient: "rice", prominence: 1, drives: [] }], accent: [] },
    hidden_ingredient_risks: null,
    numbing_level: 0,
    dietary: Object.fromEntries(DIETARY_RULES.map((r) => [r, "compatible"])),
    wd_sitelinks: 12,
    ...extra,
  };
}

// As the pipeline publishes a dish new after the relabel load: relabelled flavour, no catalog grammar body, every rule
// unknown, the fixed risk note.
const pendingRow = (id = PENDING, extra: Record<string, unknown> = {}) =>
  dishRow(id, {
    source: "relabel_pending",
    canonical_name: "Test pending dish",
    flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.6])),
    flavour_grammar: { base: [], body: [], accent: [] },
    hidden_ingredient_risks: "Composition not reviewed yet: ask about every allergen.",
    dietary: Object.fromEntries(DIETARY_RULES.map((r) => [r, "unknown"])),
    wd_sitelinks: null,
    ...extra,
  });

function doc(dishes: unknown[]) {
  return {
    format: EVAL_EXPORT_FORMAT,
    engine_config: { version: DEFAULT_ENGINE_CONFIG.version, config: DEFAULT_ENGINE_CONFIG },
    region_priors: [{ region: "Testland Region", meal_group: "main", dimension: "umami", prior_mean: 0.6, prior_sd: 0.1 }],
    places: [{ iso2: "XT", cuisine_region: "Testland Region" }],
    dishes,
    participants: [
      { study_id: "s-1", consent_at: "2026-12-20T09:00:00Z", homes: ["XT"], favourites: ["A/ref"], rules: [], skip_terms: [], heat: null, numbing: null },
      { study_id: "s-2", consent_at: "2026-12-20T10:00:00Z", homes: [], favourites: [], rules: ["vegan"], skip_terms: [], heat: "mild", numbing: null },
    ],
    ratings: [
      { study_id: "s-1", dish_id: "A/ref", eaten: true, rating: "loved", would_try: null, group: "home" },
      { study_id: "s-1", dish_id: "B/ref", eaten: false, rating: null, would_try: "maybe", group: "random" },
      { study_id: "s-2", dish_id: "B/ref", eaten: true, rating: "fine", would_try: null, group: "known" },
    ],
  };
}

describe("eval:score and relabel_pending dishes (AC-11-49)", () => {
  it("parses an export that holds a relabel_pending dish, without it", () => {
    let data: ReturnType<typeof parseEvalExport> | undefined;
    expect(() => {
      data = parseEvalExport(doc([dishRow("A/ref"), pendingRow(), dishRow("B/ref")]));
    }).not.toThrow();
    expect([...data!.dishes.keys()].sort()).toEqual(["A/ref", "B/ref"]);
    expect(data!.dishes.has(PENDING)).toBe(false);
    expect(data!.sitelinks.has(PENDING)).toBe(false);
  });

  it("drops several pending rows, including a version row of a catalog concept", () => {
    const data = parseEvalExport(
      doc([dishRow("A/ref"), pendingRow("A/egg", { concept_id: "A" }), pendingRow(), dishRow("B/ref")]),
    );
    expect([...data.dishes.values()].map((d) => [d.dishId, d.source])).toEqual([
      ["A/ref", "catalog"],
      ["B/ref", "catalog"],
    ]);
  });

  it("scores the study with a pending dish in the export, and writes no score for it", () => {
    const data = parseEvalExport(doc([dishRow("A/ref"), pendingRow(), dishRow("B/ref")]));
    const result = scoreStudy(data);
    expect(result.scores.length).toBeGreaterThan(0);
    expect(result.scores.filter((s) => s.dishId === PENDING)).toEqual([]);
    expect(new Set(result.scores.map((s) => s.dishId))).toEqual(new Set(["A/ref", "B/ref"]));
    expect(result.ratings.filter((r) => r.dish_id === PENDING)).toEqual([]);
  });

  it("scores exactly as if the pending dish were not in the export", () => {
    const withPending = scoreStudy(parseEvalExport(doc([dishRow("A/ref"), pendingRow(), dishRow("B/ref")])));
    const without = scoreStudy(parseEvalExport(doc([dishRow("A/ref"), dishRow("B/ref")])));
    expect(withPending.scores).toEqual(without.scores);
  });

  it("still stops on any other unknown source (guard: only relabel_pending is skipped)", () => {
    expect(() => parseEvalExport(doc([dishRow("A/ref"), dishRow("B/ref"), dishRow("C/ref", { source: "mystery" })]))).toThrow(
      EvalInputError,
    );
  });
});
