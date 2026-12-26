/**
 * Issue #67: the Today empty and error states on the server (docs/features/02-today.md AC-02-30, AC-02-31;
 * 07-dietary-safety.md AC-07-16). When nothing fits the user's rules the answer carries no dish at all (never a
 * rule-breaking filler) and logs `today_empty` and `rules_empty_state`; when the picks cannot be built the 503 logs
 * `today_error`. In-memory fakes, as in ./picks.test.ts.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { withTaste } from "../../../tests/taste/route-fixtures";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, type Dish, type UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import { buildTodayPicks, todayPicksResponse, type TodayPicksDeps } from "./picks";
import type { TodaySessionStore } from "./sessions";
import { countRules } from "./states";

const USER = "11111111-1111-4111-8111-111111111111";

// Issue #266: Today runs on the taste model, so every fixture dish carries the taste-model fields (owner answer 3).
const dish = (id: string, extra: Parameters<typeof makeDish>[0] = {}): Dish =>
  withTaste(makeDish({ dishId: `${id}/ref`, conceptId: id, canonicalName: id, countryCode: "NL", region: "Testregion", ...extra }));

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return { rows, lastEvent: async () => null, insert: async (row) => void rows.push(row) };
}

function fakeDeps(dishes: readonly Dish[], rules: UserRules, over: Partial<TodayPicksDeps> = {}) {
  const events = memoryEvents();
  const snapshot: CatalogSnapshot = {
    engineVersion: "test-v1",
    engineConfig: DEFAULT_ENGINE_CONFIG,
    dishes,
    dishById: new Map(dishes.map((d) => [d.dishId, d])),
    regionPriors: [],
    loadMs: 1,
  };
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules: async () => rules,
    catalog: async () => snapshot,
    events: memoryEvents(),
    warn: () => {},
  };
  const sessions: TodaySessionStore = {
    latestSince: async () => null,
    insert: async (userId, s) => ({ ...s, id: "session-1", userId }),
  };
  const deps: TodayPicksDeps = {
    eligibility,
    sessions,
    userContext: async () => ({
      homes: [{ countryCode: "NL", cuisineRegion: "Testregion" }],
      favourites: [],
      profile: null,
      history: { homes: [], eaten: [], loved: [], liked: [] },
      afterFirstBatch: false,
    }),
    events,
    now: () => new Date("2026-12-19T12:00:00.000Z"),
    seed: () => 7,
    clock: () => 0,
    warn: () => {},
    ...over,
  };
  return { deps, events };
}

const ALL_RULES = makeRules([...DIETARY_RULES]);

/** A catalog in which every dish breaks one of the user's rules or has an unknown status for it. */
function ruleBreakingCatalog(): Dish[] {
  return DIETARY_RULES.flatMap((rule) => [
    dish(`BREAKS-${rule}`, { dietary: { [rule]: "not_compatible" } }),
    dish(`UNKNOWN-${rule}`, { dietary: { [rule]: "unknown" } }),
  ]);
}

const named = (events: { rows: AppEventRow[] }, name: string) => events.rows.filter((e) => e.event_name === name);

describe("Today empty state on the server (AC-02-30, AC-07-16) [safety]", () => {
  it("hands out no dish at all when every dish breaks a rule or is unknown for it, for every hunger level", async () => {
    for (const hunger of ["peckish", "hungry", "starving"] as const) {
      const { deps } = fakeDeps(ruleBreakingCatalog(), ALL_RULES);
      const r = await buildTodayPicks(USER, { hunger, mode: "cook", isRefresh: false, utcOffsetMinutes: 0 }, deps);
      expect(r.empty).toBe(true);
      expect(r.picks).toEqual([]);
      // No filler, and no home guarantee claimed either (AC-02-12).
      expect(r.home.slot).toBeNull();
      expect(r.home.status).not.toBe("guaranteed");
    }
  });

  it("the HTTP answer names no dish from the catalog", async () => {
    const catalog = ruleBreakingCatalog();
    const { deps } = fakeDeps(catalog, ALL_RULES);
    const res = await todayPicksResponse(
      new Request("http://localhost/api/today/picks", { method: "POST", body: JSON.stringify({ hunger: "hungry", mode: "eat_out" }) }),
      deps,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const d of catalog) expect(text).not.toContain(d.conceptId);
    expect(JSON.parse(text)).toMatchObject({ empty: true, picks: [] });
  });

  it("logs today_empty and rules_empty_state with the rule count, and nothing personal", async () => {
    const rules: UserRules = { ...makeRules(["peanut_free", "vegan"]), skipTerms: ["cilantro"] };
    const { deps, events } = fakeDeps([dish("P", { dietary: { peanut_free: "not_compatible" } })], rules);
    await buildTodayPicks(USER, { hunger: "hungry", mode: "cook", isRefresh: false, utcOffsetMinutes: 0 }, deps);

    expect(named(events, "today_empty").map((e) => e.props)).toEqual([{ reason: "no_eligible_dish" }]);
    const empty = named(events, "rules_empty_state");
    expect(empty.map((e) => e.props)).toEqual([{ surface: "today", n_rules: 2 }]);
    expect(empty[0].engine_version).toBe("test-v1");
    expect(JSON.stringify(events.rows)).not.toMatch(/peanut|vegan|cilantro/);
  });

  it("logs neither event when there are picks", async () => {
    const { deps, events } = fakeDeps([dish("A"), dish("B"), dish("C")], makeRules());
    const r = await buildTodayPicks(USER, { hunger: "hungry", mode: "cook", isRefresh: false, utcOffsetMinutes: 0 }, deps);
    expect(r.empty).toBe(false);
    expect(named(events, "today_empty")).toEqual([]);
    expect(named(events, "rules_empty_state")).toEqual([]);
  });

  it("still answers with the empty state when the events cannot be written", async () => {
    const failing: EventStore = {
      lastEvent: async () => null,
      insert: async () => {
        throw new Error("down");
      },
    };
    const { deps } = fakeDeps(ruleBreakingCatalog(), ALL_RULES, { events: failing });
    const r = await buildTodayPicks(USER, { hunger: "hungry", mode: "cook", isRefresh: false, utcOffsetMinutes: 0 }, deps);
    expect(r.empty).toBe(true);
  });
});

describe("Today error state on the server (AC-02-31)", () => {
  it("logs today_error with an error code when the picks cannot be built, and still answers 503", async () => {
    const { deps, events } = fakeDeps([dish("A")], makeRules(), {
      userContext: async () => Promise.reject(new Error("secret internals")),
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await todayPicksResponse(
      new Request("http://localhost/api/today/picks", { method: "POST", body: JSON.stringify({ hunger: "hungry", mode: "cook" }) }),
      deps,
    );
    errors.mockRestore();
    expect(res.status).toBe(503);
    expect(named(events, "today_error").map((e) => e.props)).toEqual([{ error_code: "picks_unavailable" }]);
    expect(JSON.stringify(events.rows)).not.toContain("secret");
  });

  it("answers 503 even when today_error cannot be written", async () => {
    const failing: EventStore = {
      lastEvent: async () => null,
      insert: async () => {
        throw new Error("down");
      },
    };
    const { deps } = fakeDeps([dish("A")], makeRules(), {
      events: failing,
      userContext: async () => Promise.reject(new Error("boom")),
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await todayPicksResponse(
      new Request("http://localhost/api/today/picks", { method: "POST", body: JSON.stringify({ hunger: "hungry", mode: "cook" }) }),
      deps,
    );
    errors.mockRestore();
    expect(res.status).toBe(503);
  });
});

describe("countRules", () => {
  it("counts dietary rules only, as onboarding and Swipe do; skip terms, heat and numbing are not counted", () => {
    expect(countRules(makeRules())).toBe(0);
    expect(countRules({ ...makeRules(["halal"]), skipTerms: ["mint", "olives"], heat: "not_spicy" })).toBe(1);
  });
});
