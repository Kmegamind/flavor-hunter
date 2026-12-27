import "server-only";

import type { EligibilityNote } from "../../engine/eligibility/eligibility";
import type { ProfileSnapshot } from "../../engine/profile/types";
import {
  HUNGER_LEVELS,
  type HomeStatus,
  type Hunger,
  type Segment,
  type TodayHome,
  type TodayPick,
  type TodayResult,
} from "../../engine/today/rank-today";
import { buildToday, familyLookup, swapScores, type TodaySlotPick, type TodaySlots } from "../../engine/today/slots";
import { reasonFacts, type ReasonFacts } from "../../engine/templates/why-this";
import { swapChips } from "../../engine/today/swaps";
import { contextTag, type ContextTag, type TasteHistory } from "../../engine/today/tags";
import type { DietaryRule, Dish, DishOrigin, MealRole } from "../../engine/types";
import { versionLine, type DishVersionLine } from "../../features/dish-card/version";
import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "../eligibility/service";
import { logEvent, type EventStore } from "../events/log-event";
import type { SwapChipView } from "../swaps/swaps";
import { EMPTY_TASTE_ROWS, engineCatalog, liveVersionChoices, tasteEvents, type TasteRows } from "../taste/taste-input";
import { TODAY_MODES, toStoredTag, type StoredPick, type TodayMode, type TodaySessionStore } from "./sessions";
import { logTodayEmpty, logTodayError, TODAY_ERROR_PICKS_UNAVAILABLE } from "./states";

/**
 * Today picks on the server (issue #63, docs/features/02-today.md AC-02-03, AC-02-04).
 *
 *   POST /api/today/picks  `{ hunger, mode, isRefresh?, utcOffsetMinutes? }`
 *
 * Builds the six picks with the taste model's `buildToday` (src/engine/today/slots.ts, issue 266) on the profile
 * replayed from the user's rows, where a pick must be a dish `getEligibleDishes(userId, "today")` hands out (the one
 * eligibility verdict), excludes the dishes of the last refresh of the same local day (repeated only when fewer than
 * 6 picks remain), stores the session in `today_sessions` through ./sessions.ts, and logs `picks_shown`.
 *
 * Batch log (issue 215, AC-11-23): `picks_shown` also carries the seed handed to buildToday, the id of the taste
 * profile snapshot that ranked the batch and, per slot, its kind (`home` for the guaranteed Taste of home slot, `top`
 * for a slot filled by score) and rank within its segment; the engine config version is the event's
 * `engine_version`. buildToday is pure, so the user's rows, the catalog and the seed reproduce the batch. This lives in `app_events`
 * because `today_sessions` rows are deleted on Start over, while events are kept.
 *
 * The 2 s budget (AC-02-03): the build is one pass over in-memory data, so it answers well inside the budget; the
 * client shows placeholders at once and keeps them for slots the answer leaves empty. `partial` is true when fewer
 * than 3 + 3 picks could be built. The stores are passed in, so this is tested without a database (picks.test.ts).
 */

export const TODAY_PICKS_BUDGET_MS = 2000;
/** Bounds of real UTC offsets, in minutes east of UTC (UTC-12:00 to UTC+14:00). */
const MAX_OFFSET_MIN = 14 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Six picks on Today (AC-02-04, AC-12-16). */
const TODAY_PICKS = 6;
/** At most 3 Cook at home picks (AC-02-04, AC-12-17). */
const COOK_MAX = 3;

export interface TodayPicksRequest {
  readonly hunger: Hunger;
  /** The Cook at home / Eat out segment selected on screen (stored as today_sessions.mode). */
  readonly mode: TodayMode;
  /** False for "Show my picks", true for "Refresh picks". */
  readonly isRefresh: boolean;
  /** The device's offset from UTC in minutes east (`-new Date().getTimezoneOffset()`); decides the local day. */
  readonly utcOffsetMinutes: number;
}

/** What the picks need from the user besides rules: read by ./supabase-deps.ts. */
export interface TodayUserContext {
  readonly homes: readonly TodayHome[];
  /** Catalog dish ids of the onboarding favourites. */
  readonly favourites: readonly string[];
  /**
   * The newest stored (old-model) taste profile, or null. Read by neither the ranking (issue 266) nor the swaps, which
   * rank on the taste model (issue 286); left for a later clean-up.
   */
  readonly profile: ProfileSnapshot | null;
  /** The `taste_profile_snapshots` row `profile` came from (logged with the batch, issue 215); null or absent when none. */
  readonly profileSnapshotId?: string | null;
  /** For the context tags; undone signals and meals left out. */
  readonly history: TasteHistory;
  /** Whether the user has applied at least one Swipe batch (picks_shown `after_first_batch`). */
  readonly afterFirstBatch: boolean;
}

export interface TodayPicksDeps {
  readonly eligibility: EligibilityDeps;
  readonly sessions: TodaySessionStore;
  userContext(userId: string): Promise<TodayUserContext>;
  readonly events: EventStore;
  now?: () => Date;
  /** Seed for buildToday's last tie-break (a uint32, logged in picks_shown); random by default. */
  seed?: () => number;
  /** Milliseconds, for latency; performance.now by default. */
  clock?: () => number;
  warn?: (message: string) => void;
  /**
   * The user's rows the taste model replays (src/server/taste/taste-input.ts). The app always passes it; without it
   * the user reads as having no rows.
   */
  tasteRows?: (userId: string) => Promise<TasteRows>;
}

/** What a card needs to start with. Taste numbers stay on the server (PRD rule 3). */
export interface TodayDishView {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly countryCode: string | null;
  readonly region: string;
  readonly mealRole: MealRole;
  readonly makeTimeMin: number | null;
  readonly homeMakeDifficulty: 0 | 1 | 2 | 3 | null;
  readonly eatOutUs: 1 | 2 | 3 | 4 | 5 | null;
  /** Catalog free text for the card's "Check with the cook" notes (AC-07-15); null when none are recorded. */
  readonly hiddenIngredientRisks: string | null;
  /**
   * Origin labels (owner decision 2026-12-20, option B), place codes still unnamed; null until the catalog has them.
   * Optional so views built elsewhere keep working; dishView always sets it.
   */
  readonly origin?: DishOrigin | null;
  /**
   * The catalog `eat_format` (AC-11-42, from the taste fields) for the tile's dish-form icon (AC-02-38, DESIGN 4.6);
   * null for a dish without the taste fields. Optional so views built elsewhere keep working; dishView always sets it.
   */
  readonly eatFormat?: string | null;
  /**
   * The catalog `region_tile_hue` (AC-11-41): the tile's hue, shared by every dish of the cuisine region; null when
   * the dish has none (the card then hashes the place). Optional so views built elsewhere keep working.
   */
  readonly regionTileHue?: number | null;
  /**
   * The version line (AC-02-14): the version's label and note, only when the concept has more than one shown version;
   * null otherwise. Optional so views built elsewhere keep working; dishView always sets it.
   */
  readonly version?: DishVersionLine | null;
}

export interface TodayPickView {
  readonly slot: number;
  readonly segment: Segment;
  readonly tag: ContextTag | null;
  readonly isHomePick: boolean;
  /**
   * The user's dietary rules the dish was checked against (`EligibleDishes.rules.dietary`), for the card's diet tags
   * (AC-07-14). With `notes` and `dish.hiddenIngredientRisks` this is everything `dietSlots()` needs.
   */
  readonly dietaryRules: readonly DietaryRule[];
  /** The dish's notes from `eligible()`, e.g. "Ask for it without the pork." (AC-07-04). */
  readonly notes: readonly EligibilityNote[];
  readonly dish: TodayDishView;
  /**
   * The card's swap chips (issue #84, AC-02-20): kinds only; the dish behind a chip is chosen on the server when it
   * is tapped (POST /api/swaps). Absent on cards built elsewhere (a Not for me replacement, a swapped-in dish).
   */
  readonly swaps?: readonly SwapChipView[];
  /**
   * Words for the card's template reason (issue #83, AC-02-18), shown at once; no taste numbers. Absent on cards
   * built elsewhere: the card then takes the template from POST /api/reasons.
   */
  readonly reasonFacts?: ReasonFacts;
}

export interface TodayPicksResult {
  readonly sessionId: string;
  readonly hunger: Hunger;
  readonly mode: TodayMode;
  readonly isRefresh: boolean;
  /** In slot order: 1-3 Cook at home, 4-6 Eat out. Fewer than six when fewer dishes fit. */
  readonly picks: readonly TodayPickView[];
  readonly home: { readonly status: HomeStatus; readonly note: string | null; readonly slot: number | null };
  readonly complete: boolean;
  /** True when some slots have no pick; the client keeps their placeholders. */
  readonly partial: boolean;
  /** Nothing fits the user's rules: the "Nothing fits all your rules right now" state (AC-02-30). */
  readonly empty: boolean;
  readonly engineVersion: string;
  readonly latencyMs: number;
}

/** The start of the local day containing `now`, as an instant, for a device `utcOffsetMinutes` east of UTC. */
export function localDayStart(now: Date, utcOffsetMinutes: number): Date {
  const shift = utcOffsetMinutes * 60_000;
  return new Date(Math.floor((now.getTime() + shift) / DAY_MS) * DAY_MS - shift);
}

const HUNGERS: ReadonlySet<string> = new Set(HUNGER_LEVELS);
const MODES: ReadonlySet<string> = new Set(TODAY_MODES);

/** The request body, or null when it is not one. */
export function parseTodayPicksRequest(body: unknown): TodayPicksRequest | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { hunger, mode, isRefresh = false, utcOffsetMinutes = 0 } = body as Record<string, unknown>;
  if (typeof hunger !== "string" || !HUNGERS.has(hunger)) return null;
  if (typeof mode !== "string" || !MODES.has(mode)) return null;
  if (typeof isRefresh !== "boolean") return null;
  if (typeof utcOffsetMinutes !== "number" || !Number.isInteger(utcOffsetMinutes)) return null;
  if (Math.abs(utcOffsetMinutes) > MAX_OFFSET_MIN) return null;
  return { hunger: hunger as Hunger, mode: mode as TodayMode, isRefresh, utcOffsetMinutes };
}

/** A catalog dish as a card starts with it (also used by the card menu's Not for me replacement, issue #71). */
export function dishView(d: Dish): TodayDishView {
  return {
    dishId: d.dishId,
    name: d.canonicalName,
    variantLabel: d.variantLabel,
    countryCode: d.countryCode,
    region: d.region,
    mealRole: d.mealRole,
    makeTimeMin: d.makeTimeMin,
    homeMakeDifficulty: d.homeMakeDifficulty,
    eatOutUs: d.eatOutUs,
    hiddenIngredientRisks: d.hiddenIngredientRisks,
    origin: d.origin ?? null,
    eatFormat: d.taste?.eatFormat ?? null,
    regionTileHue: d.regionTileHue ?? null,
    version: versionLine(d),
  };
}

function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/** Roles Peckish takes and roles never on Today (AC-02-05, as in buildToday); Hungry and Starving take `meal_eligible` dishes. */
const PECKISH_ROLES: ReadonlySet<MealRole> = new Set<MealRole>(["main", "snack", "small plate"]);
const NEVER_ROLES: ReadonlySet<MealRole> = new Set<MealRole>(["side", "dessert", "seasonal"]);

interface RankRequest {
  readonly userId: string;
  readonly hunger: Hunger;
  readonly seed: number;
  readonly now: Date;
  /** Dish ids shown in the last refresh of the same local day (AC-02-04). */
  readonly previousPicks: readonly string[];
}

/**
 * AC-02-04 on a same-day refresh: the board built without the last refresh's dishes (`fresh`), topped up from the
 * board built with them (`all`) only where fresh dishes cannot fill a place. Every fresh dish stays; repeats keep
 * their segment and fill each segment up to its size on the full board first. When the fresh board loses the
 * guaranteed Taste of home pick (PRD rule 6), the full board's home pick comes back first and, if the board is then
 * over six, the last fresh pick of that segment makes room for it. Concepts never repeat; families stay distinct
 * where the dishes allow it (AC-12-23).
 */
function withRepeats(fresh: TodaySlots, all: TodaySlots, rows: ReadonlyMap<string, { concept_id: string; family: string }>): TodaySlots {
  const freshSize = fresh.cook.length + fresh.eat.length;
  const lostHome = all.home.status === "guaranteed" && fresh.home.status !== "guaranteed";
  if (freshSize >= TODAY_PICKS && !lostHome) return fresh;

  const board: Record<TodaySlotPick["segment"], TodaySlotPick[]> = { cook: [...fresh.cook], eat: [...fresh.eat] };
  const allPicks = [...all.cook, ...all.eat];
  const homePick = lostHome ? allPicks.find((p) => p.is_home_pick) : undefined;
  if (homePick) {
    if (board.cook.length + board.eat.length >= TODAY_PICKS) {
      const seg = board[homePick.segment].length > 0 ? homePick.segment : homePick.segment === "cook" ? "eat" : "cook";
      board[seg].pop();
    }
    board[homePick.segment].unshift(homePick);
    // Never more than COOK_MAX Cook at home picks: the last one moves to Eat out, which has no time limit.
    if (board.cook.length > COOK_MAX) board.eat.unshift({ ...board.cook.pop()!, segment: "eat" });
  }
  const chosen = () => [...board.cook, ...board.eat];
  const total = () => board.cook.length + board.eat.length;
  const fits = (p: TodaySlotPick, distinctFamily: boolean): boolean => {
    const row = rows.get(p.version_id);
    return chosen().every((c) => {
      if (c.version_id === p.version_id) return false;
      const other = rows.get(c.version_id);
      if (!row || !other) return true;
      return other.concept_id !== row.concept_id && (!distinctFamily || other.family !== row.family);
    });
  };
  const target = { cook: Math.min(all.cook.length, COOK_MAX), eat: all.eat.length };
  for (const distinctFamily of [true, false]) {
    // First up to each segment's size on the full board, then anywhere. Cook at home never holds more than COOK_MAX
    // in any pass (AC-02-04, AC-12-17): a cookable repeat past it goes to Eat out, which needs no time limit.
    for (const capped of [true, false]) {
      for (const p of allPicks) {
        if (total() >= TODAY_PICKS) break;
        if (capped && board[p.segment].length >= target[p.segment]) continue;
        if (!fits(p, distinctFamily)) continue;
        if (p.segment === "cook" && board.cook.length >= COOK_MAX) board.eat.push({ ...p, segment: "eat" });
        else board[p.segment].push(p);
      }
    }
  }
  return { cook: board.cook, eat: board.eat, home: homePick ? all.home : fresh.home };
}

/**
 * Today's six picks on the taste model (issue 266; 12 AC-12-12 to AC-12-18, AC-12-27): buildToday on the profile
 * replayed from the user's rows (AC-12-08), over the whole catalog (twins of excluded dishes, AC-12-05), with the
 * shared eligibility verdict (07) as the only dietary floor: a pick must be a dish getEligibleDishes handed out.
 *
 * AC-02-04: dishes shown in the last refresh of the same day are left out, unless that leaves fewer than six picks or
 * loses the Taste of home pick (PRD rule 6); then the fresh dishes stay and repeats fill the rest (`withRepeats`).
 */
async function rankWithTasteModel(
  req: RankRequest,
  eligible: EligibleDishes,
  context: TodayUserContext,
  deps: TodayPicksDeps,
): Promise<{
  ranked: TodayResult;
  scores: ReadonlyMap<string, number>;
  familyOf: (dishId: string) => string | undefined;
}> {
  const [catalog, rows] = await Promise.all([
    deps.eligibility.catalog(),
    (deps.tasteRows ?? (async () => EMPTY_TASTE_ROWS))(req.userId),
  ]);
  const engine = engineCatalog(catalog);
  const events = tasteEvents(rows, catalog);
  // A stored version choice decides the version shown, only while it passes the rules (AC-12-24, AC-11-54).
  const versionChoices = liveVersionChoices(rows, (v) => eligible.dishById.has(v));
  const build = (skip: ReadonlySet<string>): TodaySlots =>
    buildToday({
      hunger: req.hunger,
      seed: String(req.seed),
      now: req.now.toISOString(),
      homes: context.homes.map((h) => ({ country: h.countryCode, cuisine_region: h.cuisineRegion })),
      events,
      catalog: engine.rows,
      isEligible: (row) => eligible.dishById.has(row.version_id) && !skip.has(row.version_id),
      versionChoices,
    });
  const all = build(new Set());
  const fresh = req.previousPicks.length > 0 ? build(new Set(req.previousPicks)) : all;
  const slots = fresh === all ? all : withRepeats(fresh, all, engine.rows);
  const size = (s: TodaySlots) => s.cook.length + s.eat.length;

  const pick = (p: TodaySlotPick): TodayPick => {
    const entry = eligible.dishById.get(p.version_id);
    if (!entry) throw new Error("buildToday returned a dish that is not eligible");
    return { dish: entry.dish, segment: p.segment, isHomePick: p.is_home_pick, notes: entry.notes };
  };
  const at = (segment: Segment) => (segment === "cook" ? slots.cook : slots.eat).findIndex((p) => p.slot_kind === "home");
  const homeSegment: Segment | null = at("cook") >= 0 ? "cook" : at("eat") >= 0 ? "eat" : null;
  const nEligible = eligible.dishes.filter(({ dish }) => {
    const row = engine.rows.get(dish.dishId);
    if (!row) return false;
    if (NEVER_ROLES.has(row.meal_role)) return false;
    return req.hunger === "peckish" ? PECKISH_ROLES.has(row.meal_role) : row.meal_eligible;
  }).length;
  // Swap chips (issue 286): the same profile, filters and score as the picks; previous picks may be swapped in.
  const scores = swapScores({
    hunger: req.hunger,
    homes: context.homes.map((h) => ({ country: h.countryCode, cuisine_region: h.cuisineRegion })),
    events,
    catalog: engine.rows,
    isEligible: (row) => eligible.dishById.has(row.version_id),
  });
  const ranked: TodayResult = {
    cook: slots.cook.map(pick),
    eat: slots.eat.map(pick),
    homeSlot: homeSegment === null ? null : { segment: homeSegment, index: at(homeSegment) },
    home: slots.home,
    complete: size(slots) >= TODAY_PICKS,
    nEligible,
    engineVersion: eligible.engineVersion,
  };
  return { ranked, scores, familyOf: familyLookup(engine.rows) };
}

/** Build, store and log the user's Today picks. Throws when the picks cannot be built or stored. */
export async function buildTodayPicks(
  userId: string,
  request: TodayPicksRequest,
  deps: TodayPicksDeps,
): Promise<TodayPicksResult> {
  const clock = deps.clock ?? (() => performance.now());
  const started = clock();
  const now = (deps.now ?? (() => new Date()))();

  // Eligibility first: it also checks that the signed-in user is `userId` before anything of theirs is read.
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  const [context, previous] = await Promise.all([
    deps.userContext(userId),
    // Re-checked against the eligible dishes just read (issue #75), so the rules are not read twice.
    deps.sessions.latestSince(userId, localDayStart(now, request.utcOffsetMinutes), eligible),
  ]);

  const seed = (deps.seed ?? randomSeed)();
  const { ranked, scores, familyOf } = await rankWithTasteModel(
    { userId, hunger: request.hunger, seed, now, previousPicks: previous ? previous.picks.map((p) => p.dishId) : [] },
    eligible,
    context,
    deps,
  );

  // Swap chips (issue #84): on the same eligible dishes and the board as shown, ranked on the taste model (issue 286).
  const chipContext = {
    catalog: eligible.dishes.map((d) => d.dish),
    rules: eligible.rules,
    profile: context.profile,
    hunger: request.hunger,
    config: eligible.engineConfig,
    today: ranked,
    history: context.history,
    scores,
    familyOf,
  };
  const chips = (segment: Segment, index: number): SwapChipView[] =>
    swapChips({ segment, index }, chipContext).map((o) => ({ kind: o.kind, label: o.label }));
  const slotted = (picks: readonly TodayPick[], first: number) =>
    picks.map((pick, i): TodayPickView => {
      // Defence in depth: only a dish the entry point handed out may leave the server.
      if (!eligible.dishById.has(pick.dish.dishId)) throw new Error("buildToday returned a dish that is not eligible");
      return {
        slot: first + i,
        segment: pick.segment,
        tag: contextTag(pick, context.history),
        isHomePick: pick.isHomePick,
        dietaryRules: eligible.rules.dietary,
        notes: pick.notes,
        dish: dishView(pick.dish),
        swaps: chips(pick.segment, i),
        reasonFacts: reasonFacts(pick.dish, context),
      };
    });
  // Cook at home is slots 1..n and Eat out n+1..6 (owner answer 6, 2026-12-25: fewer than 3 cookable dishes).
  const firstEat = ranked.cook.length + 1;
  const picks = [...slotted(ranked.cook, 1), ...slotted(ranked.eat, firstEat)];
  const homeSlot = ranked.homeSlot ? (ranked.homeSlot.segment === "cook" ? 1 : firstEat) + ranked.homeSlot.index : null;

  const stored: StoredPick[] = picks.map((p) => ({
    slot: p.slot,
    segment: p.segment,
    dishId: p.dish.dishId,
    tag: toStoredTag(p.tag),
  }));
  const session = await deps.sessions.insert(userId, {
    hunger: request.hunger,
    mode: request.mode,
    isRefresh: request.isRefresh,
    picks: stored,
    createdAt: now.toISOString(),
  });
  const latencyMs = Math.round(clock() - started);
  const partial = !ranked.complete;

  try {
    await logEvent(deps.events, {
      userId,
      eventName: "picks_shown",
      props: {
        hunger: request.hunger,
        is_refresh: request.isRefresh,
        latency_ms: latencyMs,
        partial,
        home_segment: ranked.homeSlot?.segment ?? null,
        dish_ids: picks.map((p) => p.dish.dishId),
        tags: picks.map((p) => p.tag),
        after_first_batch: context.afterFirstBatch,
        // Issue 215: enough to replay the batch later.
        seed,
        snapshot_id: context.profileSnapshotId ?? null,
        slots: picks.map((p) => ({
          slot: p.slot,
          segment: p.segment,
          dish_id: p.dish.dishId,
          slot_kind: p.slot === homeSlot ? "home" : "top",
          rank: p.segment === "cook" ? p.slot : p.slot - firstEat + 1,
        })),
      },
      engineVersion: eligible.engineVersion,
    });
  } catch (error) {
    // A lost event never keeps the user from their picks.
    const warn = deps.warn ?? ((m: string) => console.warn(m));
    warn(`picks_shown not logged: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Issue #67: nothing fits the rules (AC-02-30, AC-07-16).
  if (ranked.nEligible === 0) {
    await logTodayEmpty(deps.events, userId, eligible.rules, eligible.engineVersion, deps.warn ?? ((m) => console.warn(m)));
  }

  return {
    sessionId: session.id,
    hunger: request.hunger,
    mode: request.mode,
    isRefresh: request.isRefresh,
    picks,
    home: { status: ranked.home.status, note: ranked.home.note, slot: homeSlot },
    complete: ranked.complete,
    partial,
    empty: ranked.nEligible === 0,
    engineVersion: eligible.engineVersion,
    latencyMs,
  };
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** POST /api/today/picks. 401 signed out, 400 bad body, 503 when the picks cannot be built (no internals). */
export async function todayPicksResponse(request: Request, deps: TodayPicksDeps): Promise<Response> {
  const userId = await deps.eligibility.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const parsed = parseTodayPicksRequest(body);
  if (!parsed) return json({ error: "bad_request" }, 400);
  try {
    return json(await buildTodayPicks(userId, parsed, deps));
  } catch (err) {
    // Server log only; the client never sees internals.
    console.error("today picks failed", err instanceof Error ? err.message : err);
    await logTodayError(deps.events, userId, TODAY_ERROR_PICKS_UNAVAILABLE, deps.warn ?? ((m) => console.warn(m))); // #67
    return json({ error: "picks_unavailable" }, 503);
  }
}
