// #99: reading the study export the scorer runs on (study ids only). Bad input stops; dietary data fails closed.
import { describe, expect, it } from "vitest";

import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS } from "../types";
import { EVAL_EXPORT_FORMAT, parseEvalExport } from "./export";
import { EvalInputError } from "./score";

function dishRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    dish_id: id,
    concept_id: id.split("/")[0],
    source: "catalog",
    canonical_name: "Test dish",
    region: "Testland Region",
    country_code: "XT",
    meal_role: "main",
    flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.4])),
    flavour_grammar: { base: [], body: [{ ingredient: "rice", prominence: 1, drives: [] }], accent: [] },
    hidden_ingredient_risks: null,
    numbing_level: 0,
    dietary: Object.fromEntries(DIETARY_RULES.map((r) => [r, "compatible"])),
    wd_sitelinks: 12,
    ...extra,
  };
}

function doc(extra: Record<string, unknown> = {}) {
  return {
    format: EVAL_EXPORT_FORMAT,
    engine_config: { version: DEFAULT_ENGINE_CONFIG.version, config: DEFAULT_ENGINE_CONFIG },
    region_priors: [{ region: "Testland Region", meal_group: "main", dimension: "umami", prior_mean: 0.6, prior_sd: 0.1 }],
    places: [
      { iso2: "XT", cuisine_region: "Testland Region" },
      { iso2: "NL", cuisine_region: null },
    ],
    dishes: [dishRow("A/ref"), dishRow("B/ref", { wd_sitelinks: null })],
    participants: [
      {
        study_id: "s-2",
        consent_at: "2026-12-20T10:00:00Z",
        homes: ["XT"],
        favourites: ["A/ref"],
        rules: ["vegan"],
        skip_terms: [],
        heat: "mild",
        numbing: null,
      },
      { study_id: "s-1", consent_at: "2026-12-20T09:00:00Z", status: "test", homes: [], favourites: [], rules: [], skip_terms: [], heat: null, numbing: null },
    ],
    ratings: [
      { study_id: "s-2", dish_id: "B/ref", eaten: true, rating: "loved", would_try: null, group: "home" },
      { study_id: "s-2", dish_id: "A/ref", eaten: false, rating: null, would_try: "maybe", group: "known" },
    ],
    ...extra,
  };
}

describe("parseEvalExport", () => {
  it("reads a well-formed export into engine types", () => {
    const data = parseEvalExport(doc());
    expect(data.dishes.get("A/ref")?.countryCode).toBe("XT");
    expect(data.sitelinks.get("A/ref")).toBe(12);
    expect(data.sitelinks.has("B/ref")).toBe(false);
    expect(data.cuisineRegionByPlace.get("XT")).toBe("Testland Region");
    expect(data.regionPriors).toEqual([
      { region: "Testland Region", mealGroup: "main", dimension: "umami", priorMean: 0.6, priorSd: 0.1 },
    ]);
    expect(data.engineConfig.version).toBe(DEFAULT_ENGINE_CONFIG.version);
    expect(data.ratings[1]).toEqual({ studyId: "s-2", dishId: "A/ref", eaten: false, rating: null, wouldTry: "maybe", group: "known" });
  });

  it("orders consent by consent_at when no consent_order is given", () => {
    const data = parseEvalExport(doc());
    expect(data.raters.map((r) => [r.studyId, r.consentOrder, r.status])).toEqual([
      ["s-1", 1, "test"],
      ["s-2", 2, "completed"],
    ]);
    expect(data.raters[1]).toMatchObject({ heat: "mild", numbing: null, rules: ["vegan"], favourites: ["A/ref"] });
  });

  it("turns a missing or unrecognised dietary status into unknown (never compatible)", () => {
    const { peanut_free: _gone, ...rest } = dishRow("C/ref").dietary;
    void _gone;
    const data = parseEvalExport(
      doc({ dishes: [dishRow("A/ref"), dishRow("B/ref"), dishRow("C/ref", { dietary: { ...rest, vegan: "probably_fine" } })] }),
    );
    const c = data.dishes.get("C/ref")!;
    expect(c.dietary.peanut_free).toBe("unknown");
    expect(c.dietary.vegan).toBe("unknown");
  });

  it("keeps a missing flavour value missing, never a made-up number", () => {
    const row = dishRow("C/ref");
    const data = parseEvalExport(
      doc({ dishes: [dishRow("A/ref"), dishRow("B/ref"), { ...row, flavour: { ...row.flavour, chili_heat: null } }] }),
    );
    expect(Number.isFinite(data.dishes.get("C/ref")!.flavour.chili_heat)).toBe(false);
  });

  it.each([
    ["a wrong format", { format: "something-else/1" }],
    ["an engine_config whose version does not match its row", { engine_config: { version: "other", config: DEFAULT_ENGINE_CONFIG } }],
    ["an unknown rule", { participants: [{ ...doc().participants[0], rules: ["low_sodium"] }] }],
    ["an unknown heat level", { participants: [{ ...doc().participants[0], heat: "volcanic" }] }],
    ["an eaten answer without a rating", { ratings: [{ study_id: "s-2", dish_id: "A/ref", eaten: true, rating: null, would_try: null }] }],
    ["a duplicate dish", { dishes: [dishRow("A/ref"), dishRow("A/ref")] }],
    ["a participant without a study id", { participants: [{ ...doc().participants[0], study_id: "" }] }],
  ])("stops on %s", (_name, patch) => {
    expect(() => parseEvalExport(doc(patch as Record<string, unknown>))).toThrow(EvalInputError);
  });

  it("refuses identifying fields: the export carries study ids only", () => {
    const p = { ...doc().participants[0], email: "someone@example.com" };
    expect(() => parseEvalExport(doc({ participants: [p] }))).toThrow(/email/);
  });
});
