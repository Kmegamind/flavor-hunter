/**
 * Issue #63: POST /api/today/picks (docs/features/02-today.md AC-02-03, AC-02-04). In-memory fakes for the catalog,
 * the user's rules, the stored Today sessions and the event store; tests/db/today-picks.test.ts runs the same
 * service against the local Supabase stack.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { withTaste } from "../../../tests/taste/route-fixtures";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { flavour } from "../../engine/profile/test-fixtures";
import { DIETARY_RULES, type Dish, type UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import type { EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import {
  buildTodayPicks,
  dishView,
  localDayStart,
  parseTodayPicksRequest,
  TODAY_PICKS_BUDGET_MS,
  todayPicksResponse,
  type TodayPicksDeps,
  type TodayPicksRequest,
  type TodayUserContext,
} from "./picks";
import type { NewTodaySession, TodaySession, TodaySessionStore } from "./sessions";

const USER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-18T18:00:00.000Z");

/**
 * Issue #266: Today runs on the taste model (buildToday), so every fixture dish carries the taste-model fields (owner
 * answer 3; distinct families, tests/taste/route-fixtures.ts) and a make time within every hunger's limit, so three
 * picks can go to Cook at home (AC-12-17; an unknown make time eats out, owner answer 2).
 */
function dish(id: string, extra: Parameters<typeof makeDish>[0] = {}): Dish {
  return withTaste(
    makeDish({ dishId: `${id}/ref`, conceptId: id, canonicalName: id, countryCode: "NL", region: "Testregion", makeTimeMin: 10, ...extra }),
  );
}
const mains = (prefix: string, n: number, extra: Parameters<typeof makeDish>[0] = {}) =>
  Array.from({ length: n }, (_, i) => dish(`${prefix}-${String(i).padStart(3, "0")}`, extra));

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
    lastEvent: async () => null,
    async insert(row) {
      rows.push(row);
    },
  };
}

function memorySessions(): TodaySessionStore & { rows: TodaySession[] } {
  const rows: TodaySession[] = [];
  return {
    rows,
    async latestSince(userId, since) {
      const mine = rows.filter((r) => r.userId === userId && r.createdAt >= since.toISOString());
      return mine.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null;
    },
    async insert(userId, s: NewTodaySession) {
      const row: TodaySession = { ...s, id: `session-${rows.length + 1}`, userId, createdAt: s.createdAt };
      rows.push(row);
      return row;
    },
  };
}

const noContext: TodayUserContext = {
  homes: [],
  favourites: [],
  profile: null,
  history: { homes: [], eaten: [], loved: [], liked: [] },
  afterFirstBatch: false,
};

function fakeDeps(
  dishes: readonly Dish[],
  options: { rules?: UserRules; context?: Partial<TodayUserContext>; sessionUser?: string | null; now?: Date } = {},
) {
  const events = memoryEvents();
  const sessions = memorySessions();
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => (options.sessionUser === undefined ? USER : options.sessionUser),
    userRules: async () => options.rules ?? makeRules(),
    catalog: async () => snapshotOf(dishes),
    events: memoryEvents(),
    warn: () => {},
  };
  let clock = 0;
  const deps: TodayPicksDeps = {
    eligibility,
    sessions,
    userContext: async () => ({ ...noContext, ...options.context }),
    events,
    now: () => options.now ?? NOW,
    seed: () => 7,
    clock: () => (clock += 5),
    warn: () => {},
  };
  return { deps, events, sessions };
}

const request = (over: Partial<TodayPicksRequest> = {}): TodayPicksRequest => ({
  hunger: "hungry",
  mode: "cook",
  isRefresh: false,
  utcOffsetMinutes: 0,
  ...over,
});

const pickIds = (r: { picks: readonly { dish: { dishId: string } }[] }) => r.picks.map((p) => p.dish.dishId);

describe("buildTodayPicks: 3 + 3 picks from eligible dishes (AC-02-04, AC-02-07)", () => {
  it("returns 3 Cook at home picks in slots 1-3 and 3 Eat out picks in slots 4-6", async () => {
    const { deps } = fakeDeps(mains("D", 20));
    const r = await buildTodayPicks(USER, request(), deps);
    expect(r.picks.map((p) => [p.slot, p.segment])).toEqual([
      [1, "cook"],
      [2, "cook"],
      [3, "cook"],
      [4, "eat"],
      [5, "eat"],
      [6, "eat"],
    ]);
    expect(new Set(pickIds(r)).size).toBe(6);
    expect(r.complete).toBe(true);
    expect(r.partial).toBe(false);
  });

  it.each(DIETARY_RULES)("never picks a dish that breaks %s or whose status for it is unknown", async (rule) => {
    const breaks = mains("BREAKS", 10, { dietary: { [rule]: "not_compatible" } });
    const unknown = mains("UNKNOWN", 10, { dietary: { [rule]: "unknown" } });
    const safe = mains("SAFE", 6);
    const { deps, sessions } = fakeDeps([...breaks, ...unknown, ...safe], { rules: makeRules([rule]) });
    const r = await buildTodayPicks(USER, request(), deps);
    expect(pickIds(r).sort()).toEqual(safe.map((d) => d.dishId).sort());
    expect(sessions.rows[0].picks.every((p) => p.dishId.startsWith("SAFE"))).toBe(true);
  });

  it("never picks a custom (looked-up) dish", async () => {
    const custom = mains("CUSTOM", 10, { source: "llm_lookup" });
    const { deps } = fakeDeps([...custom, ...mains("SAFE", 6)]);
    const r = await buildTodayPicks(USER, request(), deps);
    expect(pickIds(r).every((id) => id.startsWith("SAFE"))).toBe(true);
  });

  it("returns no picks and the empty state when nothing fits the rules (AC-02-30), and still stores the session", async () => {
    const { deps, sessions } = fakeDeps(mains("PEANUT", 8, { dietary: { peanut_free: "not_compatible" } }), {
      rules: makeRules(["peanut_free"]),
    });
    const r = await buildTodayPicks(USER, request(), deps);
    expect(r.picks).toEqual([]);
    expect(r.empty).toBe(true);
    expect(r.partial).toBe(true);
    expect(sessions.rows).toHaveLength(1);
    expect(sessions.rows[0].picks).toEqual([]);
  });

  it("fails closed when the signed-in user is not the user asked about", async () => {
    const { deps, sessions } = fakeDeps(mains("D", 20), { sessionUser: "22222222-2222-4222-8222-222222222222" });
    await expect(buildTodayPicks(USER, request(), deps)).rejects.toThrow();
    expect(sessions.rows).toHaveLength(0);
  });
});

describe("buildTodayPicks: what each card needs for its diet tags and safety notes (AC-07-14, AC-07-15)", () => {
  it("carries the user's dietary rules, the omit-on-request note and the dish's hidden-ingredient risks", async () => {
    const askPork = mains("ASK", 20, {
      dietary: { pork_free: "omit_on_request" },
      hiddenIngredientRisks: "Broth may be made with pork bones",
    });
    const { deps } = fakeDeps(askPork, { rules: makeRules(["pork_free", "dairy_free"]) });
    const r = await buildTodayPicks(USER, request(), deps);
    expect(r.picks).toHaveLength(6);
    for (const p of r.picks) {
      expect(p.dietaryRules).toEqual(["pork_free", "dairy_free"]);
      expect(p.notes).toEqual([{ rule: "pork_free", text: "Ask for it without the pork." }]);
      expect(p.dish.hiddenIngredientRisks).toBe("Broth may be made with pork bones");
    }
  });

  it("sends an empty rule list and a null risk when the user has no rules and the dish records none", async () => {
    const { deps } = fakeDeps(mains("D", 20));
    const r = await buildTodayPicks(USER, request(), deps);
    expect(r.picks.every((p) => p.dietaryRules.length === 0 && p.dish.hiddenIngredientRisks === null)).toBe(true);
  });
});

describe("buildTodayPicks: persisted per session", () => {
  it("stores hunger, mode, is_refresh and the picks with slot, segment, dish id and tag", async () => {
    const { deps, sessions } = fakeDeps(mains("D", 20));
    const r = await buildTodayPicks(USER, request({ hunger: "starving", mode: "eat_out", isRefresh: true }), deps);
    expect(sessions.rows).toHaveLength(1);
    const row = sessions.rows[0];
    expect(row).toMatchObject({ userId: USER, hunger: "starving", mode: "eat_out", isRefresh: true });
    // An empty history makes every region new for the user.
    expect(row.picks).toEqual(
      r.picks.map((p) => ({ slot: p.slot, segment: p.segment, dishId: p.dish.dishId, tag: "new_for_you" })),
    );
    expect(r.sessionId).toBe(row.id);
  });

  it("stores and returns the Taste of home tag on the home pick (AC-02-11)", async () => {
    const home = dish("HOME-1", { countryCode: "JP", region: "East Asia" });
    const { deps, sessions } = fakeDeps([...mains("D", 20), home], {
      context: { homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }] },
    });
    const r = await buildTodayPicks(USER, request(), deps);
    const homePick = r.picks.find((p) => p.dish.dishId === home.dishId);
    expect(homePick?.tag).toBe("taste_of_home");
    expect(r.home.status).toBe("guaranteed");
    expect(r.home.slot).toBe(homePick?.slot);
    expect(sessions.rows[0].picks.find((p) => p.dishId === home.dishId)?.tag).toBe("taste_of_home");
  });

  it("stores the You loved this tag as `loved`, as documented on today_sessions.picks", async () => {
    const all = mains("D", 6);
    const { deps, sessions } = fakeDeps(all, {
      context: { history: { homes: [], eaten: [], loved: [all[0]], liked: [] } },
    });
    const r = await buildTodayPicks(USER, request(), deps);
    expect(r.picks.find((p) => p.dish.dishId === all[0].dishId)?.tag).toBe("you_loved_this");
    expect(sessions.rows[0].picks.find((p) => p.dishId === all[0].dishId)?.tag).toBe("loved");
  });
});

describe("buildTodayPicks: no repeats from the last refresh of the same day (AC-02-04)", () => {
  it("excludes the previous six on a same-day refresh when 6 or more fresh dishes remain", async () => {
    const { deps } = fakeDeps(mains("D", 12));
    const first = await buildTodayPicks(USER, request(), deps);
    const second = await buildTodayPicks(USER, request({ isRefresh: true }), deps);
    expect(pickIds(second).filter((id) => pickIds(first).includes(id))).toEqual([]);
  });

  it("only looks at the last refresh: picks from two refreshes ago may come back", async () => {
    const { deps } = fakeDeps(mains("D", 12));
    const first = await buildTodayPicks(USER, request(), deps);
    const second = await buildTodayPicks(USER, request({ isRefresh: true }), deps);
    const third = await buildTodayPicks(USER, request({ isRefresh: true }), deps);
    expect(pickIds(third).filter((id) => pickIds(second).includes(id))).toEqual([]);
    expect(pickIds(third).sort()).toEqual(pickIds(first).sort());
  });

  // Kept as is in #266 round 2 (AC-02-04): a repeat only fills places that fresh dishes cannot, so every fresh dish
  // is shown. Rebuilding the whole board without the exclusion can drop the fresh dishes.
  it("repeats previous dishes when fewer than 6 fresh dishes remain, and still shows six", async () => {
    const { deps } = fakeDeps(mains("D", 8));
    const first = await buildTodayPicks(USER, request(), deps);
    const second = await buildTodayPicks(USER, request({ isRefresh: true }), deps);
    expect(second.picks).toHaveLength(6);
    const fresh = mains("D", 8).map((d) => d.dishId).filter((id) => !pickIds(first).includes(id));
    for (const id of fresh) expect(pickIds(second)).toContain(id);
  });

  it("does not exclude picks shown on an earlier local day", async () => {
    const all = mains("D", 12);
    const { deps, sessions } = fakeDeps(all);
    const yesterday = await buildTodayPicks(USER, request(), { ...deps, now: () => new Date("2026-12-17T20:00:00Z") });
    expect(sessions.rows).toHaveLength(1);
    const today = await buildTodayPicks(USER, request(), deps);
    // Same seed and no exclusion: the same six as yesterday.
    expect(pickIds(today).sort()).toEqual(pickIds(yesterday).sort());
  });

  it("uses the user's local day: 23:30 the evening before in UTC-5 is still the same day as 01:00 UTC", async () => {
    const { deps } = fakeDeps(mains("D", 12));
    const offset = -300;
    const evening = new Date("2026-12-18T04:30:00Z"); // 23:30 on Dec 17 local
    const later = new Date("2026-12-18T04:50:00Z"); // 23:50 on Dec 17 local
    const first = await buildTodayPicks(USER, request({ utcOffsetMinutes: offset }), { ...deps, now: () => evening });
    const second = await buildTodayPicks(USER, request({ utcOffsetMinutes: offset, isRefresh: true }), {
      ...deps,
      now: () => later,
    });
    expect(pickIds(second).filter((id) => pickIds(first).includes(id))).toEqual([]);
  });
});

describe("buildTodayPicks: a same-day refresh never shows more than 3 Cook at home picks (AC-02-04, AC-12-17; #266 round 5)", () => {
  // review-correctness.md finding 2: when the refresh fills with repeats, families collide and the first visit and
  // the refresh use different seeds (production seeds each request), a board could get 4 Cook at home picks.
  // Fixture: n dishes (6 to 11) in only 4 families (eat_format x main), half cookable within the Hungry limit and
  // half not (a make time far above every hunger's limit). Every board must keep the AC-02-04 / AC-12-17 caps.
  const FAMILIES = [
    { eatFormat: "rice_plate", mainIngredient: "pork" },
    { eatFormat: "noodle_soup", mainIngredient: "beef" },
    { eatFormat: "wrap_bread", mainIngredient: "poultry" },
    { eatFormat: "soup_stew_bowl", mainIngredient: "fish" },
  ];
  const HUNGRY_COOK_LIMIT_MIN = 45; // 02 / 12 cook-time limit for Hungry
  const collided = (n: number): Dish[] =>
    Array.from({ length: n }, (_, i) =>
      withTaste(
        makeDish({
          dishId: `F-${String(i).padStart(3, "0")}/ref`,
          conceptId: `F-${String(i).padStart(3, "0")}`,
          canonicalName: `F-${i}`,
          countryCode: "NL",
          region: "Testregion",
          makeTimeMin: i % 2 === 0 ? 10 : 200,
        }),
        FAMILIES[i % FAMILIES.length],
      ),
    );

  function checkBoard(r: Awaited<ReturnType<typeof buildTodayPicks>>, dishes: readonly Dish[], label: string) {
    const cook = r.picks.filter((p) => p.segment === "cook");
    expect(cook.length, `${label}: Cook at home picks`).toBeLessThanOrEqual(3);
    // At most six (with only 4 families the first board may hold fewer: no two picks share a family, AC-12-16).
    expect(r.picks.length, `${label}: picks`).toBeLessThanOrEqual(6);
    expect(r.picks.length, `${label}: picks`).toBeGreaterThan(0);
    for (const id of pickIds(r)) expect(dishes.some((d) => d.dishId === id), `${label}: ${id} from the catalog`).toBe(true);
    expect(new Set(pickIds(r)).size, `${label}: distinct dishes`).toBe(r.picks.length);
    for (const p of cook) {
      expect(p.dish.makeTimeMin ?? Infinity, `${label}: ${p.dish.dishId} cookable`).toBeLessThanOrEqual(HUNGRY_COOK_LIMIT_MIN);
    }
  }

  // Owner answer (2026-12-25): a property test over 1,000 seeds, including the same-day refresh.
  const SEEDS = 1000;
  it(`holds for ${SEEDS} seeds over catalog sizes 6 to 11 (first visit with one seed, refresh with another)`, async () => {
    const catalogs = new Map(Array.from({ length: 6 }, (_, k) => [6 + k, collided(6 + k)]));
    let boards = 0;
    for (let s = 0; s < SEEDS; s += 1) {
      const n = 6 + (s % 6);
      const dishes = catalogs.get(n)!;
      const seeds = [s, s + SEEDS];
      let call = 0;
      const { deps } = fakeDeps(dishes);
      const seeded: TodayPicksDeps = { ...deps, seed: () => seeds[Math.min(call++, 1)]! };
      const first = await buildTodayPicks(USER, request(), seeded);
      checkBoard(first, dishes, `n=${n} seed=${s} first`);
      const refresh = await buildTodayPicks(USER, request({ isRefresh: true }), seeded);
      checkBoard(refresh, dishes, `n=${n} seeds=${s}/${s + SEEDS} refresh`);
      boards += 2;
    }
    expect(boards).toBe(2 * SEEDS);
  }, 120_000);
});

describe("buildTodayPicks: picks_shown event and budget (AC-02-03)", () => {
  it("logs picks_shown with the PRD props", async () => {
    const home = dish("HOME-1", { countryCode: "JP", region: "East Asia" });
    const { deps, events } = fakeDeps([...mains("D", 20), home], {
      context: { homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }], afterFirstBatch: true },
    });
    const r = await buildTodayPicks(USER, request({ hunger: "peckish", isRefresh: true }), deps);
    const shown = events.rows.filter((e) => e.event_name === "picks_shown");
    expect(shown).toHaveLength(1);
    expect(shown[0].engine_version).toBe("test-v1");
    expect(shown[0].props).toEqual({
      hunger: "peckish",
      is_refresh: true,
      latency_ms: r.latencyMs,
      partial: false,
      home_segment: r.picks.find((p) => p.tag === "taste_of_home")?.segment,
      dish_ids: pickIds(r),
      tags: r.picks.map((p) => p.tag),
      after_first_batch: true,
      seed: 7,
      snapshot_id: null,
      slots: r.picks.map((p) => ({
        slot: p.slot,
        segment: p.segment,
        dish_id: p.dish.dishId,
        slot_kind: p.slot === r.home.slot ? "home" : "top",
        rank: p.slot <= 3 ? p.slot : p.slot - 3,
      })),
    });
  });

  it("returns the picks even when the event cannot be written", async () => {
    const { deps } = fakeDeps(mains("D", 20));
    const failing: EventStore = {
      lastEvent: async () => null,
      insert: async () => {
        throw new Error("down");
      },
    };
    const r = await buildTodayPicks(USER, request(), { ...deps, events: failing });
    expect(r.picks).toHaveLength(6);
  });

  it("builds picks from a 3,000-dish catalog within the 2 s budget", async () => {
    const big = [
      ...mains("D", 2500),
      ...mains("JP", 500, { countryCode: "JP", region: "East Asia", mealRole: "snack" }),
    ];
    const { deps } = fakeDeps(big, { context: { homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }] } });
    const started = performance.now();
    const r = await buildTodayPicks(USER, request({ hunger: "peckish" }), { ...deps, clock: () => performance.now() });
    const elapsed = performance.now() - started;
    expect(r.picks).toHaveLength(6);
    expect(elapsed).toBeLessThan(TODAY_PICKS_BUDGET_MS);
    expect(r.latencyMs).toBeLessThan(TODAY_PICKS_BUDGET_MS);
  });
});

describe("localDayStart", () => {
  it("is UTC midnight with offset 0", () => {
    expect(localDayStart(new Date("2026-12-18T18:00:00Z"), 0).toISOString()).toBe("2026-12-18T00:00:00.000Z");
  });
  it("is local midnight for a positive offset", () => {
    // 00:30 on Dec 19 at UTC+9 is 15:30Z on Dec 18; local midnight is 15:00Z.
    expect(localDayStart(new Date("2026-12-18T15:30:00Z"), 540).toISOString()).toBe("2026-12-18T15:00:00.000Z");
  });
  it("is local midnight for a negative offset", () => {
    expect(localDayStart(new Date("2026-12-18T04:30:00Z"), -300).toISOString()).toBe("2026-12-17T05:00:00.000Z");
  });
});

describe("parseTodayPicksRequest", () => {
  it("accepts a valid body and fills defaults", () => {
    expect(parseTodayPicksRequest({ hunger: "peckish", mode: "eat_out" })).toEqual({
      hunger: "peckish",
      mode: "eat_out",
      isRefresh: false,
      utcOffsetMinutes: 0,
    });
  });
  it.each([
    [null],
    [{}],
    [{ hunger: "ravenous", mode: "cook" }],
    [{ hunger: "hungry", mode: "takeaway" }],
    [{ hunger: "hungry", mode: "cook", isRefresh: "yes" }],
    [{ hunger: "hungry", mode: "cook", utcOffsetMinutes: 1.5 }],
    [{ hunger: "hungry", mode: "cook", utcOffsetMinutes: 2000 }],
  ])("rejects %j", (body) => {
    expect(parseTodayPicksRequest(body)).toBeNull();
  });
});

describe("todayPicksResponse", () => {
  const post = (body: unknown) =>
    new Request("http://localhost/api/today/picks", { method: "POST", body: JSON.stringify(body) });

  it("answers 401 when signed out", async () => {
    const { deps } = fakeDeps(mains("D", 20), { sessionUser: null });
    const res = await todayPicksResponse(post({ hunger: "hungry", mode: "cook" }), deps);
    expect(res.status).toBe(401);
  });

  it("answers 400 for a bad body", async () => {
    const { deps } = fakeDeps(mains("D", 20));
    const res = await todayPicksResponse(post({ hunger: "ravenous", mode: "cook" }), deps);
    expect(res.status).toBe(400);
  });

  it("answers 200 with six picks and no taste numbers, uncached", async () => {
    const { deps } = fakeDeps(mains("D", 20));
    const res = await todayPicksResponse(post({ hunger: "hungry", mode: "cook" }), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.picks).toHaveLength(6);
    expect(JSON.stringify(body)).not.toMatch(/flavour|chili_heat|richness/);
  });

  it("answers 503 without internals when the build fails", async () => {
    const { deps } = fakeDeps(mains("D", 20));
    const broken = { ...deps, userContext: async () => Promise.reject(new Error("secret internals")) };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await todayPicksResponse(post({ hunger: "hungry", mode: "cook" }), broken);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
    errors.mockRestore();
  });
});

describe("buildTodayPicks: swap chips on each card (issue #84, AC-02-20)", () => {
  // Issue #266: bitter 0 in these vectors. At the old 0.5 every dish is bitter-led (BITTER_LED_MIN), and Today keeps
  // bitter-led dishes back until the user has answered one (AC-12-15), so the board would be empty.
  it("offers a chip only when an eligible, clearly different dish exists for it", async () => {
    const plain = mains("D", 10, { flavour: flavour({ chili_heat: 0.5, bitter: 0 }) });
    const hot = dish("HOT", { flavour: flavour({ chili_heat: 0.9, bitter: 0 }) });
    const { deps } = fakeDeps([...plain, hot]);
    const r = await buildTodayPicks(USER, request(), deps);
    expect(r.picks).toHaveLength(6);
    const kinds = (p: (typeof r.picks)[number]) => (p.swaps ?? []).map((c) => c.kind);
    const hotCard = r.picks.find((p) => p.dish.dishId === "HOT/ref");
    if (hotCard) {
      // HOT is on the board: its card can go milder, and no other card can go spicier.
      expect(kinds(hotCard)).toEqual(["milder"]);
      expect(r.picks.filter((p) => p !== hotCard).every((p) => kinds(p).length === 0)).toBe(true);
    } else {
      expect(r.picks.every((p) => kinds(p).join() === "spicier")).toBe(true);
    }
    expect(r.picks.flatMap((p) => p.swaps ?? []).every((c) => c.label.length > 0)).toBe(true);
  });

  it("[safety] never offers a chip whose only alternative breaks a rule or has unknown composition for it", async () => {
    const plain = mains("D", 6, { flavour: flavour({ chili_heat: 0.5, bitter: 0 }) });
    const breaks = dish("HOTPORK", { flavour: flavour({ chili_heat: 0.9, bitter: 0 }), dietary: { pork_free: "not_compatible" } });
    const unknown = dish("HOTQ", { flavour: flavour({ chili_heat: 0.95, bitter: 0 }), dietary: { pork_free: "unknown" } });
    const { deps } = fakeDeps([...plain, breaks, unknown], { rules: makeRules(["pork_free"]) });
    const r = await buildTodayPicks(USER, request(), deps);
    expect(r.picks).toHaveLength(6);
    for (const p of r.picks) expect((p.swaps ?? []).map((c) => c.kind)).not.toContain("spicier");
  });
});

describe("buildTodayPicks: template reason facts on each card (issue #83, AC-02-18)", () => {
  it("sends words for the template at once, with no taste numbers", async () => {
    const crisp = flavour({ fracturability: 0.9 }, 0.3);
    const { deps } = fakeDeps(mains("D", 20, { flavour: crisp }));
    const r = await buildTodayPicks(USER, request(), deps);
    expect(r.picks).toHaveLength(6);
    for (const p of r.picks) {
      expect(p.reasonFacts).toEqual({ texture: "crisp", ingredient: "rice", flavor: null, stillLearning: true });
    }
  });
});

describe("dishView origin (option B)", () => {
  it("is null while the catalog has no origin, and passes a labelled origin through", () => {
    expect(dishView(makeDish()).origin).toBeNull();
    const origin = { kind: "modern" as const, inspiredBy: ["JP"], story: "New.", blurb: null };
    expect(dishView(makeDish({ origin })).origin).toEqual(origin);
  });
});

describe("dishView eat_format (#285, AC-02-38, AC-11-42)", () => {
  it("passes the catalog eat_format (from the taste fields) to the card, for its dish-form icon", () => {
    expect(dishView(withTaste(makeDish(), { eatFormat: "skewer_handheld" })).eatFormat).toBe("skewer_handheld");
  });

  it("is null, not undefined or a guess, for a dish without the taste fields", () => {
    expect(dishView(makeDish()).eatFormat).toBeNull();
  });
});

describe("buildTodayPicks: every batch can be replayed from its log (issue 215, AC-11-23)", () => {
  const SNAPSHOT_ID = "22222222-2222-4222-8222-222222222222";
  const homeCtx = { homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }], profileSnapshotId: SNAPSHOT_ID };
  const catalog = () => [...mains("D", 40), dish("HOME-1", { countryCode: "JP", region: "East Asia" })];
  const shownProps = (rows: readonly AppEventRow[]) => rows.find((e) => e.event_name === "picks_shown")!.props;

  it("logs the seed, the taste snapshot id and, per slot, its kind (home / top) and rank in picks_shown", async () => {
    const { deps, events } = fakeDeps(catalog(), { context: homeCtx });
    const r = await buildTodayPicks(USER, request(), deps);
    const props = shownProps(events.rows);
    expect(props.seed).toBe(7);
    expect(props.snapshot_id).toBe(SNAPSHOT_ID);
    expect(events.rows.find((e) => e.event_name === "picks_shown")!.engine_version).toBe("test-v1");
    const slots = props.slots as { slot: number; segment: string; dish_id: string; slot_kind: string; rank: number }[];
    expect(slots.map((s) => s.slot)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(slots.map((s) => s.rank)).toEqual([1, 2, 3, 1, 2, 3]);
    expect(slots.map((s) => s.dish_id)).toEqual(pickIds(r));
    expect(slots.filter((s) => s.slot_kind === "home")).toEqual([
      expect.objectContaining({ slot: r.home.slot, dish_id: "HOME-1/ref" }),
    ]);
    expect(slots.filter((s) => s.slot_kind === "top")).toHaveLength(5);
  });

  it("logs a null snapshot id and no home slot when the user has neither", async () => {
    const { deps, events } = fakeDeps(mains("D", 20));
    await buildTodayPicks(USER, request(), deps);
    const props = shownProps(events.rows);
    expect(props.snapshot_id).toBeNull();
    expect((props.slots as { slot_kind: string }[]).every((s) => s.slot_kind === "top")).toBe(true);
  });

  it("builds the same batch for the same input and seed, and a different one for another seed", async () => {
    const run = async (seed: number) => {
      const { deps } = fakeDeps(catalog(), { context: homeCtx });
      return buildTodayPicks(USER, request(), { ...deps, seed: () => seed });
    };
    const [a, b, c] = [await run(12345), await run(12345), await run(54321)];
    expect(b.picks).toEqual(a.picks);
    expect(b.home).toEqual(a.home);
    expect(pickIds(c)).not.toEqual(pickIds(a));
  });

  // Issue #266: Today no longer runs rankToday; the ranker is pure (buildToday), so the same inputs plus the logged
  // seed rebuild the same six. The replay runs the service again with the logged seed on the same inputs.
  it("reproduces the logged six by re-running the build with the logged seed, also for the default random seed", async () => {
    for (let i = 0; i < 5; i++) {
      const dishes = catalog();
      const { deps, events } = fakeDeps(dishes, { context: homeCtx });
      const { seed: _fixed, ...randomSeedDeps } = deps;
      void _fixed;
      await buildTodayPicks(USER, request(), randomSeedDeps);
      const props = shownProps(events.rows);
      const seed = props.seed as number;
      expect(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff).toBe(true);
      const again = fakeDeps(dishes, { context: homeCtx });
      const replay = await buildTodayPicks(USER, request(), { ...again.deps, seed: () => seed });
      expect(pickIds(replay)).toEqual((props.slots as { dish_id: string }[]).map((s) => s.dish_id));
    }
  });
});
