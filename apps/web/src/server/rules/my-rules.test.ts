/**
 * Issue #89 (feature 05, AC-05-14 to AC-05-16): reading and saving My rules on the server, the rules_changed event,
 * and (AC-05-15 [safety]) that a rule saved here hides a stored Today pick that breaks it on the next read, through
 * getEligibleDishes and the re-check of issue #75. In-memory fakes; the Supabase half is the onboarding repository
 * (tests/db/onboarding-repo.test.ts), and e2e/my-rules.spec.ts runs the screen against the local stack.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import type { DietaryRule, Dish, UserRules } from "../../engine/types";
import type { MyRulesSettings } from "../../features/my-rules/summary";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { recheckTodayPicks } from "../eligibility/recheck";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import type { StoredHeat } from "../repos/onboarding";
import type { StoredPick } from "../today/sessions";
import { loadMyRules, saveMyRules, type MyRulesStore } from "./my-rules";

const USER = "11111111-1111-4111-8111-111111111111";

function memoryStore(initial: Partial<{ rules: DietaryRule[]; skipTerms: string[]; heat: StoredHeat | null }> = {}) {
  const state = {
    rules: initial.rules ?? ([] as DietaryRule[]),
    skipTerms: initial.skipTerms ?? ([] as string[]),
    heat: initial.heat === undefined ? ({ heat: "medium", numbing: "a_little", heatChangedAt: null } as StoredHeat) : initial.heat,
  };
  const writes: string[] = [];
  const store: MyRulesStore = {
    getRules: async () => [...state.rules],
    saveRules: async (_u, rules) => {
      writes.push("rules");
      state.rules = [...rules];
    },
    getSkipTerms: async () => [...state.skipTerms],
    saveSkipTerms: async (_u, terms) => {
      writes.push("skips");
      state.skipTerms = [...terms];
      return state.skipTerms;
    },
    getHeat: async () => (state.heat ? { ...state.heat } : null),
    saveHeat: async (_u, setting) => {
      writes.push("heat");
      state.heat = { ...setting, heatChangedAt: null };
    },
  };
  return { store, state, writes };
}

function memoryEvents() {
  const rows: AppEventRow[] = [];
  const events: EventStore = { lastEvent: async () => null, insert: async (row) => void rows.push(row) };
  return { events, rows };
}

const settings = (over: Partial<MyRulesSettings> = {}): MyRulesSettings => ({
  rules: [],
  skipTerms: [],
  heat: "medium",
  numbing: "a_little",
  ...over,
});

describe("loadMyRules", () => {
  it("reads the saved rules, skips, heat and numbing", async () => {
    const { store } = memoryStore({ rules: ["vegan"], skipTerms: ["cilantro"] });
    expect(await loadMyRules(store, USER)).toEqual(settings({ rules: ["vegan"], skipTerms: ["cilantro"] }));
  });

  it("shows the strictest heat when no heat row exists, as eligibility reads it (fails closed)", async () => {
    const { store } = memoryStore({ heat: null });
    expect(await loadMyRules(store, USER)).toEqual(settings({ heat: "not_spicy", numbing: "no_numbing" }));
  });
});

describe("saveMyRules (AC-05-14, AC-05-16)", () => {
  it("saves an added rule at once, says it is not loosening, and logs rules_changed with counts only", async () => {
    const { store, state, writes } = memoryStore();
    const { events, rows } = memoryEvents();
    const result = await saveMyRules(store, events, USER, settings({ rules: ["peanut_free"] }));
    expect(result).toEqual({ ok: true, loosened: false, settings: settings({ rules: ["peanut_free"] }) });
    expect(state.rules).toEqual(["peanut_free"]);
    expect(writes).toEqual(["rules"]);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_name).toBe("rules_changed");
    expect(rows[0].props).toEqual({
      added: 1,
      removed: 0,
      heat_from: "medium",
      heat_to: "medium",
      numbing_from: "a_little",
      numbing_to: "a_little",
      skips_changed: 0,
    });
    // No event names which allergens a user has (feature 07 analytics): counts only.
    expect(JSON.stringify(rows[0].props)).not.toContain("peanut");
  });

  it("marks a removed rule, a removed skip, raised heat and relaxed numbing as loosening", async () => {
    const cases: [Partial<MyRulesSettings>, Partial<MyRulesSettings>][] = [
      [{ rules: ["vegan"] }, {}],
      [{ skipTerms: ["cilantro"] }, {}],
      [{}, { heat: "extra_hot" }],
      [{}, { numbing: "bring_the_tingle" }],
    ];
    for (const [before, after] of cases) {
      const { store } = memoryStore({
        rules: [...(before.rules ?? [])],
        skipTerms: [...(before.skipTerms ?? [])],
      });
      const result = await saveMyRules(store, memoryEvents().events, USER, settings(after));
      expect(result).toMatchObject({ ok: true, loosened: true });
    }
  });

  it("logs heat and numbing moves and the number of skips changed", async () => {
    const { store, state, writes } = memoryStore({ skipTerms: ["cilantro"] });
    const { events, rows } = memoryEvents();
    await saveMyRules(store, events, USER, settings({ heat: "hot", numbing: "no_numbing", skipTerms: ["Blue  Cheese"] }));
    expect(state.skipTerms).toEqual(["blue cheese"]);
    expect(state.heat).toMatchObject({ heat: "hot", numbing: "no_numbing" });
    expect(writes.sort()).toEqual(["heat", "skips"]);
    expect(rows[0].props).toEqual({
      added: 0,
      removed: 0,
      heat_from: "medium",
      heat_to: "hot",
      numbing_from: "a_little",
      numbing_to: "no_numbing",
      skips_changed: 2,
    });
  });

  it("writes nothing and logs nothing when nothing changed", async () => {
    const { store, writes } = memoryStore({ rules: ["halal"] });
    const { events, rows } = memoryEvents();
    const result = await saveMyRules(store, events, USER, settings({ rules: ["halal"] }));
    expect(result).toEqual({ ok: true, loosened: false, settings: settings({ rules: ["halal"] }) });
    expect(writes).toEqual([]);
    expect(rows).toEqual([]);
  });

  it("refuses input that is not a full, valid setting and changes nothing", async () => {
    const bad: unknown[] = [
      null,
      "vegan",
      { ...settings(), rules: ["no_such_rule"] },
      { ...settings(), heat: "volcanic" },
      { ...settings(), numbing: undefined },
      { ...settings(), skipTerms: ["<script>"] },
      { rules: [], skipTerms: [] },
    ];
    for (const raw of bad) {
      const { store, writes } = memoryStore();
      const { events, rows } = memoryEvents();
      expect(await saveMyRules(store, events, USER, raw)).toEqual({ ok: false, errorCode: "invalid_input" });
      expect(writes).toEqual([]);
      expect(rows).toEqual([]);
    }
  });

  it("reports save_failed when the store throws", async () => {
    const { store } = memoryStore();
    store.saveRules = async () => {
      throw new Error("db down");
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await saveMyRules(store, memoryEvents().events, USER, settings({ rules: ["vegan"] }))).toEqual({
      ok: false,
      errorCode: "save_failed",
    });
  });

  it("keeps the save when the event cannot be written", async () => {
    const { store, state } = memoryStore();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const events: EventStore = {
      lastEvent: async () => null,
      insert: async () => {
        throw new Error("events down");
      },
    };
    expect(await saveMyRules(store, events, USER, settings({ rules: ["vegan"] }))).toMatchObject({ ok: true });
    expect(state.rules).toEqual(["vegan"]);
  });
});

describe("a rule added in My rules hides stored picks that break it (AC-05-15) [safety]", () => {
  const dish = (id: string, extra: Parameters<typeof makeDish>[0] = {}) =>
    makeDish({ dishId: `${id}/ref`, conceptId: id, canonicalName: id, countryCode: "NL", region: "Testregion", ...extra });

  it("drops the stored pick with peanuts and never refills with a dish of unknown peanut status", async () => {
    const peanut = dish("satay", { dietary: { peanut_free: "not_compatible" } });
    const unknown = dish("mystery", { dietary: { peanut_free: "unknown" } });
    const fine = Array.from({ length: 8 }, (_, i) => dish(`fine-${i}`));
    const catalog: Dish[] = [peanut, unknown, ...fine];
    const snapshot: CatalogSnapshot = {
      engineVersion: "test-v1",
      engineConfig: DEFAULT_ENGINE_CONFIG,
      dishes: catalog,
      dishById: new Map(catalog.map((d) => [d.dishId, d])),
      regionPriors: [],
      loadMs: 1,
    };

    const { store } = memoryStore({ heat: { heat: "extra_hot", numbing: "bring_the_tingle", heatChangedAt: null } });
    // The eligibility function reads the same rows My rules writes.
    const userRules = async (): Promise<UserRules> => {
      const current = await loadMyRules(store, USER);
      return { dietary: current.rules, heat: current.heat, numbing: current.numbing, skipTerms: current.skipTerms, notForMe: [] };
    };
    const deps: EligibilityDeps = {
      sessionUserId: async () => USER,
      userRules,
      catalog: async () => snapshot,
      events: { lastEvent: async () => null, insert: async () => {} },
      warn: () => {},
    };
    const stored: StoredPick[] = [
      { slot: 1, segment: "cook", dishId: peanut.dishId, tag: null },
      { slot: 2, segment: "cook", dishId: fine[0].dishId, tag: null },
      { slot: 3, segment: "cook", dishId: fine[1].dishId, tag: null },
    ];
    const refill = {
      hunger: "hungry" as const,
      seed: 7,
      context: {
        homes: [],
        favourites: [],
        profile: null,
        history: { homes: [], eaten: [], loved: [], liked: [] },
        afterFirstBatch: false,
      },
    };

    const before = recheckTodayPicks(stored, await getEligibleDishes(USER, "today", deps), refill);
    expect(before.picks.map((p) => p.dishId)).toContain(peanut.dishId);

    const saved = await saveMyRules(store, memoryEvents().events, USER, {
      ...(await loadMyRules(store, USER)),
      rules: ["peanut_free"],
    });
    expect(saved).toMatchObject({ ok: true, loosened: false });

    const after = recheckTodayPicks(stored, await getEligibleDishes(USER, "today", deps), refill);
    const shown = after.picks.map((p) => p.dishId);
    expect(after.dropped.map((p) => p.dishId)).toEqual([peanut.dishId]);
    expect(shown).not.toContain(peanut.dishId);
    expect(shown).not.toContain(unknown.dishId);
    expect(shown).toHaveLength(3);
  });
});
