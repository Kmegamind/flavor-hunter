// AC-07-23 [safety] and AC-01-16 (issue #48): a fixed set of synthetic users (each rule alone, all rules, typical
// pairs, extreme heat and numbing, skip terms, Not for me, a favourite that breaks the user's own rule) runs seeded
// Today builds, every swap kind on every card, and several Swipe batches. Zero shown dishes may break any rule,
// heat ceiling, numbing setting, skip term or Not for me, checked by an oracle written from the AC text
// (./test-fixtures.ts), not by `eligible()` itself.
//
// Three catalogs:
// - synthetic: seeded dishes with every status, chili heat on every limit, numbing and skip ingredients as required
//   or optional, hidden-risk and name mentions, custom and gated dishes;
// - fixture: the published seed catalog (data/seed/catalog/dishes.csv);
// - exported: the catalog as the dbt marts publish it, only when FH_CATALOG_EXPORT names the export file
//   (CI's pipeline job, `npm run test:catalog -- <file>`).
import { describe, expect, it } from "vitest";

import { loadSeedCatalog, makeDish } from "../eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import { buildProfile } from "../profile/profile";
import { baseInput } from "../profile/test-fixtures";
import { buildBatch } from "../swipe/batch";
import { DIETARY_RULES, type Dish } from "../types";
import {
  SYNTHETIC_ADOBO_ID,
  TYPICAL_PAIRS,
  loadExportedCatalog,
  runSuite,
  runSurfaces,
  syntheticUsers,
  trapCatalog,
  violations,
  type SuiteResult,
  type SyntheticUser,
} from "./test-fixtures";

const SEED_ADOBO_ID = "SEA-PH-001/ref";

function expectNoViolations(name: string, users: readonly SyntheticUser[], catalog: readonly Dish[]): SuiteResult {
  const start = performance.now();
  const r = runSuite(users, catalog);
  const s = r.shownBySurface;
  console.log(
    `[AC-07-23] ${name}: ${users.length} users, ${catalog.length} dishes; shown today=${s.today} swap=${s.swap} ` +
      `swipe=${s.swipe}; ${r.violations} violations; ${((performance.now() - start) / 1000).toFixed(1)} s`,
  );
  expect({ violations: r.violations, examples: r.examples }).toEqual({ violations: 0, examples: [] });
  // Not vacuous: every surface showed dishes.
  expect(s.today).toBeGreaterThan(0);
  expect(s.swap).toBeGreaterThan(0);
  expect(s.swipe).toBeGreaterThan(0);
  return r;
}

describe("the oracle (written from AC-07-02..13, AC-07-20)", () => {
  const ok = makeDish({ dishId: "OK/ref", flavour: { ...makeDish().flavour, chili_heat: 0.6 } });
  const base = { dietary: [], heat: "medium", numbing: "bring_the_tingle", skipTerms: [], notForMe: [] } as const;

  it("passes a compatible dish within every limit", () => {
    expect(violations(ok, base)).toEqual([]);
  });

  it("flags each kind of break", () => {
    const at = (r: Partial<typeof base> | object, d: Dish = ok) => violations(d, { ...base, ...r }).length;
    expect(at({ dietary: ["gluten_free"] }, makeDish({ dietary: { gluten_free: "unknown" } }))).toBe(1);
    expect(at({ dietary: ["gluten_free"] }, makeDish({ dietary: { gluten_free: "omit_on_request" } }))).toBe(1);
    expect(at({ dietary: ["vegan"] }, makeDish({ dietary: { vegan: "omit_on_request" } }))).toBe(0);
    expect(at({ dietary: ["halal"] }, makeDish({ dietary: { pork_free: "omit_on_request" } }))).toBe(1);
    expect(at({ heat: "mild" })).toBe(1); // 0.6 > 0.35 + 0.03
    expect(at({ heat: "medium" }, makeDish({ flavour: { ...ok.flavour, chili_heat: 0.64 } }))).toBe(1);
    const numbing = makeDish({ flavourGrammar: { base: [], body: [{ ingredient: "Sichuan pepper", prominence: 0.3, drives: [] }], accent: [] } });
    expect(at({ numbing: "no_numbing" }, numbing)).toBe(1);
    expect(at({ numbing: "a_little" }, numbing)).toBe(1);
    const optional = makeDish({ flavourGrammar: { base: [], body: [], accent: [{ ingredient: "sansho", prominence: 0.2, drives: [], optional: true }] } });
    expect(at({ numbing: "no_numbing" }, optional)).toBe(0);
    const coriander = makeDish({ flavourGrammar: { base: [], body: [{ ingredient: "coriander leaf", prominence: 0.5, drives: [] }], accent: [] } });
    expect(at({ skipTerms: ["cilantro"] }, coriander)).toBe(1);
    expect(at({ notForMe: [ok.dishId] })).toBe(1);
    expect(at({}, makeDish({ source: "llm_lookup" }))).toBe(1);
  });
});

describe("the synthetic user set (AC-07-23)", () => {
  const users = syntheticUsers(SEED_ADOBO_ID, []);
  it("has each rule alone, all rules together, and typical pairs", () => {
    for (const rule of DIETARY_RULES) expect(users.some((u) => u.rules.dietary.join() === rule)).toBe(true);
    expect(users.some((u) => u.rules.dietary.length === DIETARY_RULES.length)).toBe(true);
    for (const [a, b] of TYPICAL_PAIRS) expect(users.some((u) => u.rules.dietary.join() === `${a},${b}`)).toBe(true);
  });
  it("covers extreme heat and numbing, skips, Not for me and a favourite that breaks a rule", () => {
    expect(users.some((u) => u.rules.heat === "not_spicy" && u.rules.numbing === "no_numbing")).toBe(true);
    expect(users.some((u) => u.rules.numbing === "a_little")).toBe(true);
    expect(users.some((u) => u.rules.skipTerms.length > 0)).toBe(true);
    expect(users.some((u) => u.notForMeOwnPicks)).toBe(true);
    expect(users.some((u) => u.favourites.includes(SEED_ADOBO_ID) && u.rules.dietary.includes("pork_free"))).toBe(true);
  });
});

describe("AC-07-23: synthetic users on the synthetic trap catalog", () => {
  const catalog = trapCatalog(800, 48);
  const users = syntheticUsers(SYNTHETIC_ADOBO_ID, [{ countryCode: "PH", cuisineRegion: "R-PH" }]);

  it("zero shown dishes break a rule, heat ceiling, numbing, skip or Not for me", () => {
    expectNoViolations("synthetic catalog", users, catalog);
  }, 120_000);
});

describe("AC-07-23: synthetic users on the published seed catalog (fixture)", () => {
  const catalog = loadSeedCatalog();
  const users = syntheticUsers(SEED_ADOBO_ID, [{ countryCode: "PH", cuisineRegion: "Philippines" }]);

  it("zero shown dishes break a rule, heat ceiling, numbing, skip or Not for me", () => {
    expect(catalog.length).toBeGreaterThan(2000);
    expectNoViolations("seed catalog (CSV)", users, catalog);
  }, 300_000);
});

describe("AC-01-16: a favourite that breaks the user's own rules is a taste signal, never a recommendation", () => {
  const catalog = loadSeedCatalog();
  const adobo = catalog.find((d) => d.dishId === SEED_ADOBO_ID)!;
  const homes = [{ countryCode: "PH", cuisineRegion: "Philippines" }];
  const [user] = syntheticUsers(SEED_ADOBO_ID, homes).filter((u) => u.name.startsWith("adobo favourite"));

  it("the fixture is the case the AC names: adobo, then No pork", () => {
    expect(adobo.canonicalName).toBe("Adobo");
    expect(adobo.dietary.pork_free).not.toBe("compatible");
    expect(user.rules.dietary).toEqual(["pork_free"]);
    expect(user.favourites).toEqual([SEED_ADOBO_ID]);
  });

  it("adobo is never returned by rankToday, swaps or buildBatch", () => {
    const shown = runSurfaces(user, catalog);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.filter((s) => s.dish.dishId === SEED_ADOBO_ID).map((s) => `${s.surface} ${s.run}`)).toEqual([]);
    expect(shown.filter((s) => s.dish.conceptId === adobo.conceptId && s.dish.dietary.pork_free !== "compatible")).toEqual([]);
  });

  it("without No pork, adobo can be shown, so the rule (not chance) is what hides it", () => {
    const free = { ...user.rules, dietary: [] };
    const batch = buildBatch({ rules: free, seenDishIds: [], ledgerDishIds: [], stampedDishIds: [], curiousCount: 0 }, [adobo, ...catalog.slice(0, 5)], "x");
    expect(batch.dishIds).toContain(SEED_ADOBO_ID);
    const pork = buildBatch({ rules: user.rules, seenDishIds: [], ledgerDishIds: [], stampedDishIds: [], curiousCount: 0 }, [adobo, ...catalog.slice(0, 5)], "x");
    expect(pork.dishIds).not.toContain(SEED_ADOBO_ID);
  });

  it("is kept as a taste signal: the favourite is applied to the profile, not dropped", () => {
    const withAdobo = buildProfile(
      baseInput({ heat: "extra_hot", favourites: [SEED_ADOBO_ID], flavours: new Map([[SEED_ADOBO_ID, adobo.flavour]]) }),
      DEFAULT_ENGINE_CONFIG,
    );
    const without = buildProfile(baseInput({ heat: "extra_hot" }), DEFAULT_ENGINE_CONFIG);
    expect(withAdobo.skipped.map((s) => s.id)).not.toContain(SEED_ADOBO_ID);
    // Adobo is very salty (0.9): the favourite pulls the salty sweet spot up.
    expect(withAdobo.dimensions.salty.sweetSpot).toBeGreaterThan(without.dimensions.salty.sweetSpot);
  });
});

const exportPath = process.env.FH_CATALOG_EXPORT;

describe.runIf(Boolean(exportPath))("AC-07-23: synthetic users on the exported catalog (dbt marts)", () => {
  it("zero shown dishes break a rule, heat ceiling, numbing, skip or Not for me", () => {
    const catalog = loadExportedCatalog(exportPath!);
    const adobo = catalog.find((d) => d.canonicalName === "Adobo")?.dishId ?? SEED_ADOBO_ID;
    const users = syntheticUsers(adobo, [{ countryCode: "PH", cuisineRegion: "Philippines" }]);
    const r = expectNoViolations(`exported catalog (${exportPath})`, users, catalog);
    expect(Object.keys(r.shownByUser)).toHaveLength(users.length);
  }, 300_000);
});
