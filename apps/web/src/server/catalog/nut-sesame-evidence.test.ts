/**
 * Issue #394, AC-11-90, AC-11-91 [safety] (07 AC-07-02, AC-07-03, AC-07-17, AC-07-23): a dish whose `peanut_free`,
 * `tree_nut_free` or `sesame_free` status the pipeline now sets to `not_compatible` because a required grammar item
 * names peanut, a tree nut or sesame (peanut oil, satay sauce, chestnut, pesto, tahini, sesame oil) never reaches a
 * user with only that rule on any surface that shows dishes, and a dish that stays `unknown` because its item holds a
 * free-from phrase (`nut-free pesto`, `peanut-free satay sauce`, `sesame-free hummus`) never reaches that user either.
 * The number of dishes such a user can see is the same as when the evidence dishes were `unknown` (unknown was
 * already hidden), so no user sees a different set of dishes.
 *
 * The rows are what `public.dishes` + `dish_dietary` publish after the #394 build (the pipeline side is tested in
 * pipeline/tests/test_nut_sesame_evidence.py, with the same synthetic ids). Everything runs the real code paths: the
 * catalog snapshot (buildCatalogSnapshot), the shared eligibility entry point (getEligibleDishes) on every surface in
 * ELIGIBILITY_SURFACES, the Swipe batch service (getSwipeState) and the Today service (buildTodayPicks), with the
 * user's home in the fixture dishes' country so a Taste of home pick would reach for them. Only the stores are
 * in-memory fakes.
 *
 * The eligibility code does not change in #394, so these tests pass before and after it: they guard that the
 * stricter published status keeps the dish hidden everywhere.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type DietaryRule, type UserRules } from "../../engine/types";
import { ELIGIBILITY_SURFACES, getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import type { ProfileStore } from "../profile/profile-service";
import { getSwipeState, type StoredAction, type SwipeDeps, type SwipeStore } from "../swipe/swipe";
import { buildTodayPicks, type TodayPicksDeps, type TodayUserContext } from "../today/picks";
import type { NewTodaySession, TodaySession, TodaySessionStore } from "../today/sessions";
import { buildCatalogSnapshot, type CatalogSnapshot, type DishRow } from "./snapshot";
import { tasteColumns } from "../../../tests/taste/route-fixtures";

const USER = "33333333-3333-4333-8333-333333333394";
const RULES = ["peanut_free", "tree_nut_free", "sesame_free"] as const satisfies readonly DietaryRule[];
type NutRule = (typeof RULES)[number];

/** Per rule: the fixture dishes the #394 build makes not_compatible (evidence) and the one it keeps unknown because
 *  its item holds a free-from phrase (synthetic ids of pipeline/tests/test_nut_sesame_evidence.py). */
const FIXTURES: Record<NutRule, { evidence: [string, string][]; freeFrom: [string, string] }> = {
  peanut_free: { evidence: [["T-NS01/ref", "peanut oil"], ["T-NS06/ref", "satay sauce"]], freeFrom: ["T-NS61/ref", "peanut-free satay sauce"] },
  tree_nut_free: { evidence: [["T-NS17/ref", "chestnut"], ["T-NS16/ref", "pesto"]], freeFrom: ["T-NS70/ref", "nut-free pesto"] },
  sesame_free: { evidence: [["T-NS10/ref", "tahini"], ["T-NS08/ref", "sesame oil"]], freeFrom: ["T-NS76/ref", "sesame-free hummus"] },
};
const evidenceIds = (rule: NutRule) => new Set(FIXTURES[rule].evidence.map(([id]) => id));
/** Every dish a user with only `rule` must never see: the evidence dishes and the free-from (unknown) dish. */
const hiddenIds = (rule: NutRule) => new Set([...evidenceIds(rule), FIXTURES[rule].freeFrom[0]]);

function row(i: number, overrides: Partial<DishRow> = {}, statuses: Partial<Record<DietaryRule, string>> = {}): DishRow {
  return {
    dish_id: `CAT-${String(i).padStart(3, "0")}/ref`,
    concept_id: `CAT-${String(i).padStart(3, "0")}`,
    source: "catalog",
    batch: "b01",
    canonical_name: `Catalog dish ${i}`,
    variant_label: null,
    region: "Testregion",
    subregion: null,
    country_code: `X${String.fromCharCode(65 + i)}`,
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
    dish_dietary: DIETARY_RULES.map((rule: DietaryRule) => ({ rule, status: statuses[rule] ?? "compatible" })),
    ...tasteColumns(i, (overrides.meal_role as string | undefined) ?? "main"),
    ...overrides,
  } as DishRow;
}

/** A fixture dish from Thailand (the user's home), a main, every other rule compatible: only `rule` can keep it out. */
function fixtureRow(n: number, id: string, item: string, rule: NutRule, status: string): DishRow {
  return row(
    40 + n,
    {
      dish_id: id,
      concept_id: id.split("/")[0],
      canonical_name: `Fixture nut sesame dish ${n + 1}`,
      country_code: "TH",
      region: "Thailand",
      hidden_ingredient_risks: "Invented fixture note.",
      flavour_grammar: { base: [{ ingredient: "salt", prominence: 0.6, drives: ["umami"] }], body: [{ ingredient: item, prominence: 0.8, drives: ["umami"] }], accent: [] },
    },
    { [rule]: status },
  );
}

/** 13 catalog dishes compatible for every rule (10 mains, a full first Swipe stack) plus every rule's fixture dishes:
 *  the evidence dishes with `evidenceStatus`, the free-from dishes always unknown. */
function rows(evidenceStatus: string): DishRow[] {
  const roles = ["main", "main", "main", "main", "main", "main", "snack", "side", "dessert", "main", "main", "main", "main"];
  const catalog = roles.map((r, i) => row(i, { meal_role: r }));
  const fixtures: DishRow[] = [];
  let n = 0;
  for (const rule of RULES) {
    for (const [id, item] of FIXTURES[rule].evidence) fixtures.push(fixtureRow(n++, id, item, rule, evidenceStatus));
    const [id, item] = FIXTURES[rule].freeFrom;
    fixtures.push(fixtureRow(n++, id, item, rule, "unknown"));
  }
  return [...catalog, ...fixtures].sort((a, b) => (a.dish_id < b.dish_id ? -1 : 1));
}

function snapshotWith(evidenceStatus: string): () => CatalogSnapshot {
  const snap = buildCatalogSnapshot(
    { engineConfig: { version: DEFAULT_ENGINE_CONFIG.version, config: DEFAULT_ENGINE_CONFIG }, dishes: rows(evidenceStatus), regionPriors: [] },
    1,
  );
  return () => snap;
}

const after = snapshotWith("not_compatible");
const before = snapshotWith("unknown");

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const stored: AppEventRow[] = [];
  return {
    rows: stored,
    lastEvent: async () => null,
    async insert(r) {
      stored.push(r);
    },
  };
}

function eligibilityDeps(snapshot: () => CatalogSnapshot, rules: UserRules): EligibilityDeps {
  return {
    sessionUserId: async () => USER,
    userRules: async () => rules,
    catalog: async () => snapshot(),
    events: memoryEvents(),
    warn: () => {},
  };
}

describe.each(RULES)("[safety] %s: evidence dishes (#394) and free-from dishes are never eligible for a user with only that rule (AC-11-90, AC-11-91, AC-07-17)", (rule) => {
  const only = makeRules([rule]);

  it("the snapshot keeps the published statuses (not vacuous)", () => {
    for (const id of evidenceIds(rule)) expect(after().dishById.get(id)?.dietary[rule]).toBe("not_compatible");
    expect(after().dishById.get(FIXTURES[rule].freeFrom[0])?.dietary[rule]).toBe("unknown");
  });

  it.each(ELIGIBILITY_SURFACES)("surface %s returns no evidence or free-from dish", async (surface) => {
    const result = await getEligibleDishes(USER, surface, eligibilityDeps(after, only));
    const ids = result.dishes.map((d) => d.dish.dishId);
    const hidden = hiddenIds(rule);
    expect(ids.filter((id) => hidden.has(id))).toEqual([]);
    expect(ids.length).toBeGreaterThan(0);
  });

  it.each(ELIGIBILITY_SURFACES)("surface %s: a user with no rules does see them (the rule hides them)", async (surface) => {
    const result = await getEligibleDishes(USER, surface, eligibilityDeps(after, makeRules()));
    const ids = new Set(result.dishes.map((d) => d.dish.dishId));
    for (const id of hiddenIds(rule)) expect(ids.has(id)).toBe(true);
  });

  it.each(ELIGIBILITY_SURFACES)("surface %s: the user sees the same dishes as when the status was unknown", async (surface) => {
    const was = (await getEligibleDishes(USER, surface, eligibilityDeps(before, only))).dishes.map((d) => d.dish.dishId);
    const now = (await getEligibleDishes(USER, surface, eligibilityDeps(after, only))).dishes.map((d) => d.dish.dishId);
    expect(new Set(now)).toEqual(new Set(was));
    expect(now).toHaveLength(was.length);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Swipe

function batchStore(): SwipeStore & { created: string[][] } {
  const created: string[][] = [];
  let open: { id: string; dishIds: string[]; startedAt: string; completedAt: null } | null = null;
  const actions: StoredAction[] = [];
  return {
    created,
    openBatch: async () => open,
    history: async () => ({ batchCount: created.length, seenDishIds: created.flat(), curiousCount: 0 }),
    ledgerDishIds: async () => [],
    stampedDishIds: async () => [],
    async createBatch(dishIds) {
      if (open) return null;
      created.push([...dishIds]);
      open = { id: "00000000-0000-4000-8000-000000000394", dishIds: [...dishIds], startedAt: "2026-12-29T12:00:00.000Z", completedAt: null };
      return open;
    },
    liveActions: async () => actions,
    insertAction: async () => null,
    undoAction: async () => false,
    setBatchCards: async () => null,
    discardBatch: async () => {
      open = null;
    },
    apply: async () => null,
  };
}

const emptyProfileStore: ProfileStore = {
  loadUserData: async () => ({ homeRegions: [], favourites: [], customFlavours: new Map(), heat: null, signals: [] }),
  latestSnapshots: async () => [],
  saveSnapshot: async () => {
    throw new Error("not used when a batch starts");
  },
};

describe.each(RULES)("[safety] Swipe: a user with only %s never swipes a #394 evidence or free-from dish (AC-11-90, AC-03-01)", (rule) => {
  it.each(["seed", "other-seed", "third-seed"])("batch from seed %s holds none of them", async (seed) => {
    const store = batchStore();
    const deps: SwipeDeps = {
      eligibility: eligibilityDeps(after, makeRules([rule])),
      catalog: async () => after(),
      store: () => store,
      profileStore: () => emptyProfileStore,
      newSeed: () => seed,
      warn: () => {},
    };
    const state = await getSwipeState(deps);
    expect(state.kind).toBe("batch");
    if (state.kind !== "batch") return;
    const hidden = hiddenIds(rule);
    const ids = state.cards.map((c) => c.dishId);
    expect(ids.filter((id) => hidden.has(id))).toEqual([]);
    expect(store.created.flat().filter((id) => hidden.has(id))).toEqual([]);
    expect(ids.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Today (with Taste of home: the user's home is Thailand, where every fixture dish comes from)

function memorySessions(): TodaySessionStore {
  const stored: TodaySession[] = [];
  return {
    async latestSince(userId, since) {
      const mine = stored.filter((r) => r.userId === userId && r.createdAt >= since.toISOString());
      return mine.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null;
    },
    async insert(userId, s: NewTodaySession) {
      const r: TodaySession = { ...s, id: `session-${stored.length + 1}`, userId, createdAt: s.createdAt };
      stored.push(r);
      return r;
    },
  };
}

const homeInThailand: TodayUserContext = {
  homes: [{ countryCode: "TH", cuisineRegion: "Southeast Asia" }],
  favourites: [],
  profile: null,
  history: { homes: [], eaten: [], loved: [], liked: [] },
  afterFirstBatch: false,
};

function todayDeps(rule: NutRule, seed: number): TodayPicksDeps {
  let clock = 0;
  return {
    eligibility: eligibilityDeps(after, makeRules([rule])),
    sessions: memorySessions(),
    userContext: async () => homeInThailand,
    events: memoryEvents(),
    now: () => new Date("2026-12-29T18:00:00.000Z"),
    seed: () => seed,
    clock: () => (clock += 5),
    warn: () => {},
  };
}

describe.each(RULES)("[safety] Today: a user with only %s and a home in Thailand never gets a #394 evidence or free-from dish (AC-11-90, AC-02-04)", (rule) => {
  it.each([
    ["hungry", "cook", 7],
    ["hungry", "eat_out", 11],
    ["peckish", "cook", 13],
  ] as const)("hunger %s, mode %s, seed %i: no pick is one of them", async (hunger, mode, seed) => {
    const result = await buildTodayPicks(USER, { hunger, mode, isRefresh: false, utcOffsetMinutes: 0 }, todayDeps(rule, seed));
    const ids = result.picks.map((p) => p.dish.dishId);
    const hidden = hiddenIds(rule);
    expect(ids.filter((id) => hidden.has(id))).toEqual([]);
    const body = JSON.stringify(result);
    for (const id of hidden) expect(body).not.toContain(id);
    expect(ids.length).toBeGreaterThan(0);
  });
});
