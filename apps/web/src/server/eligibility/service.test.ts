/**
 * Issue #50 (AC-07-17): the one server entry point for eligible dishes. These tests use in-memory fakes for the
 * catalog, the user's rules and the event store; tests/db/eligibility-service.test.ts runs the same entry point
 * against the local Supabase stack.
 *
 * Every test here would fail if getEligibleDishes() returned a dish the shared `eligible()` rejects, filtered on its
 * own terms, or served a user's dishes with rules read for someone else.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { eligible } from "../../engine/eligibility/eligibility";
import { allStatuses, makeDish, makeRules, syntheticCatalog } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, type Dish, type UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { AppEventRow, EventStore } from "../events/log-event";
import { EligibilitySessionError, getEligibleDishes, type EligibilityDeps } from "./service";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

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

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return {
    rows,
    async lastEvent() {
      return null;
    },
    async insert(row) {
      rows.push(row);
    },
  };
}

function fakeDeps(dishes: readonly Dish[], rules: UserRules, sessionUser: string | null = USER) {
  const events = memoryEvents();
  const warnings: string[] = [];
  const deps: EligibilityDeps = {
    sessionUserId: async () => sessionUser,
    userRules: async () => rules,
    catalog: async () => snapshotOf(dishes),
    events,
    warn: (m) => warnings.push(m),
  };
  return { deps, events, warnings };
}

const ids = (r: { dishes: readonly { dish: Dish }[] }) => r.dishes.map((d) => d.dish.dishId);

describe("getEligibleDishes: dietary rules (AC-07-17)", () => {
  it.each(DIETARY_RULES)("never returns a dish that breaks %s, or whose %s status is unknown", async (rule) => {
    const safe = makeDish({ dishId: "SAFE" });
    const breaks = makeDish({ dishId: "BREAKS", dietary: { [rule]: "not_compatible" } });
    const unknown = makeDish({ dishId: "UNKNOWN", dietary: { [rule]: "unknown" } });
    const { deps } = fakeDeps([safe, breaks, unknown], makeRules([rule]));

    const result = await getEligibleDishes(USER, "today", deps);

    expect(ids(result)).toEqual(["SAFE"]);
  });

  it("hides every dish with an unknown status when the user selects all 13 rules", async () => {
    const dishes = DIETARY_RULES.map((rule) => makeDish({ dishId: `U-${rule}`, dietary: { [rule]: "unknown" } }));
    const { deps } = fakeDeps([...dishes, makeDish({ dishId: "SAFE" })], makeRules(DIETARY_RULES));

    expect(ids(await getEligibleDishes(USER, "swipe", deps))).toEqual(["SAFE"]);
  });

  it("returns exactly what eligible() accepts on a large synthetic catalog, with its notes", async () => {
    const catalog = syntheticCatalog(2000, 50);
    const rules = makeRules(["vegetarian", "peanut_free", "halal", "shellfish_free"]);
    const { deps } = fakeDeps(catalog, rules);

    const result = await getEligibleDishes(USER, "today", deps);

    const expected = catalog.filter((d) => eligible(d, rules).ok);
    expect(expected.length).toBeGreaterThan(0);
    expect(ids(result)).toEqual(expected.map((d) => d.dishId));
    for (const { dish, notes } of result.dishes) expect(notes).toEqual(eligible(dish, rules).notes);
    for (const { dish } of result.dishes) {
      for (const rule of rules.dietary) expect(["compatible", "omit_on_request"]).toContain(dish.dietary[rule]);
    }
  });

  it("never returns a custom (llm_lookup) dish", async () => {
    const { deps } = fakeDeps([makeDish({ dishId: "CUSTOM", source: "llm_lookup" })], makeRules());
    expect(ids(await getEligibleDishes(USER, "today", deps))).toEqual([]);
  });
});

describe("getEligibleDishes: personal limits", () => {
  it("applies skip terms: a required ingredient hides the dish; an optional one adds a note", async () => {
    const required = makeDish({
      dishId: "REQ",
      flavourGrammar: { base: [], body: [{ ingredient: "cilantro", prominence: 0.8, drives: [] }], accent: [] },
    });
    const optional = makeDish({
      dishId: "OPT",
      flavourGrammar: {
        base: [],
        body: [{ ingredient: "rice", prominence: 1, drives: [] }],
        accent: [{ ingredient: "cilantro", prominence: 0.1, drives: [], optional: true }],
      },
    });
    const { deps } = fakeDeps([required, optional], { ...makeRules(), skipTerms: ["cilantro"] });

    const result = await getEligibleDishes(USER, "today", deps);

    expect(ids(result)).toEqual(["OPT"]);
    expect(result.dishes[0].notes.map((n) => n.text)).toEqual(["Skip the cilantro."]);
  });

  it("applies the heat ceiling, numbing and Not for me", async () => {
    const hot = makeDish({ dishId: "HOT", flavour: { ...makeDish().flavour, chili_heat: 0.9 } });
    const numbing = makeDish({
      dishId: "NUMB",
      flavourGrammar: { base: [], body: [{ ingredient: "sichuan pepper", prominence: 0.8, drives: [] }], accent: [] },
    });
    const notForMe = makeDish({ dishId: "NFM" });
    const mild = makeDish({ dishId: "MILD" });
    const rules: UserRules = { ...makeRules(), heat: "mild", numbing: "no_numbing", notForMe: ["NFM"] };
    const { deps } = fakeDeps([hot, numbing, notForMe, mild], rules);

    expect(ids(await getEligibleDishes(USER, "swap", deps))).toEqual(["MILD"]);
  });
});

describe("getEligibleDishes: who is asking", () => {
  it("refuses when the signed-in user is not the user asked about (their rules could not be read)", async () => {
    const { deps } = fakeDeps([makeDish({ dishId: "ANY" })], makeRules(), OTHER);
    await expect(getEligibleDishes(USER, "today", deps)).rejects.toBeInstanceOf(EligibilitySessionError);
  });

  it("refuses when no one is signed in", async () => {
    const { deps } = fakeDeps([makeDish({ dishId: "ANY" })], makeRules(), null);
    await expect(getEligibleDishes(USER, "today", deps)).rejects.toBeInstanceOf(EligibilitySessionError);
  });

  it("does not serve dishes when the rules cannot be read", async () => {
    const { deps } = fakeDeps([makeDish({ dishId: "ANY" })], makeRules());
    deps.userRules = async () => {
      throw new Error("rules unavailable");
    };
    await expect(getEligibleDishes(USER, "today", deps)).rejects.toThrow("rules unavailable");
  });

  it("refuses an unknown surface name", async () => {
    const { deps } = fakeDeps([makeDish()], makeRules());
    // @ts-expect-error: not a surface
    await expect(getEligibleDishes(USER, "search", deps)).rejects.toThrow(/surface/);
  });
});

describe("getEligibleDishes: result and eligibility_summary event", () => {
  it("returns the rules, engine version and a by-id map, and logs one eligibility_summary event", async () => {
    const dishes = [
      makeDish({ dishId: "SAFE" }),
      makeDish({ dishId: "PEANUT", dietary: { peanut_free: "not_compatible" } }),
      makeDish({ dishId: "GLUTEN?", dietary: { gluten_free: "unknown" } }),
    ];
    const rules = makeRules(["peanut_free", "gluten_free"]);
    const { deps, events } = fakeDeps(dishes, rules);

    const result = await getEligibleDishes(USER, "today", deps);

    expect(result.surface).toBe("today");
    expect(result.engineVersion).toBe("test-v1");
    expect(result.engineConfig).toBe(DEFAULT_ENGINE_CONFIG);
    expect(result.rules).toEqual(rules);
    expect([...result.dishById.keys()]).toEqual(["SAFE"]);
    expect(result.summary).toEqual({
      nCandidates: 3,
      nEligible: 1,
      excludedBy: { peanut_free: 1, gluten_free: 1, unknown: 1 },
    });

    expect(events.rows).toHaveLength(1);
    const [row] = events.rows;
    expect(row.event_name).toBe("eligibility_summary");
    expect(row.user_id).toBe(USER);
    expect(row.engine_version).toBe("test-v1");
    expect(row.props).toEqual({
      surface: "today",
      n_candidates: 3,
      n_eligible: 1,
      excluded_by: { peanut_free: 1, gluten_free: 1, unknown: 1 },
    });
  });

  it("still serves dishes when the event cannot be written, and warns", async () => {
    const { deps, warnings } = fakeDeps([makeDish({ dishId: "SAFE" })], makeRules());
    deps.events = {
      lastEvent: async () => null,
      insert: async () => {
        throw new Error("app_events down");
      },
    };

    const result = await getEligibleDishes(USER, "today", deps);

    expect(ids(result)).toEqual(["SAFE"]);
    expect(warnings.join("\n")).toMatch(/eligibility_summary/);
  });

  it("returns frozen results, so a caller cannot add a dish back", async () => {
    const { deps } = fakeDeps([makeDish({ dishId: "SAFE" })], makeRules());
    const result = await getEligibleDishes(USER, "today", deps);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.dishes)).toBe(true);
  });

  it("never returns a dish with every status unknown to a user with any rule", async () => {
    const dish = makeDish({ dishId: "ALL-UNKNOWN" });
    const blank = { ...dish, dietary: allStatuses("unknown") };
    for (const rule of DIETARY_RULES) {
      const { deps } = fakeDeps([blank], makeRules([rule]));
      expect(ids(await getEligibleDishes(USER, "group", deps))).toEqual([]);
    }
  });
});
