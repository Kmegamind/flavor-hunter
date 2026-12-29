/**
 * Issue #327, AC-11-81 [safety] (07 AC-07-02, AC-07-03, AC-07-17, AC-07-23): a dish whose `gluten_free` status the
 * pipeline now sets to `not_compatible` because a required grammar item names wheat (AC-11-80) never reaches a
 * gluten-free user on any surface that shows dishes, and the number of dishes a user with only the gluten rule can
 * see is the same as when the dish was `unknown` (unknown was already hidden).
 *
 * The rows are what `public.dishes` + `dish_dietary` publish after the #327 build (the pipeline side is tested in
 * pipeline/tests/test_wheat_evidence.py). Everything runs the real code paths: the catalog snapshot
 * (buildCatalogSnapshot), the shared eligibility entry point (getEligibleDishes) on every surface in
 * ELIGIBILITY_SURFACES (Today, swaps, Swipe, "Eat this" on Want to eat, the Taste of home fallback, group, study),
 * the Swipe batch service (getSwipeState) and the Today service (buildTodayPicks), with the user's home in the wheat
 * dish's country so a Taste of home pick would reach for it. Only the stores are in-memory fakes.
 *
 * The eligibility code does not change in #327, so these tests pass before and after it: they guard that the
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

const USER = "22222222-2222-4222-8222-222222222222";
const GLUTEN_ONLY = makeRules(["gluten_free"]);
/** Fixture wheat dishes (synthetic ids): required wheat items, gluten_free as the #327 build publishes it. */
const WHEAT_IDS = new Set(["T-W01/ref", "T-W02/ref", "T-W03/ref"]);
const WHEAT_ITEMS = ["wheat noodles", "whole wheat bigoli", "green wheat freekeh"];

function row(i: number, overrides: Partial<DishRow> = {}, gluten = "compatible"): DishRow {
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
    dish_dietary: DIETARY_RULES.map((rule: DietaryRule) => ({ rule, status: rule === "gluten_free" ? gluten : "compatible" })),
    ...tasteColumns(i, (overrides.meal_role as string | undefined) ?? "main"),
    ...overrides,
  } as DishRow;
}

/** A wheat dish from Japan (the user's home), a main, every other rule compatible: only gluten can keep it out. */
function wheatRow(n: number, gluten: string): DishRow {
  const id = [...WHEAT_IDS][n];
  return row(
    40 + n,
    {
      dish_id: id,
      concept_id: id.split("/")[0],
      canonical_name: `Fixture wheat dish ${n + 1}`,
      country_code: "JP",
      region: "Japan",
      hidden_ingredient_risks: "Invented fixture note.",
      flavour_grammar: { base: [{ ingredient: "salt", prominence: 0.6, drives: ["umami"] }], body: [{ ingredient: WHEAT_ITEMS[n], prominence: 0.8, drives: ["umami"] }], accent: [] },
    },
    gluten,
  );
}

/** 13 gluten-free catalog dishes (10 mains, a full first Swipe stack) plus the wheat dishes. */
function rows(wheatGluten: string): DishRow[] {
  const roles = ["main", "main", "main", "main", "main", "main", "snack", "side", "dessert", "main", "main", "main", "main"];
  const catalog = roles.map((r, i) => row(i, { meal_role: r }));
  return [...catalog, ...[0, 1, 2].map((n) => wheatRow(n, wheatGluten))].sort((a, b) => (a.dish_id < b.dish_id ? -1 : 1));
}

function snapshotWith(wheatGluten: string): () => CatalogSnapshot {
  const snap = buildCatalogSnapshot(
    { engineConfig: { version: DEFAULT_ENGINE_CONFIG.version, config: DEFAULT_ENGINE_CONFIG }, dishes: rows(wheatGluten), regionPriors: [] },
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

function eligibilityDeps(snapshot: () => CatalogSnapshot, rules: UserRules = GLUTEN_ONLY): EligibilityDeps {
  return {
    sessionUserId: async () => USER,
    userRules: async () => rules,
    catalog: async () => snapshot(),
    events: memoryEvents(),
    warn: () => {},
  };
}

describe("[safety] a wheat dish made not_compatible by #327 is never eligible for a gluten-free user (AC-11-81, AC-07-17)", () => {
  it("the snapshot keeps the published not_compatible status (not vacuous)", () => {
    for (const id of WHEAT_IDS) expect(after().dishById.get(id)?.dietary.gluten_free).toBe("not_compatible");
  });

  it.each(ELIGIBILITY_SURFACES)("surface %s returns no wheat dish", async (surface) => {
    const result = await getEligibleDishes(USER, surface, eligibilityDeps(after));
    const ids = result.dishes.map((d) => d.dish.dishId);
    expect(ids.filter((id) => WHEAT_IDS.has(id))).toEqual([]);
    expect(ids.length).toBeGreaterThan(0);
  });

  it.each(ELIGIBILITY_SURFACES)("surface %s: a user with no rules does see the wheat dishes (the rule hides them)", async (surface) => {
    const result = await getEligibleDishes(USER, surface, eligibilityDeps(after, makeRules()));
    const ids = new Set(result.dishes.map((d) => d.dish.dishId));
    for (const id of WHEAT_IDS) expect(ids.has(id)).toBe(true);
  });

  it.each(ELIGIBILITY_SURFACES)("surface %s: the gluten-only user sees the same dishes as when the status was unknown", async (surface) => {
    const was = (await getEligibleDishes(USER, surface, eligibilityDeps(before))).dishes.map((d) => d.dish.dishId);
    const now = (await getEligibleDishes(USER, surface, eligibilityDeps(after))).dishes.map((d) => d.dish.dishId);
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
      open = { id: "00000000-0000-4000-8000-000000000327", dishIds: [...dishIds], startedAt: "2026-12-29T12:00:00.000Z", completedAt: null };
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

describe("[safety] Swipe: a gluten-free user never swipes a #327 wheat dish (AC-11-81, AC-03-01)", () => {
  it.each(["seed", "other-seed", "third-seed"])("batch from seed %s holds no wheat dish", async (seed) => {
    const store = batchStore();
    const deps: SwipeDeps = {
      eligibility: eligibilityDeps(after),
      catalog: async () => after(),
      store: () => store,
      profileStore: () => emptyProfileStore,
      newSeed: () => seed,
      warn: () => {},
    };
    const state = await getSwipeState(deps);
    expect(state.kind).toBe("batch");
    if (state.kind !== "batch") return;
    const ids = state.cards.map((c) => c.dishId);
    expect(ids.filter((id) => WHEAT_IDS.has(id))).toEqual([]);
    expect(store.created.flat().filter((id) => WHEAT_IDS.has(id))).toEqual([]);
    expect(ids.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Today (with Taste of home: the user's home is Japan, where every wheat dish comes from)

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

const homeInJapan: TodayUserContext = {
  homes: [{ countryCode: "JP", cuisineRegion: "East Asia" }],
  favourites: [],
  profile: null,
  history: { homes: [], eaten: [], loved: [], liked: [] },
  afterFirstBatch: false,
};

function todayDeps(seed: number): TodayPicksDeps {
  let clock = 0;
  return {
    eligibility: eligibilityDeps(after),
    sessions: memorySessions(),
    userContext: async () => homeInJapan,
    events: memoryEvents(),
    now: () => new Date("2026-12-29T18:00:00.000Z"),
    seed: () => seed,
    clock: () => (clock += 5),
    warn: () => {},
  };
}

describe("[safety] Today: a gluten-free user with a home in Japan never gets a #327 wheat dish (AC-11-81, AC-02-04)", () => {
  it.each([
    ["hungry", "cook", 7],
    ["hungry", "eat_out", 11],
    ["peckish", "cook", 13],
  ] as const)("hunger %s, mode %s, seed %i: no pick is a wheat dish", async (hunger, mode, seed) => {
    const result = await buildTodayPicks(USER, { hunger, mode, isRefresh: false, utcOffsetMinutes: 0 }, todayDeps(seed));
    const ids = result.picks.map((p) => p.dish.dishId);
    expect(ids.filter((id) => WHEAT_IDS.has(id))).toEqual([]);
    const body = JSON.stringify(result);
    for (const id of WHEAT_IDS) expect(body).not.toContain(id);
    expect(ids.length).toBeGreaterThan(0);
  });
});
