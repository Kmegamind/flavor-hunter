/**
 * Issue #258, AC-11-49 [safety]: a dish that is new after the relabel load has `source = relabel_pending` in
 * `public.dishes` until its composition is reviewed. Such a dish never reaches anyone, even a user with NO dietary
 * rules, on any surface that shows dishes (CLAUDE.md hard rule: dietary safety is tested on every surface).
 *
 * Everything here runs the real code paths, not stubs: rows go through the real catalog snapshot
 * (buildCatalogSnapshot / dishFromRow), then the real shared eligibility entry point (getEligibleDishes, which calls
 * `eligible()` and `checkLimits()`), the real Swipe batch service (getSwipeState) and the real Today service
 * (buildTodayPicks). Only the stores (sessions, swipe batches, events, the user's rules) are in-memory fakes.
 *
 * Search skips eligibility on purpose (AC-01-16, src/server/search/dishes.ts), so its test checks that the search
 * index, read through the real getDishIndex, holds only `source = catalog` dishes and that no result is a pending dish.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

// A pass-through spy on the personal-limit check, to prove a pending dish's flavour_grammar is never seen by it.
vi.mock("../../engine/eligibility/limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../engine/eligibility/limits")>();
  return { ...actual, checkLimits: vi.fn(actual.checkLimits) };
});

import { checkLimits } from "../../engine/eligibility/limits";
import { makeRules } from "../../engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type Dish, type UserRules } from "../../engine/types";
import { ELIGIBILITY_SURFACES, getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import type { ProfileStore } from "../profile/profile-service";
import type { CatalogReader } from "../search/catalog";
import { getSwipeState, type StoredAction, type SwipeDeps, type SwipeStore } from "../swipe/swipe";
import { buildTodayPicks, type TodayPicksDeps, type TodayUserContext } from "../today/picks";
import type { NewTodaySession, TodaySession, TodaySessionStore } from "../today/sessions";
import { buildCatalogSnapshot, type CatalogRows, type CatalogSnapshot, type DishRow } from "./snapshot";
import { tasteColumns } from "../../../tests/taste/route-fixtures";

const USER = "11111111-1111-4111-8111-111111111111";
const PENDING = "relabel_pending";
/** The fixed note on a new dish (AC-11-49). */
const PENDING_NOTE = "Composition not reviewed yet: ask about every allergen.";
/** An ingredient only pending dishes have, so a skip term on it would show checkLimits reading their grammar. */
const PENDING_ONLY_INGREDIENT = "pendingroot";

/** A `public.dishes` row as the Data API returns it, with its 13 `dish_dietary` rows. */
function row(i: number, overrides: Partial<DishRow> = {}): DishRow {
  return {
    dish_id: `CAT-${String(i).padStart(3, "0")}/ref`,
    concept_id: `CAT-${String(i).padStart(3, "0")}`,
    source: "catalog",
    batch: "b01",
    canonical_name: `Catalog dish ${i}`,
    variant_label: null,
    region: "Testregion",
    subregion: null,
    country_code: "NL",
    meal_role: "main",
    is_gated: false,
    is_eligible_after_consensus: true,
    rating_source: "llm_draft",
    label_version: "v2.4",
    ...(Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.5])) as Record<string, number>),
    // Issue #266: below BITTER_LED_MIN, so no dish is held back by the bitter gate (AC-12-15, AC-03-03).
    bitter: 0,
    hidden_ingredient_risks: null,
    flavour_grammar: { base: [{ ingredient: "rice", prominence: 0.8, drives: [] }], body: [], accent: [] },
    numbing_level: 0,
    make_time_min: 30,
    home_make_difficulty: 1,
    eat_out_us: 3,
    dish_dietary: DIETARY_RULES.map((rule) => ({ rule, status: "compatible" })),
    // Issue #266: the taste-model columns (layer 3, popularity, is_common_version, meal_eligible), so Swipe and Today
    // can show the dish at all (owner answer 3). A pending row gets them too: the worst case, only `source` keeps it out.
    ...tasteColumns(i + (overrides.source === PENDING ? 100 : 0), (overrides.meal_role as string | undefined) ?? "main"),
    ...overrides,
  } as DishRow;
}

/**
 * A dish new after the relabel load. Worst case on purpose: every dietary status reads `compatible` and the dish is
 * a main from the user's home country, so only its `source` can keep it out.
 */
function pendingRow(i: number, mealRole = "main"): DishRow {
  return row(i, {
    dish_id: `NEW-${String(i).padStart(3, "0")}/ref`,
    concept_id: `NEW-${String(i).padStart(3, "0")}`,
    source: PENDING,
    canonical_name: `Pending stew ${i}`,
    country_code: "JP",
    region: "Japan",
    meal_role: mealRole,
    hidden_ingredient_risks: PENDING_NOTE,
    flavour_grammar: { base: [{ ingredient: PENDING_ONLY_INGREDIENT, prominence: 0.9, drives: ["umami"] }], body: [], accent: [] },
  });
}

/**
 * 10 mains (a full first Swipe stack: 10 meal-eligible cards, AC-03-30, AC-12-11; issue #266), a snack, a side and
 * a dessert, from catalog dishes only.
 */
function catalogRows(): DishRow[] {
  const roles = ["main", "main", "main", "main", "main", "main", "snack", "side", "dessert", "main", "main", "main", "main"];
  return roles.map((r, i) => row(i, { meal_role: r, country_code: `X${String.fromCharCode(65 + i)}` }));
}

/** Many pending dishes of every role, more than the catalog ones, so a leak would almost surely show. */
function pendingRows(): DishRow[] {
  const roles = ["main", "main", "main", "main", "main", "main", "main", "main", "snack", "side", "dessert", "dessert"];
  return [...roles, ...roles].map((r, i) => pendingRow(i, r));
}

const PENDING_IDS = new Set(pendingRows().map((r) => r.dish_id));
const CATALOG_IDS = new Set(catalogRows().map((r) => r.dish_id));

function catalogRowsWithPending(): CatalogRows {
  return {
    engineConfig: { version: DEFAULT_ENGINE_CONFIG.version, config: DEFAULT_ENGINE_CONFIG },
    dishes: [...catalogRows(), ...pendingRows()].sort((a, b) => (a.dish_id < b.dish_id ? -1 : 1)),
    regionPriors: [],
  };
}

/** The real snapshot, built from rows that include pending dishes. */
function realSnapshot(): CatalogSnapshot {
  return buildCatalogSnapshot(catalogRowsWithPending(), 1);
}

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return {
    rows,
    lastEvent: async () => null,
    async insert(r) {
      rows.push(r);
    },
  };
}

function eligibilityDeps(snapshot: () => CatalogSnapshot, rules: UserRules = makeRules()): EligibilityDeps {
  return {
    sessionUserId: async () => USER,
    userRules: async () => rules,
    catalog: async () => snapshot(),
    events: memoryEvents(),
    warn: () => {},
  };
}

beforeEach(() => {
  vi.mocked(checkLimits).mockClear();
});

describe("catalog snapshot with relabel_pending rows (AC-11-49)", () => {
  it("builds from a catalog that holds relabel_pending rows, without failing the whole catalog", () => {
    expect(() => realSnapshot()).not.toThrow();
  });

  it("never turns a relabel_pending row into a catalog dish", () => {
    const snap = realSnapshot();
    const leaked = snap.dishes.filter((d) => PENDING_IDS.has(d.dishId) && d.source === "catalog");
    expect(leaked.map((d) => d.dishId)).toEqual([]);
    for (const id of PENDING_IDS) {
      const d = snap.dishById.get(id);
      if (d !== undefined) expect(d.source).not.toBe("catalog");
    }
  });

  it("keeps every catalog dish", () => {
    const ids = realSnapshot().dishes.map((d) => d.dishId);
    for (const id of CATALOG_IDS) expect(ids).toContain(id);
  });
});

describe("shared eligibility: a user with NO dietary rules never gets a relabel_pending dish (AC-11-49)", () => {
  it.each(ELIGIBILITY_SURFACES)("surface %s returns no pending dish and every catalog dish", async (surface) => {
    const result = await getEligibleDishes(USER, surface, eligibilityDeps(realSnapshot));
    const ids = result.dishes.map((d) => d.dish.dishId);
    expect(ids.filter((id) => PENDING_IDS.has(id))).toEqual([]);
    expect(new Set(ids)).toEqual(CATALOG_IDS);
    expect(result.rules.dietary).toEqual([]);
  });

  it("never lets a limit check see a pending dish's flavour_grammar (no rules)", async () => {
    await getEligibleDishes(USER, "today", eligibilityDeps(realSnapshot));
    const seen = vi.mocked(checkLimits).mock.calls.map(([dish]) => (dish as Dish).dishId);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((id) => PENDING_IDS.has(id))).toEqual([]);
    const grammars = vi.mocked(checkLimits).mock.calls.map(([dish]) => JSON.stringify((dish as Dish).flavourGrammar));
    expect(grammars.filter((g) => g.includes(PENDING_ONLY_INGREDIENT))).toEqual([]);
  });

  it("never lets a limit check see a pending dish's flavour_grammar (skip term on its ingredient)", async () => {
    const rules = { ...makeRules(), skipTerms: [PENDING_ONLY_INGREDIENT] };
    const result = await getEligibleDishes(USER, "swipe", eligibilityDeps(realSnapshot, rules));
    const seen = vi.mocked(checkLimits).mock.calls.map(([dish]) => (dish as Dish).dishId);
    expect(seen.filter((id) => PENDING_IDS.has(id))).toEqual([]);
    // A pending dish is excluded for its source, never as a skip-term match the user could see as "their" rule.
    expect(result.summary.excludedBy.skip ?? 0).toBe(0);
  });
});

describe("flavour_grammar_relabel is display only (AC-11-43, #258 round 4)", () => {
  const RELABEL_ONLY = "relabelonlyroot";
  const relabelled = () =>
    row(0, {
      flavour_grammar_relabel: { base: [], body: [{ ingredient: RELABEL_ONLY, prominence: 0.9, drives: ["umami"] }], accent: [] },
    } as Partial<DishRow>);

  it("the snapshot's grammar (what the limits read) is the catalog flavour_grammar, never the relabel grammar", () => {
    const snap = buildCatalogSnapshot({ ...catalogRowsWithPending(), dishes: [relabelled()] }, 1);
    expect(JSON.stringify(snap.dishes[0].flavourGrammar)).not.toContain(RELABEL_ONLY);
    expect(snap.dishes[0].flavourGrammar.base.map((i) => i.ingredient)).toEqual(["rice"]);
  });

  it("a skip term on a relabel-only ingredient does not exclude a catalog dish", async () => {
    const snap = buildCatalogSnapshot({ ...catalogRowsWithPending(), dishes: [relabelled()] }, 1);
    const rules = { ...makeRules(), skipTerms: [RELABEL_ONLY] };
    const result = await getEligibleDishes(USER, "today", eligibilityDeps(() => snap, rules));
    expect(result.dishes.map((d) => d.dish.dishId)).toEqual([relabelled().dish_id]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Swipe

/** The smallest SwipeStore that starts a batch: no open batch, no history. */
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
      open = { id: "00000000-0000-4000-8000-000000000001", dishIds: [...dishIds], startedAt: "2026-12-24T12:00:00.000Z", completedAt: null };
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

describe("Swipe: a user with NO dietary rules never swipes a relabel_pending dish (AC-11-49, AC-03-01)", () => {
  it.each(["seed", "other-seed", "third-seed"])("batch from seed %s holds only catalog dishes", async (seed) => {
    const store = batchStore();
    const deps: SwipeDeps = {
      eligibility: eligibilityDeps(realSnapshot),
      catalog: async () => realSnapshot(),
      store: () => store,
      profileStore: () => emptyProfileStore,
      newSeed: () => seed,
      warn: () => {},
    };
    const state = await getSwipeState(deps);
    expect(state.kind).toBe("batch");
    if (state.kind !== "batch") return;
    const ids = state.cards.map((c) => c.dishId);
    expect(ids.filter((id) => PENDING_IDS.has(id))).toEqual([]);
    expect(store.created.flat().filter((id) => PENDING_IDS.has(id))).toEqual([]);
    // Not vacuous: a full batch of 10 is built from the catalog dishes.
    expect(ids).toHaveLength(10);
    for (const id of ids) expect(CATALOG_IDS.has(id)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Today

function memorySessions(): TodaySessionStore {
  const rows: TodaySession[] = [];
  return {
    async latestSince(userId, since) {
      const mine = rows.filter((r) => r.userId === userId && r.createdAt >= since.toISOString());
      return mine.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null;
    },
    async insert(userId, s: NewTodaySession) {
      const r: TodaySession = { ...s, id: `session-${rows.length + 1}`, userId, createdAt: s.createdAt };
      rows.push(r);
      return r;
    },
  };
}

/** The user's home is Japan, where every pending dish comes from: a Taste of home pick would reach for one. */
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
    eligibility: eligibilityDeps(realSnapshot),
    sessions: memorySessions(),
    userContext: async () => homeInJapan,
    events: memoryEvents(),
    now: () => new Date("2026-12-24T18:00:00.000Z"),
    seed: () => seed,
    clock: () => (clock += 5),
    warn: () => {},
  };
}

describe("Today: a user with NO dietary rules never gets a relabel_pending pick (AC-11-49, AC-02-04)", () => {
  it.each([
    ["hungry", "cook", 7],
    ["hungry", "eat_out", 11],
    ["peckish", "cook", 13],
  ] as const)("hunger %s, mode %s, seed %i: no pick is a pending dish", async (hunger, mode, seed) => {
    const result = await buildTodayPicks(USER, { hunger, mode, isRefresh: false, utcOffsetMinutes: 0 }, todayDeps(seed));
    const ids = result.picks.map((p) => p.dish.dishId);
    expect(ids.filter((id) => PENDING_IDS.has(id))).toEqual([]);
    // Nothing else in the response names a pending dish or carries its note.
    const body = JSON.stringify(result);
    for (const id of PENDING_IDS) expect(body).not.toContain(id);
    expect(body).not.toContain(PENDING_NOTE);
    // Not vacuous: catalog dishes fill the picks.
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(CATALOG_IDS.has(id)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Search

type Row = Record<string, unknown>;

/**
 * A fake Data API reader over in-memory tables. It returns whole rows (so a loader may filter on `source` itself)
 * and honours the PostgREST filters a loader may use instead (eq, neq, in, is, not, match, filter), in any order.
 */
function fakeReader(tables: Record<string, Row[]>): CatalogReader {
  const query = (table: string, rows: Row[] | null) => {
    let current = rows;
    const keep = (pred: (r: Row) => boolean) => {
      current = current?.filter(pred) ?? null;
      return q;
    };
    const op = (operator: string, col: string, value: unknown) => {
      switch (operator) {
        case "eq":
          return keep((r) => r[col] === value);
        case "neq":
          return keep((r) => r[col] !== value);
        case "is":
          return keep((r) => r[col] === value);
        case "in": {
          const list = Array.isArray(value) ? value : String(value).replace(/^\(|\)$/g, "").split(",");
          return keep((r) => list.includes(r[col]));
        }
        default:
          throw new Error(`fake reader: filter ${operator} not supported`);
      }
    };
    const result = () =>
      current === null
        ? { data: null, error: { message: `relation ${table} does not exist`, code: "42P01" } }
        : { data: current, error: null };
    const q: Record<string, unknown> = {
      select: () => q,
      order: () => q,
      eq: (col: string, v: unknown) => op("eq", col, v),
      neq: (col: string, v: unknown) => op("neq", col, v),
      is: (col: string, v: unknown) => op("is", col, v),
      in: (col: string, v: unknown) => op("in", col, v),
      filter: (col: string, operator: string, v: unknown) => op(operator, col, v),
      match: (obj: Row) => keep((r) => Object.entries(obj).every(([k, v]) => r[k] === v)),
      not: (col: string, operator: string, v: unknown) => {
        const before = current;
        op(operator, col, v);
        const removed = new Set(current);
        current = before?.filter((r) => !removed.has(r)) ?? null;
        return q;
      },
      range: (from: number, to: number) => {
        const r = result();
        return Promise.resolve(r.data === null ? r : { data: r.data.slice(from, to + 1), error: null });
      },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(result()).then(resolve, reject),
    };
    return q;
  };
  return { from: (table: string) => query(table, tables[table] ?? null) } as unknown as CatalogReader;
}

function searchTables(): Record<string, Row[]> {
  const dishes = [...catalogRows(), ...pendingRows()].map((r) => ({ ...r, canonical_name: r.source === PENDING ? `Pending curry ${r.dish_id}` : `Catalog curry ${r.dish_id}` }));
  return {
    dishes,
    dish_aliases: [
      { dish_id: "CAT-000/ref", alias: "golden bowl", alias_norm: "golden bowl" },
      { dish_id: "NEW-000/ref", alias: "relabel bowl", alias_norm: "relabel bowl" },
    ],
    dish_search_names: [
      { dish_id: "NEW-001/ref", name: "kurepending", lang: "ja-Latn", kind: "native", name_norm: "kurepending" },
    ],
  };
}

describe("Search: the index and the results hold only source = catalog dishes (AC-11-49, AC-01-16)", () => {
  beforeEach(() => {
    // getDishIndex keeps a module-level copy for 10 minutes; each test reads through a fresh module.
    vi.resetModules();
  });

  it("the search index holds no relabel_pending dish and every catalog dish", async () => {
    const { getDishIndex } = await import("../search/catalog");
    const index = await getDishIndex(fakeReader(searchTables()));
    const ids = [...index.byId.keys()];
    expect(ids.filter((id) => PENDING_IDS.has(id))).toEqual([]);
    expect(new Set(ids)).toEqual(CATALOG_IDS);
  });

  it.each(["curry", "pending curry", "relabel bowl", "kurepending", "NEW-000"])(
    "searching %s returns no relabel_pending dish",
    async (text) => {
      const { getDishIndex } = await import("../search/catalog");
      const { searchDishes } = await import("../search/dishes");
      const index = await getDishIndex(fakeReader(searchTables()));
      const { results } = searchDishes(index, text, { homes: ["JP"] });
      expect(results.map((r) => r.dishId).filter((id) => PENDING_IDS.has(id))).toEqual([]);
    },
  );

  it("still finds catalog dishes (not vacuous)", async () => {
    const { getDishIndex } = await import("../search/catalog");
    const { searchDishes } = await import("../search/dishes");
    const index = await getDishIndex(fakeReader(searchTables()));
    expect(searchDishes(index, "golden bowl", { homes: [] }).results.map((r) => r.dishId)).toContain("CAT-000/ref");
    expect(searchDishes(index, "curry", { homes: [] }).results.length).toBeGreaterThan(0);
  });
});
