/**
 * Issue #78 (AC-11-31): the rating study's ~30-dish sample. 10 from the rater's home region, 10 widely known, 10
 * random; all eligible under the rater's rules (through the one entry point, getEligibleDishes); never a favourite;
 * shuffled with a recorded seed.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, type Dish, type UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { AppEventRow } from "../events/log-event";
import type { EligibilityDeps } from "../eligibility/service";
import {
  KNOWN_POOL_SIZE,
  SAMPLE_GROUP_SIZE,
  SAMPLE_SIZE,
  drawStudySample,
  sampleStudyDishes,
  type SampleEntry,
} from "./sample";

const STUDY = "6f1c2a4e-8b3d-4c5e-9a7f-0123456789ab";

/** 40 mains from JP, 10 more from elsewhere in the same region, 100 from NL and the made-up XT. */
function catalog(): Dish[] {
  const dishes: Dish[] = [];
  for (let i = 0; i < 40; i++) dishes.push(makeDish({ dishId: `JP-${i}`, countryCode: "JP", region: "East Asia" }));
  for (let i = 0; i < 10; i++) dishes.push(makeDish({ dishId: `KR-${i}`, countryCode: "KR", region: "East Asia" }));
  for (let i = 0; i < 50; i++) dishes.push(makeDish({ dishId: `NL-${i}`, countryCode: "NL", region: "Western Europe" }));
  for (let i = 0; i < 50; i++) dishes.push(makeDish({ dishId: `XT-${i}`, countryCode: "XT", region: "Testland" }));
  return dishes;
}

/** Wikidata language-edition counts: NL-0..NL-49 are the most widely known, in that order. */
const KNOWNNESS: ReadonlyMap<string, number> = new Map(
  Array.from({ length: 50 }, (_, i) => [`NL-${i}`, 200 - i] as const),
);

const ids = (entries: readonly SampleEntry[]) => entries.map((e) => e.dishId);
const group = (entries: readonly SampleEntry[], g: SampleEntry["group"]) => entries.filter((e) => e.group === g);

describe("sampleStudyDishes: composition (AC-11-31)", () => {
  const base = { eligible: catalog(), homes: ["JP"], favourites: [], knownness: KNOWNNESS, seed: 42 };

  it("draws 30 dishes: 10 from home, 10 widely known, 10 random, with no repeats", () => {
    const sample = sampleStudyDishes(base);

    expect(SAMPLE_SIZE).toBe(30);
    expect(sample).toHaveLength(SAMPLE_SIZE);
    expect(new Set(ids(sample)).size).toBe(SAMPLE_SIZE);
    expect(group(sample, "home")).toHaveLength(SAMPLE_GROUP_SIZE);
    expect(group(sample, "known")).toHaveLength(SAMPLE_GROUP_SIZE);
    expect(group(sample, "random")).toHaveLength(SAMPLE_GROUP_SIZE);
  });

  it("home dishes come from the rater's home places", () => {
    for (const e of group(sampleStudyDishes(base), "home")) expect(e.dishId).toMatch(/^JP-/);
  });

  it("tops up home from the home places' wider region when the home places have too few dishes", () => {
    const few = base.eligible.filter((d) => !d.dishId.startsWith("JP-") || Number(d.dishId.slice(3)) < 4);
    const home = group(sampleStudyDishes({ ...base, eligible: few }), "home");
    expect(home).toHaveLength(SAMPLE_GROUP_SIZE);
    expect(home.filter((e) => e.dishId.startsWith("JP-"))).toHaveLength(4);
    for (const e of home) expect(e.dishId).toMatch(/^(JP|KR)-/);
  });

  it("widely known dishes come from the most widely known eligible dishes", () => {
    const top = new Set(Array.from({ length: KNOWN_POOL_SIZE }, (_, i) => `NL-${i}`));
    for (const e of group(sampleStudyDishes(base), "known")) expect(top.has(e.dishId)).toBe(true);
  });

  it("without a home, the home share goes to random dishes, still 30 in all", () => {
    const sample = sampleStudyDishes({ ...base, homes: [] });
    expect(sample).toHaveLength(SAMPLE_SIZE);
    expect(group(sample, "home")).toHaveLength(0);
    expect(group(sample, "random")).toHaveLength(2 * SAMPLE_GROUP_SIZE);
  });

  it("with fewer than 30 eligible mains, shows every one of them once", () => {
    const small = catalog().slice(0, 12);
    const sample = sampleStudyDishes({ ...base, eligible: small });
    expect(new Set(ids(sample))).toEqual(new Set(ids(small.map((d) => ({ dishId: d.dishId, group: "random" })))));
  });

  it("rates main dishes only", () => {
    const withSnacks = [...catalog(), ...Array.from({ length: 30 }, (_, i) => makeDish({ dishId: `SN-${i}`, mealRole: "snack" }))];
    for (const id of ids(sampleStudyDishes({ ...base, eligible: withSnacks }))) expect(id).not.toMatch(/^SN-/);
  });
});

describe("sampleStudyDishes: favourites excluded (AC-11-31)", () => {
  it("never includes one of the rater's favourites, in any group", () => {
    const favourites = ["JP-0", "JP-1", "NL-0"];
    for (let seed = 1; seed <= 50; seed++) {
      const sample = sampleStudyDishes({ eligible: catalog(), homes: ["JP"], favourites, knownness: KNOWNNESS, seed });
      for (const f of favourites) expect(ids(sample)).not.toContain(f);
    }
  });
});

describe("sampleStudyDishes: seeded shuffle (AC-11-31)", () => {
  const input = { eligible: catalog(), homes: ["JP"], favourites: [], knownness: KNOWNNESS };

  it("the same seed gives the same dishes in the same order", () => {
    expect(sampleStudyDishes({ ...input, seed: 7 })).toEqual(sampleStudyDishes({ ...input, seed: 7 }));
  });

  it("another seed gives another order", () => {
    expect(ids(sampleStudyDishes({ ...input, seed: 7 }))).not.toEqual(ids(sampleStudyDishes({ ...input, seed: 8 })));
  });

  it("the groups are mixed, not shown one block after another", () => {
    const groups = sampleStudyDishes({ ...input, seed: 7 }).map((e) => e.group);
    expect(groups.slice(0, 10)).not.toEqual(Array(10).fill(groups[0]));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// drawStudySample: eligibility through getEligibleDishes, seed recorded

function snapshotOf(dishes: readonly Dish[]): CatalogSnapshot {
  return {
    engineVersion: "test-v1",
    engineConfig: DEFAULT_ENGINE_CONFIG,
    dishes,
    dishById: new Map(dishes.map((d) => [d.dishId, d])),
    regionPriors: [],
    loadMs: 1,
  };
}

function eligibilityDeps(dishes: readonly Dish[], rules: UserRules) {
  const events: AppEventRow[] = [];
  const deps: EligibilityDeps = {
    sessionUserId: async () => STUDY,
    userRules: async () => rules,
    catalog: async () => snapshotOf(dishes),
    events: {
      async lastEvent() {
        return null;
      },
      async insert(row) {
        events.push(row);
      },
    },
    warn: () => {},
  };
  return { deps, events };
}

const RULES = (dietary: UserRules["dietary"]): UserRules => ({
  dietary,
  heat: "extra_hot",
  numbing: "bring_the_tingle",
  skipTerms: [],
  notForMe: [],
});

describe("drawStudySample: eligibility (AC-11-31, 07)", () => {
  it.each(DIETARY_RULES)("never samples a dish that breaks %s, or whose %s status is unknown", async (rule) => {
    const dishes = catalog().map((d, i) =>
      i % 3 === 0 ? { ...d, dietary: { ...d.dietary, [rule]: i % 2 ? "unknown" : "not_compatible" } } : d,
    );
    const { deps } = eligibilityDeps(dishes as Dish[], RULES([rule]));

    const { sample } = await drawStudySample(STUDY, { homes: ["JP"], favourites: [] }, deps, KNOWNNESS, 99);

    expect(sample).toHaveLength(SAMPLE_SIZE);
    const byId = new Map(dishes.map((d) => [d.dishId, d]));
    for (const { dishId } of sample) expect(["compatible", "omit_on_request"]).toContain(byId.get(dishId)!.dietary[rule]);
  });

  it("never samples a dish above the rater's heat or one they skip", async () => {
    const dishes = catalog().map((d, i) =>
      i % 2 === 0 ? { ...d, flavour: { ...d.flavour, chili_heat: 1 } } : d,
    );
    const { deps } = eligibilityDeps(dishes, { ...RULES([]), heat: "not_spicy", numbing: "no_numbing" });

    const { sample } = await drawStudySample(STUDY, { homes: ["JP"], favourites: [] }, deps, KNOWNNESS, 3);

    const hot = new Set(dishes.filter((d) => d.flavour.chili_heat === 1).map((d) => d.dishId));
    expect(sample.length).toBeGreaterThan(0);
    for (const { dishId } of sample) expect(hot.has(dishId)).toBe(false);
  });

  it("asks the entry point for the rater's own study id on the study surface", async () => {
    const { deps, events } = eligibilityDeps(catalog(), RULES([]));
    await drawStudySample(STUDY, { homes: ["JP"], favourites: [] }, deps, KNOWNNESS, 3);
    expect(events.map((e) => [e.user_id, e.event_name, e.props.surface])).toEqual([
      [STUDY, "eligibility_summary", "study"],
    ]);
  });

  it("returns the seed it shuffled with, so the sample can be stored and redrawn", async () => {
    const { deps } = eligibilityDeps(catalog(), RULES([]));
    const first = await drawStudySample(STUDY, { homes: ["JP"], favourites: [] }, deps, KNOWNNESS, 1234);
    expect(first.seed).toBe(1234);
    expect(first.sample).toEqual(
      sampleStudyDishes({ eligible: catalog(), homes: ["JP"], favourites: [], knownness: KNOWNNESS, seed: 1234 }),
    );
  });
});
