/**
 * Issue #286: Today swaps rank with the taste model (docs/features/12-taste-model.md AC-12-12, AC-12-13, AC-12-15,
 * AC-12-24), the same scoring, filters and shared eligibility as buildToday (src/engine/today/slots.ts, wired in
 * #266), instead of the old taste fit (src/engine/profile/fit.ts).
 *
 * Specs: docs/features/02-today.md AC-02-05, AC-02-07, AC-02-20, AC-02-21; docs/features/12-taste-model.md AC-12-05,
 * AC-12-12, AC-12-13, AC-12-15, AC-12-24; docs/features/07-dietary-safety.md AC-07-17; docs/features/11-data-model.md
 * AC-11-42, AC-11-49; CLAUDE.md hard rule "Dietary safety is tested on every surface".
 *
 * Real code paths: dish rows go through the real catalog snapshot and the real shared eligibility entry point
 * (getEligibleDishes); only the stores are in-memory. The user's rows reach the swap service through `tasteRows`
 * (the same dependency #266 gave the Today and Swipe services; see tests/taste/route-fixtures.ts). The board is a
 * stored Today session; the swap is asked for slot 1 (Cook at home), kind Spicier. Synthetic data only.
 *
 * Interface assumed (a test change request may rename it): SwapDeps.tasteRows?(userId) -> Promise<TasteRows>, as on
 * TodayPicksDeps and SwipeDeps.
 *
 * Hand arithmetic (also in .agent-handoff/286/tests.md). LOVED is the only favourite: one Crave anchor (W_CRAVE 1.0)
 * and answers[LOVED] = V_CRAVE 1.0, so C[s, v] = 1.0 / (1 + SHRINK_K 2) = 1/3 on each of LOVED's slot values (per
 * source on aroma). Every candidate has chili_heat 0.5 (LOVED 0.2, the other 16 dims equal), so closeness =
 * 1 - (0.3 / 14) / DIST_SCALE 0.3 = 0.928571. SLOT_WEIGHTS sum to 5.0. Every route-fixture row has crisp_element
 * `none` and main_seasoned `carried`, so texture always matches.
 *   NEAR (dumpling_bun, beef, spicy_savoury, broth, roasted_smoky + spicy_warm): all slots but format match:
 *     overlap 4.7 / 5 = 0.94; sim = 0.5 x 0.928571 + 0.5 x 0.94 = 0.934286; combination = (4.7 / 3) / 5 = 0.313333;
 *     score = 0.8 x 0.934286 + 0.2 x 0.313333 = 0.810095.
 *   MID (wrap_bread, pork, spicy_savoury, broth, citrusy + herbal): pattern x carrier, pattern, carrier, texture:
 *     overlap 2.5 / 5 = 0.5; sim = 0.464286 + 0.25 = 0.714286; combination = (2.5 / 3) / 5 = 0.166667;
 *     score = 0.571429 + 0.033333 = 0.604762.
 *   FAR (salad, fish, sour_savoury, cold_dressed, citrusy + herbal): texture only: overlap 0.3 / 5 = 0.06;
 *     sim = 0.464286 + 0.03 = 0.494286; combination = (0.3 / 3) / 5 = 0.02; score = 0.395429 + 0.004 = 0.399429.
 *   No downranked dish: penalty 0. Order: NEAR > MID > FAR.
 * The old ranking gives every candidate the same neutral fit (no stored old profile) and breaks the tie by the
 * smaller dish id, so each test names the dish the 12 model must pick with an id that sorts after the others.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  NO_ROWS,
  dishRow,
  mains,
  snapshotFromRows,
  swipeRow,
  type RowArgs,
  type TasteRows,
} from "../../../tests/taste/route-fixtures";
import { TASTE_CONSTANTS as K } from "../../engine/config/taste-constants";
import { makeRules } from "../../engine/eligibility/test-fixtures";
import type { SwapKind } from "../../engine/today/swaps";
import type { UserRules } from "../../engine/types";
import type { DishRow } from "../catalog/snapshot";
import type { EligibilityDeps } from "../eligibility/service";
import type { AppEventRow, EventStore } from "../events/log-event";
import type { TodayUserContext } from "../today/picks";
import type { StoredPick, TodaySession, TodaySessionStore } from "../today/sessions";
import { applySwap, recheckSwaps, SwapUnavailableError, type SwapDeps, type SwapRow, type SwapStore } from "./swaps";

const USER = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const LONG_AGO = "2026-09-01T12:00:00.000Z";

// ---- Fixture rows ----

/** The loved dish (favourite = Crave anchor, AC-12-04). chili_heat 0.2 (base), so it is not a Spicier candidate. */
const LOVED = dishRow({
  id: "loved/common",
  country: "IT",
  format: "noodle_soup",
  main: "beef",
  pattern: "spicy_savoury",
  carrier: "broth",
  sources: { roasted_smoky: 0.9, spicy_warm: 0.7 },
});
const lovedFavourite: Partial<TasteRows> = { favourites: [{ dish_id: LOVED.dish_id, created_at: LONG_AGO }] };

/** The six picks on the board: chili_heat 0.2 (base), so none is a Spicier alternative to another. */
// Families (AC-12-23): rice_plate·pork, rice_cooked_in·lamb_goat, noodle_soup·fish, noodles_tossed·mixed_seafood,
// soup_stew_bowl·tofu_soy, wrap_bread·vegetable (slots 1 to 6).
const BOARD = mains("B", 6, 0);

const SPICY = { chili_heat: 0.5 } as const;
/** Shares every slot with LOVED but format (score 0.810095). */
const near = (id: string, country: string, extra: Partial<RowArgs> = {}) =>
  dishRow({
    id,
    country,
    format: "dumpling_bun",
    main: "beef",
    pattern: "spicy_savoury",
    carrier: "broth",
    sources: { roasted_smoky: 0.9, spicy_warm: 0.7 },
    dims: SPICY,
    ...extra,
  });
/** Shares pattern x carrier, pattern, carrier and texture with LOVED (score 0.604762). */
const mid = (id: string, country: string, extra: Partial<RowArgs> = {}) =>
  dishRow({ id, country, format: "wrap_bread", main: "pork", pattern: "spicy_savoury", carrier: "broth", dims: SPICY, ...extra });
/** Shares only texture with LOVED (score 0.399429). */
const far = (id: string, country: string, extra: Partial<RowArgs> = {}) =>
  dishRow({ id, country, format: "salad", main: "fish", pattern: "sour_savoury", carrier: "cold_dressed", dims: SPICY, ...extra });

// ---- In-memory stores ----

function memoryEvents(): EventStore & { rows: AppEventRow[] } {
  const rows: AppEventRow[] = [];
  return { rows, lastEvent: async () => null, insert: async (r) => void rows.push(r) };
}

function memorySwaps(): SwapStore {
  const rows: (SwapRow & { revertedAt: string | null })[] = [];
  let n = 0;
  return {
    async active(_userId, sessionId, eligible) {
      return recheckSwaps(
        rows.filter((r) => r.sessionId === sessionId && r.revertedAt === null),
        eligible,
      );
    },
    async insert(_userId, swap) {
      n += 1;
      const row = { ...swap, id: `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`, revertedAt: null };
      rows.push(row);
      return row;
    },
    async revertSlot(_userId, sessionId, slot) {
      for (const r of rows) if (r.sessionId === sessionId && r.slot === slot && !r.revertedAt) r.revertedAt = "now";
    },
    async revert(_userId, swapId) {
      const row = rows.find((r) => r.id === swapId && r.revertedAt === null);
      if (!row) return null;
      row.revertedAt = "now";
      return row;
    },
  };
}

interface Setup {
  /** Catalog rows besides LOVED and the board. */
  readonly extra: readonly DishRow[];
  readonly rules?: UserRules;
  readonly taste?: Partial<TasteRows>;
  /** The six picks on the board, slot 1 first (default BOARD). */
  readonly board?: readonly DishRow[];
}

/** One user's Today board with its stores; `swap` taps a chip, swaps persist between taps (same session, same day). */
function swapWorld(s: Setup): { swap(slot: number, kind: SwapKind): Promise<string | null> } {
  const board = s.board ?? BOARD;
  const catalog = snapshotFromRows([LOVED, ...board, ...s.extra]);
  const taste: TasteRows = { ...NO_ROWS, ...lovedFavourite, ...s.taste };
  const eligibility: EligibilityDeps = {
    sessionUserId: async () => USER,
    userRules: async () => s.rules ?? makeRules(),
    catalog: async () => catalog,
    events: memoryEvents(),
    warn: () => {},
  };
  const session: TodaySession = {
    id: SESSION,
    userId: USER,
    hunger: "hungry",
    mode: "cook",
    isRefresh: false,
    createdAt: new Date(Date.parse(LONG_AGO) + 86_400_000 * 100).toISOString(),
    picks: board.map((d, i): StoredPick => ({ slot: i + 1, segment: i < 3 ? "cook" : "eat", dishId: d.dish_id, tag: null })),
  };
  // Every board dish is eligible in every test, so the stored picks need no re-check here.
  const sessions: TodaySessionStore = {
    latestSince: async () => session,
    insert: async () => {
      throw new Error("not used");
    },
  };
  const context: TodayUserContext = {
    homes: [],
    favourites: taste.favourites.map((f) => f.dish_id),
    profile: null,
    history: { homes: [], eaten: [], loved: [], liked: [] },
    afterFirstBatch: false,
  };
  const base: SwapDeps = {
    eligibility,
    sessions,
    userContext: async () => context,
    events: memoryEvents(),
    swaps: memorySwaps(),
    warn: () => {},
  };
  // The #286 dependency: the user's rows, which the taste model replays (AC-12-08), as on Today and Swipe (#266).
  const deps: SwapDeps = Object.assign(base, {
    tasteRows: async (userId: string) => {
      if (userId !== USER) throw new Error("tasteRows read for another user");
      return taste;
    },
  });
  return {
    async swap(slot, kind) {
      const original = board[slot - 1]!;
      try {
        const r = await applySwap(USER, { sessionId: SESSION, slot, dishId: original.dish_id, kind }, deps);
        return r.pick.dish.dishId;
      } catch (err) {
        if (err instanceof SwapUnavailableError) return null;
        throw err;
      }
    },
  };
}

/** The dish behind the Spicier chip on slot 1, or null when no Spicier swap exists (the chip must not show). */
async function spicierFor(s: Setup): Promise<string | null> {
  return swapWorld(s).swap(1, "spicier");
}

describe("a swap ranks with the 12 score (AC-12-13, AC-02-20; issue #286)", () => {
  it("the Spicier swap is the highest-scoring dish: NEAR (0.810) over MID (0.605) over FAR (0.399)", async () => {
    // Ids sort FAR < MID < NEAR, so a tie broken by id (the old neutral fit) would pick FAR.
    const NEAR = near("zz-near/common", "GR");
    const MID = mid("mm-mid/common", "IN");
    const FAR = far("aa-far/common", "KE");
    expect(await spicierFor({ extra: [NEAR, MID, FAR], taste: lovedFavourite })).toBe(NEAR.dish_id);
    expect(await spicierFor({ extra: [MID, FAR], taste: lovedFavourite })).toBe(MID.dish_id);
    expect(await spicierFor({ extra: [FAR], taste: lovedFavourite })).toBe(FAR.dish_id);
  });
});

describe("[safety] a swap never offers a dish the filters drop (AC-02-07, AC-07-17, AC-12-12; CLAUDE.md hard rule)", () => {
  // In each test the dropped dishes are NEAR twins (the best score) with ids that sort first; the safe dish is FAR.
  const SAFE = far("zz-safe/common", "KE");

  it("pork_free: neither a dish that breaks the rule nor one with unknown pork_free composition", async () => {
    const breaks = near("aa-breaks/common", "GR", { dietary: { pork_free: "not_compatible" } });
    const unknown = near("ab-unknown/common", "IN", { dietary: { pork_free: "unknown" } });
    const got = await spicierFor({ extra: [breaks, unknown, SAFE], rules: makeRules(["pork_free"]) });
    expect(got).not.toBe(breaks.dish_id);
    expect(got).not.toBe(unknown.dish_id);
    expect(got).toBe(SAFE.dish_id);
  });

  it("no chip when every Spicier dish breaks a rule or is unknown for it (AC-02-20: the chip shows only if an eligible dish exists)", async () => {
    const breaks = near("aa-breaks/common", "GR", { dietary: { halal: "not_compatible" } });
    const unknown = near("ab-unknown/common", "IN", { dietary: { halal: "unknown" } });
    expect(await spicierFor({ extra: [breaks, unknown], rules: makeRules(["halal"]) })).toBeNull();
  });

  it("the user's own heat setting: with heat not_spicy no Spicier swap, even to the top-scoring dish (AC-07-17; coordinator default 2026-12-26)", async () => {
    // Every candidate has chili_heat 0.5, above the not_spicy limit (HEAT_LIMITS.not_spicy 0.15).
    const rules: UserRules = { ...makeRules(), heat: "not_spicy" };
    expect(await spicierFor({ extra: [near("aa-hot/common", "GR"), SAFE], rules })).toBeNull();
  });

  it("never a relabel_pending dish, even with no rules at all (AC-11-49)", async () => {
    const pending = near("aa-pending/common", "GR", { source: "relabel_pending" });
    expect(await spicierFor({ extra: [pending, SAFE] })).toBe(SAFE.dish_id);
  });

  it("never a dish with an avoided (skip-term) ingredient that is not optional (AC-12-12, AC-07-12)", async () => {
    // Route-fixture rows list their main as their one required ingredient: NEAR's is beef, SAFE's is fish.
    const avoided = near("aa-beef/common", "GR");
    const rules: UserRules = { ...makeRules(), skipTerms: ["beef"] };
    expect(await spicierFor({ extra: [avoided, SAFE], rules })).toBe(SAFE.dish_id);
  });

  it("never a dish above a learned ceiling: Too spicy on a 0.80 dish sets heat 0.75 (AC-12-05, AC-12-12)", async () => {
    // Too spicy on TOO_HOT (0.80): no anchor is that hot (LOVED 0.20), so ceiling = 0.80 - CEIL_MARGIN 0.05 = 0.75.
    // HOTTER (0.90) is a NEAR twin with the best score; TOO_HOT itself (0.80) is above the ceiling too. SAFE is 0.50.
    const TOO_HOT = far("ab-toohot/common", "IN", { dims: { chili_heat: 0.8 } });
    const HOTTER = near("aa-hotter/common", "GR", { dims: { chili_heat: 0.9 } });
    const taste: Partial<TasteRows> = {
      ...lovedFavourite,
      swipeActions: [swipeRow(TOO_HOT.dish_id, "wouldnt_order", LONG_AGO, { reasons: ["too_spicy"] })],
    };
    const got = await spicierFor({ extra: [TOO_HOT, HOTTER, SAFE], taste });
    expect(got).not.toBe(HOTTER.dish_id);
    expect(got).not.toBe(TOO_HOT.dish_id);
    expect(got).toBe(SAFE.dish_id);
  });

  it("never a Don't show again dish or its twin (sim >= TWIN_SIM) (AC-12-05, AC-12-12)", async () => {
    // EXCLUDED and TWIN share every slot but format and have the same dims: sim = 0.5 x 1 + 0.5 x 4.7 / 5 = 0.97.
    const EXCLUDED = near("ab-excluded/common", "IN", { format: "noodles_tossed" });
    const TWIN = near("aa-twin/common", "GR");
    const taste: Partial<TasteRows> = {
      ...lovedFavourite,
      swipeActions: [swipeRow(EXCLUDED.dish_id, "wouldnt_order", LONG_AGO, { reasons: ["dont_show"] })],
    };
    const got = await spicierFor({ extra: [EXCLUDED, TWIN, SAFE], taste });
    expect(got).not.toBe(TWIN.dish_id);
    expect(got).not.toBe(EXCLUDED.dish_id);
    expect(got).toBe(SAFE.dish_id);
  });

  it("never a bitter-led dish before the user has answered one (AC-12-15)", async () => {
    const bitter = near("aa-bitter/common", "GR", { dims: { ...SPICY, bitter: 0.9 } });
    expect(await spicierFor({ extra: [bitter, SAFE], taste: lovedFavourite })).toBe(SAFE.dish_id);
  });

  it("never a dish whose taste-model fields are incomplete (AC-11-42, owner answer 3)", async () => {
    const incomplete = { ...near("aa-incomplete/common", "GR"), pattern: null } as unknown as DishRow;
    expect(await spicierFor({ extra: [incomplete, SAFE], taste: lovedFavourite })).toBe(SAFE.dish_id);
  });
});

describe("a swap stays within what Today may show (AC-02-05, AC-12-24; issue #286)", () => {
  const SAFE = far("zz-safe/common", "KE");

  it("Hungry: a main that is not meal_eligible is never offered (AC-02-05)", async () => {
    const notMeal = near("aa-notmeal/common", "GR", { mealEligible: false });
    expect(await spicierFor({ extra: [notMeal, SAFE], taste: lovedFavourite })).toBe(SAFE.dish_id);
  });

  it("only the version Today shows: the common version, never another version of the concept (AC-12-24)", async () => {
    // Two versions of concept vv: `vv/alt` (not common) is a NEAR twin; `vv/main` (common) is a FAR dish.
    const ALT = near("vv/alt", "GR", { isCommonVersion: false });
    const MAIN = far("vv/main", "GR");
    const got = await spicierFor({ extra: [ALT, MAIN], taste: lovedFavourite });
    expect(got).not.toBe(ALT.dish_id);
    expect(got).toBe(MAIN.dish_id);
  });

  it("control: with no filter in the way the NEAR dish is the swap", async () => {
    const NEAR = near("zz-near/common", "GR");
    expect(await spicierFor({ extra: [NEAR, SAFE], taste: lovedFavourite })).toBe(NEAR.dish_id);
  });
});

// ---- Q4 (coordinator default 2026-12-26): which Today slot rules bind a swap ----
// A swap keeps families distinct from the other shown picks (AC-12-16, AC-12-23), applies P_FLOOR (AC-12-16),
// may offer a Liked dish (AC-12-12 answered clause is Swipe only; AC-12-16 familiar slot; 2026-12-24 spec-gap sweep
// Today row), and never re-offers the dish swapped out on the same day (AC-02-21: a swap replaces a pick).
// In each test the dish the rule drops scores above SAFE (FAR, 0.399429) and its id sorts first.
describe("Q4: a swap follows Today's slot rules (AC-12-16, AC-12-23, AC-02-20, AC-02-21; coordinator default 2026-12-26)", () => {
  const SAFE = far("zz-safe/common", "KE");
  /** NEAR's slot values but format and main: shares pattern x carrier, pattern, carrier, aroma and texture with LOVED. */
  const sameSlots = (id: string, format: RowArgs["format"], main: RowArgs["main"], extra: Partial<RowArgs> = {}) =>
    near(id, "GR", { format, main, ...extra });

  it("never a dish of a family already shown in another slot (wrap_bread·vegetable is slot 6)", async () => {
    // CLASH (wrap_bread, vegetable, spicy_savoury, broth, roasted_smoky + spicy_warm, heat 0.5): matching slots
    // pattern x carrier 1, pattern 0.6, carrier 0.6, aroma 0.6, texture 0.3 = 3.1; overlap 0.62;
    // sim = 0.464286 + 0.31 = 0.774286; combination = (3.1 / 3) / 5 = 0.206667; score = 0.619429 + 0.041333 = 0.660762.
    const CLASH = sameSlots("aa-clash/common", "wrap_bread", "vegetable");
    const got = await spicierFor({ extra: [CLASH, SAFE], taste: lovedFavourite });
    expect(got).not.toBe(CLASH.dish_id);
    expect(got).toBe(SAFE.dish_id);
  });

  it("control: the same slots in a family not on the board (pancake·vegetable) are the swap (score 0.660762 > 0.399429)", async () => {
    const FREE = sameSlots("aa-free/common", "pancake", "vegetable");
    expect(await spicierFor({ extra: [FREE, SAFE], taste: lovedFavourite })).toBe(FREE.dish_id);
  });

  it("never a dish with P(eaten) below P_FLOOR; one at or above it may be offered", async () => {
    // A non-home user, and no answered dish of GR or IN: P(eaten) = P_GLOBAL_WEIGHT x pop_global (AC-12-06, no
    // personal adjustment). LOW: 0.7 x 0.20 = 0.140 < P_FLOOR 0.15. ABOVE: 0.7 x 0.25 = 0.175 >= 0.15.
    // Both are NEAR dishes (score 0.810095); SAFE has pop 0.9 (P 0.63).
    expect(K.P_GLOBAL_WEIGHT * 0.2).toBeLessThan(K.P_FLOOR);
    expect(K.P_GLOBAL_WEIGHT * 0.25).toBeGreaterThanOrEqual(K.P_FLOOR);
    const LOW = near("aa-low/common", "GR", { popGlobal: 0.2 });
    const ABOVE = near("aa-above/common", "IN", { popGlobal: 0.25 });
    expect(await spicierFor({ extra: [LOW, SAFE], taste: lovedFavourite })).toBe(SAFE.dish_id);
    expect(await spicierFor({ extra: [ABOVE, SAFE], taste: lovedFavourite })).toBe(ABOVE.dish_id);
  });

  it("may offer a dish the user Liked (Would order): the answered filter is Swipe only (AC-12-12, gap-sweep item 7)", async () => {
    // LIKED is a NEAR dish answered Would order long ago; it is also an anchor, so its score is above NEAR's 0.810095.
    const LIKED = near("zz-liked/common", "GR");
    const taste: Partial<TasteRows> = {
      ...lovedFavourite,
      swipeActions: [swipeRow(LIKED.dish_id, "would_order", LONG_AGO)],
    };
    expect(await spicierFor({ extra: [LIKED, SAFE], taste })).toBe(LIKED.dish_id);
  });

  it("never re-offers, the same day, the dish the user swapped out of another slot", async () => {
    // OUT (a NEAR dish, heat 0.5, family dumpling_bun·beef) is the original pick of slot 2. The user swaps slot 2
    // for Milder (any dish of heat <= 0.35; LOVED is the only one off the board). Then Spicier on slot 1 (heat 0.2):
    // OUT is no longer shown and is the best-scoring Spicier dish (0.810095), but it was swapped out today.
    const OUT = near("aa-out/common", "GR");
    const board = [BOARD[0]!, OUT, ...BOARD.slice(2)];
    const world = swapWorld({ board, extra: [SAFE], taste: lovedFavourite });
    const milder = await world.swap(2, "milder");
    expect(milder).not.toBeNull();
    expect(milder).not.toBe(OUT.dish_id);
    expect(await world.swap(1, "spicier")).toBe(SAFE.dish_id);
  });

  it("control: without the swap on slot 2, OUT stays on the board and slot 1's Spicier swap is SAFE as well", async () => {
    const OUT = near("aa-out/common", "GR");
    const board = [BOARD[0]!, OUT, ...BOARD.slice(2)];
    expect(await swapWorld({ board, extra: [SAFE], taste: lovedFavourite }).swap(1, "spicier")).toBe(SAFE.dish_id);
  });
});
