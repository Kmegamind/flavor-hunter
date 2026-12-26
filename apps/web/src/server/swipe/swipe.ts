import "server-only";

import { applyBatch, type DimensionChange, type SwipeAction, type SwipeActionKind } from "../../engine/swipe/apply";
import { buildBatch, type CardStack } from "../../engine/swipe/card-stack";
import type { ProfileSnapshot } from "../../engine/profile/types";
import type { FlavourDimension, MealRole } from "../../engine/types";
import type { PicksRefreshedChoice, PicksRefreshedView } from "../../features/swipe/refreshed/model";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { recheckBatchCards } from "../eligibility/recheck";
import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "../eligibility/service";
import { logEvent } from "../events/log-event";
import { countRules } from "../events/rule-count";
import { profileInputFrom, type ProfileStore } from "../profile/profile-service";
import { tasteRefreshOf } from "./taste-refresh";
import type { SharedChip } from "../legacy/legacy-answers";
import type { SignalInput } from "../signals/signals";
import {
  EMPTY_TASTE_ROWS,
  engineCatalog,
  liveVersionChoices,
  isSharedAnswer,
  tasteEvents,
  type SharedAnswer,
  type TasteRows,
} from "../taste/taste-input";

/**
 * The Swipe batch service (issue #72; docs/features/03-swipe.md AC-03-05, -11, -13, -14, -17).
 *
 *   getSwipeState   the batch in progress (resume at the same card, AC-03-05), or a new one built by the taste-model
 *                   card stack (src/engine/swipe/card-stack.ts, AC-12-10, AC-12-11; issue 266) on the profile
 *                   replayed from the user's rows (AC-12-08), with getEligibleDishes(userId, "swipe") as the one
 *                   eligibility verdict (07)
 *   recordSwipe     stores one swipe as a pending action (AC-03-11); the last card applies the batch (AC-03-17)
 *   undoLastSwipe   undoes the last action of the batch in progress; an applied batch is out of reach (AC-03-13, -14)
 *   recordDetailOpened  logs `swipe_detail_opened` for a card of the batch in progress (AC-03-15, issue #81)
 *
 * Apply is one database transaction (`public.apply_swipe_batch`, supabase/migrations/20261219174000_swipe_apply.sql):
 * the swipe signals, the new profile snapshot and the batch's completed_at are written together or not at all. If it
 * fails, the batch stays open with every card swiped, and the next read applies it.
 *
 * Answers (issue 266, AC-03-31): every swipe is stored on the shared scale (Crave, Would order, Wouldn't order, No
 * impression), or as `want` / `eat`. The card UI sends the shared scale since issue 248; an old kind still posted (an
 * old open tab) follows the AC-11-48 table
 * (owner answer 4, 2026-12-25): Nope -> Wouldn't order + Don't show again (Not for me, AC-11-48), Curious -> No impression, Want to try -> `want` (a Want to eat
 * entry with no taste weight, AC-03-36), I'm eating this -> `eat` (Eat this, AC-03-16, AC-12-06). Every row written
 * now carries a `version_id`. The stored `swipe_actions` rows are the record the taste model replays; apply writes no
 * signal except a Nope's Don't show again (the `negative` swipe signal an old Nope wrote; see REASONS_OF_OLD). Old rows written before the shared scale (null `version_id`) are read through the legacy reader (AC-11-48).
 *
 * Every read of a batch goes through `readOpenBatch` below, which re-checks the remaining cards against the user's
 * current rules and removes any that now break one (AC-03-24, issue #75; src/server/eligibility/recheck.ts).
 */

export const SWIPE_INPUTS = ["gesture", "button", "keyboard", "sheet"] as const;
export type SwipeInput = (typeof SWIPE_INPUTS)[number];

/** One row of swipe_batches. */
export interface StoredBatch {
  readonly id: string;
  readonly dishIds: readonly string[];
  /** ISO 8601. */
  readonly startedAt: string;
  readonly completedAt: string | null;
}

/** One live (not undone) row of swipe_actions; `position` is 1-based, as in the table. */
export interface StoredAction {
  readonly id: string;
  readonly batchId: string;
  readonly position: number;
  readonly dishId: string;
  /** Shared scale; old kinds only on rows written before issue 266. */
  readonly action: SwipeAnswerKind;
  readonly input: SwipeInput;
  /** Reason chips on a Wouldn't order (empty or absent: none). */
  readonly reasons?: readonly string[];
  /** ISO 8601. */
  readonly createdAt: string;
}

/** What a swipe_actions row holds: the shared scale (AC-03-31), or an old kind on rows written before it. */
export type SwipeAnswerKind = SharedAnswer | SwipeActionKind;

/**
 * What a swipe is stored as from now on (issue 266, round 2): a shared-scale answer, `want` (a Want to eat entry with
 * no taste weight, AC-11-48, AC-03-36) or `eat` (Eat this from Swipe, AC-03-16, AC-12-06). A row written from now on
 * carries a `version_id`, which is how the taste model tells it from an old row (AC-11-48).
 */
export type StoredSwipeKind = SharedAnswer | "want" | "eat";

/** The old buttons before issue 248, by the AC-11-48 table (owner answer 4, 2026-12-25; see the module comment). */
const STORED_OF_OLD: Readonly<Record<SwipeActionKind, StoredSwipeKind>> = {
  nope: "wouldnt_order",
  curious: "no_impression",
  want: "want",
  eat: "eat",
};

/**
 * The old Nope button is Wouldn't order + Don't show again, the same meaning as an old stored `nope` (AC-11-48 as
 * rewritten 2026-12-25, AC-07-13): the dish goes on Not for me. Apply writes its Don't show again as the `negative`
 * swipe signal an old Nope wrote, so eligibility (getUserRules), the My Taste lists and their Undo read old and new
 * Nopes from the same rows; the taste model pairs the signal with the row (one answer, AC-11-48 rule b).
 */
const REASONS_OF_OLD: Partial<Record<SwipeActionKind, readonly SharedChip[]>> = { nope: ["dont_show"] };

/** True when a stored swipe carries Don't show again (Not for me). */
export const isDontShow = (a: Pick<StoredAction, "action" | "reasons">): boolean =>
  a.action === "wouldnt_order" && (a.reasons ?? []).includes("dont_show");

/** The kind a swipe is stored as. */
export function storedKindOf(action: SwipeAnswerKind): StoredSwipeKind {
  return isSharedAnswer(action) ? action : STORED_OF_OLD[action];
}

export interface SwipeHistory {
  /** Batches the user has had, open or applied. */
  readonly batchCount: number;
  /** Every dish shown in any batch. */
  readonly seenDishIds: readonly string[];
  /** Live Curious actions in applied batches (the openness signal, AC-03-03). */
  readonly curiousCount: number;
}

/** A finished batch's signal, with the id and time it is stored under (so the snapshot names the stored rows). */
export type ApplySignal = SignalInput & { readonly id: string; readonly createdAt: string };

/** One user's Swipe rows: Supabase in the app (./supabase-store.ts), memory in unit tests. */
export interface SwipeStore {
  openBatch(): Promise<StoredBatch | null>;
  history(): Promise<SwipeHistory>;
  /**
   * How many batches the user has stored (open or applied): a head-only count, without reading the rows. Optional for
   * in-memory stores, which fall back to `history().batchCount`.
   */
  batchCount?(): Promise<number>;
  /** Dishes in a ledger list: Loved, Want to try (standing positive signals) and Not for me (standing negative). */
  ledgerDishIds(): Promise<string[]>;
  /** Dishes with a Passport stamp. */
  stampedDishIds(): Promise<string[]>;
  /** Null when another batch is already open (a second tab started one first). */
  createBatch(dishIds: readonly string[]): Promise<StoredBatch | null>;
  /** Live actions of the batch, by position. */
  liveActions(batchId: string): Promise<StoredAction[]>;
  /** Null when the position already has a live action or the batch is applied. */
  insertAction(
    batchId: string,
    action: {
      position: number;
      dishId: string;
      versionId: string;
      action: StoredSwipeKind;
      input: SwipeInput;
      /** Reason chips on a Wouldn't order (AC-03-34); the old Nope button sends Don't show again. */
      reasons?: readonly SharedChip[];
    },
  ): Promise<StoredAction | null>;
  /** False when the action is already undone or its batch is applied. */
  undoAction(actionId: string): Promise<boolean>;
  /**
   * Replaces the cards of a batch in progress (a re-check removed cards, AC-03-24). Returns the updated batch, or
   * null when the batch is applied or gone.
   */
  setBatchCards(batchId: string, dishIds: readonly string[]): Promise<StoredBatch | null>;
  /** Deletes a batch in progress (every card left it before one was swiped); no-op once it is applied. */
  discardBatch(batchId: string): Promise<void>;
  /**
   * In one transaction: store the signals and the snapshot (trigger `swipe`) and mark the batch applied. Returns the
   * snapshot id, or null when the batch was already applied (a concurrent request won). Throws, writing nothing,
   * when a card is not swiped.
   */
  apply(batchId: string, signals: readonly ApplySignal[], snapshot: ProfileSnapshot): Promise<string | null>;
}

export interface SwipeDeps {
  /** Signed-in user, rules and events for getEligibleDishes. */
  readonly eligibility: EligibilityDeps;
  /** The server's catalog snapshot: meal roles for events and dish flavours for the profile replay. */
  catalog(): Promise<CatalogSnapshot>;
  store(userId: string): SwipeStore;
  profileStore(userId: string): ProfileStore;
  /** Seed for the card stack; random by default. */
  newSeed?: () => string;
  /**
   * The user's rows the taste model replays (src/server/taste/taste-input.ts). The app always passes it; without it
   * the user reads as having no rows.
   */
  tasteRows?: (userId: string) => Promise<TasteRows>;
  /** The clock for the No impression cooldown (AC-03-32); the system clock by default. */
  now?: () => Date;
  /** Where a failed event write is reported; defaults to console.warn. */
  warn?: (message: string) => void;
  /**
   * Turns the user's My Taste tab badge on (AC-03-19; src/server/badge/my-taste-badge.ts) once a batch is applied.
   * A failed write is reported through `warn` and never blocks Picks Refreshed.
   */
  setMyTasteBadge?: (userId: string) => Promise<void>;
}

export interface SwipeCard {
  /** 1-based. */
  readonly position: number;
  readonly dishId: string;
  /** Null when the dish has left the catalog since the batch was built. */
  readonly mealRole: MealRole | null;
  /** The live action on this card, or null when it is still to swipe. */
  readonly action: SwipeAnswerKind | null;
}

/**
 * The applied batch's Picks Refreshed data. `steady`, `lines` and `band` are what the sheet shows (issue #82,
 * ./picks-refresh.ts): steady when none of the six My Taste bands moved meaningfully (AC-03-18).
 */
export interface PicksRefresh extends PicksRefreshedView {
  readonly snapshotId: string;
  /** Every weighted dimension the engine moved, biggest change first (may include dimensions My Taste does not show). */
  readonly changedDims: readonly {
    readonly dimension: FlavourDimension;
    readonly direction: DimensionChange["direction"];
    readonly shift: number;
  }[];
}

export type SwipeState =
  | {
      readonly kind: "batch";
      readonly batchId: string;
      readonly cards: readonly SwipeCard[];
      readonly total: number;
      /** Cards with a live action; the next card is `swiped + 1`. */
      readonly swiped: number;
      readonly canUndo: boolean;
      /**
       * The user's first batch ever (their first stored batch), true on every read, answer and undo of that batch and
       * false from the second batch on: the faint edge labels show on its cards (AC-03-35, issue 248).
       */
      readonly firstBatch: boolean;
    }
  /** The batch was just applied: show Picks Refreshed. The next read starts a new batch. */
  | { readonly kind: "applied"; readonly batchId: string; readonly refresh: PicksRefresh }
  /** No eligible unseen dish is left (AC-03-20). */
  | { readonly kind: "out_of_cards" }
  /**
   * The user's rules leave no eligible dish at all (AC-07-16): the empty state "Nothing fits all your rules right now",
   * never a dish that breaks a rule to fill the space.
   */
  | { readonly kind: "rules_empty" };

export type SwipeErrorCode = "signed_out" | "stale" | "nothing_to_undo";

export class SwipeError extends Error {
  constructor(
    readonly code: SwipeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SwipeError";
  }
}

interface Context {
  readonly userId: string;
  readonly store: SwipeStore;
}

async function context(deps: SwipeDeps): Promise<Context> {
  const userId = await deps.eligibility.sessionUserId();
  if (userId === null) throw new SwipeError("signed_out", "Swipe needs a signed-in user");
  return { userId, store: deps.store(userId) };
}

/** Writes one event; a failed write is reported and never blocks a swipe. */
async function track(
  deps: SwipeDeps,
  userId: string,
  eventName: string,
  props: Record<string, unknown>,
  engineVersion?: string,
): Promise<void> {
  try {
    await logEvent(deps.eligibility.events, { userId, eventName, props, engineVersion: engineVersion ?? null });
  } catch (error) {
    const warn = deps.warn ?? ((m: string) => console.warn(m));
    warn(`${eventName} not logged: ${error instanceof Error ? error.message : String(error)}`);
  }
}

interface OpenBatch {
  readonly batch: StoredBatch;
  readonly actions: readonly StoredAction[];
}

/**
 * The batch in progress and its live actions. Every read of a batch goes through here.
 *
 * The remaining (unswiped) cards are re-checked against the user's current rules on every read (issue #75,
 * AC-03-24): a card getEligibleDishes(userId, "swipe") no longer hands out leaves the stored batch before it can
 * show. If that leaves no card at all (nothing swiped yet), the batch is discarded and the caller starts a new one.
 */
async function readOpenBatch(deps: SwipeDeps, ctx: Context, attempt = 0): Promise<OpenBatch | null> {
  const batch = await ctx.store.openBatch();
  if (batch === null) return null;
  const [actions, eligibleDishes] = await Promise.all([
    ctx.store.liveActions(batch.id),
    getEligibleDishes(ctx.userId, "swipe", deps.eligibility),
  ]);
  const checked = recheckBatchCards(batch.dishIds, actions.length, eligibleDishes);
  if (checked.dropped.length === 0) return { batch, actions };

  if (checked.dishIds.length === 0) {
    await ctx.store.discardBatch(batch.id);
    return null;
  }
  const updated = await ctx.store.setBatchCards(batch.id, checked.dishIds);
  if (updated !== null) return { batch: updated, actions };
  // The batch was applied by a concurrent request in the meantime: read again (once) what is open now.
  if (attempt > 0) throw new SwipeError("stale", "the batch changed while its cards were re-checked");
  return readOpenBatch(deps, ctx, attempt + 1);
}

/** True when the open batch is the user's first batch ever: it is then their only stored batch (AC-03-35). */
async function isFirstBatch(ctx: Context): Promise<boolean> {
  const count = ctx.store.batchCount ? await ctx.store.batchCount() : (await ctx.store.history()).batchCount;
  return count === 1;
}

function batchState(open: OpenBatch, catalog: CatalogSnapshot, firstBatch: boolean): SwipeState {
  const byPosition = new Map(open.actions.map((a) => [a.position, a.action]));
  const cards = open.batch.dishIds.map(
    (dishId, i): SwipeCard => ({
      position: i + 1,
      dishId,
      mealRole: catalog.dishById.get(dishId)?.mealRole ?? null,
      action: byPosition.get(i + 1) ?? null,
    }),
  );
  return {
    kind: "batch",
    batchId: open.batch.id,
    cards,
    total: cards.length,
    swiped: open.actions.length,
    canUndo: open.actions.length > 0,
    firstBatch,
  };
}

const isComplete = (open: OpenBatch) => open.actions.length >= open.batch.dishIds.length;

/** Applies a fully swiped batch (AC-03-17). */
async function applyOpenBatch(deps: SwipeDeps, ctx: Context, open: OpenBatch): Promise<SwipeState> {
  const catalog = await deps.catalog();
  const [userData, history] = await Promise.all([
    deps.profileStore(ctx.userId).loadUserData({ includeUndone: false }),
    ctx.store.history(),
  ]);
  // Apply writes no taste signal (issue 266 round 2; a Nope's Don't show again below is the one exception): the taste model replays the swipe_actions rows themselves (AC-12-08),
  // and a row in a batch opened before issue 266 that wrote no signal is read by the AC-11-48 table on its own
  // `undone_at` (rule b). The old profile snapshot is still stored, unchanged, for the readers that use it.
  const engineActions: SwipeAction[] = [];
  const profile = profileInputFrom(userData, catalog);
  // profileInputFrom knows the flavours of stored signals only; the batch's new signals need their dishes' too.
  const flavours = new Map(profile.flavours);
  for (const a of open.actions) {
    const vector = catalog.dishById.get(a.dishId)?.flavour;
    if (vector && !flavours.has(a.dishId)) flavours.set(a.dishId, vector);
  }
  const result = applyBatch(
    { profile: { ...profile, flavours }, curiousCount: history.curiousCount },
    engineActions,
    catalog.engineConfig,
  );

  // Store each signal under a fresh uuid and point the snapshot at those ids, so the snapshot names stored rows.
  const storedId = new Map(result.signals.map((s) => [s.id, crypto.randomUUID()]));
  const signals: ApplySignal[] = result.signals.map((s) => ({
    id: storedId.get(s.id)!,
    kind: s.kind,
    dishId: s.dishId,
    source: s.source,
    createdAt: s.createdAt,
  }));
  // A Nope's Don't show again (REASONS_OF_OLD): the `negative` swipe signal, as an old Nope wrote, in the same transaction.
  const dontShow: ApplySignal[] = open.actions.filter(isDontShow).map((a) => ({
    id: crypto.randomUUID(),
    kind: "negative",
    dishId: a.dishId,
    source: "swipe",
    createdAt: a.createdAt,
  }));
  signals.push(...dontShow);
  const rename = (id: string) => storedId.get(id) ?? id;
  const snapshot: ProfileSnapshot = {
    ...result.profile,
    appliedSignalIds: [...result.profile.appliedSignalIds.map(rename), ...dontShow.map((s) => s.id)],
    skipped: result.profile.skipped.map((s) => ({ ...s, id: rename(s.id) })),
  };

  const snapshotId = await ctx.store.apply(open.batch.id, signals, snapshot);
  if (snapshotId === null) throw new SwipeError("stale", "this batch was already applied");

  const counts: Record<string, number> = { crave: 0, would_order: 0, wouldnt_order: 0, no_impression: 0 };
  for (const a of open.actions) counts[a.action] = (counts[a.action] ?? 0) + 1;
  await track(
    deps,
    ctx.userId,
    "swipe_batch_completed",
    { batch_id: open.batch.id, duration_ms: Math.max(0, Date.now() - Date.parse(open.batch.startedAt)), counts },
    catalog.engineVersion,
  );

  // Picks Refreshed (issue #82; AC-03-18 on the taste model, issue 266): the sheet's words, the My Taste badge
  // (AC-03-19) and `picks_refreshed_shown`.
  const [rows, eligibleDishes] = await Promise.all([
    (deps.tasteRows ?? (async () => EMPTY_TASTE_ROWS))(ctx.userId),
    getEligibleDishes(ctx.userId, "swipe", deps.eligibility),
  ]);
  const sheet = tasteRefreshOf({
    rows,
    batchId: open.batch.id,
    appliedAt: (deps.now ?? (() => new Date()))().toISOString(),
    snapshot: catalog,
    isEligible: (versionId) => eligibleDishes.dishById.has(versionId),
  });
  if (deps.setMyTasteBadge) {
    try {
      await deps.setMyTasteBadge(ctx.userId);
    } catch (error) {
      const warn = deps.warn ?? ((m: string) => console.warn(m));
      warn(`the My Taste badge was not set: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await track(
    deps,
    ctx.userId,
    "picks_refreshed_shown",
    // n_changed_dims keeps its name: it now counts the changed tags and anchors (the bands are retired, AC-03-18).
    { batch_id: open.batch.id, n_changed_dims: sheet.changes, steady: sheet.steady },
    catalog.engineVersion,
  );

  return {
    kind: "applied",
    batchId: open.batch.id,
    refresh: {
      snapshotId,
      steady: sheet.steady,
      lines: sheet.lines,
      // The band row is retired with the bands (DESIGN 6.6 step 4, 2026-12-23).
      band: null,
      changedDims: result.changedDims.map((c) => ({ dimension: c.dimension, direction: c.direction, shift: c.shift })),
    },
  };
}

/**
 * The user's answer to the Picks Refreshed sheet (issue #82), logged as `picks_refreshed_choice`: "See new picks",
 * "Keep swiping", or the sheet dismissed (which also starts the next batch, DESIGN 6.6 step 5).
 */
export async function recordPicksRefreshedChoice(
  deps: SwipeDeps,
  input: { readonly choice: PicksRefreshedChoice },
): Promise<void> {
  const ctx = await context(deps);
  await track(deps, ctx.userId, "picks_refreshed_choice", { choice: input.choice });
}

/**
 * The card stack for the user now (AC-12-10, AC-12-11): the profile is the replay of the user's stored rows
 * (AC-12-08), the catalog is the whole catalog (twins, AC-12-05), and the only eligibility verdict is the shared one
 * (07): a card must be a dish getEligibleDishes handed out. A user with no answer yet gets the onboarding stack
 * (owner answer 5, 2026-12-25); everyone else a later batch.
 */
async function cardStack(deps: SwipeDeps, userId: string, eligibleDishes: EligibleDishes): Promise<CardStack> {
  const [catalog, rows] = await Promise.all([deps.catalog(), (deps.tasteRows ?? (async () => EMPTY_TASTE_ROWS))(userId)]);
  const events = tasteEvents(rows, catalog);
  const answered = events.some((e) => e.event.kind === "answer" || e.event.kind === "list_move");
  return buildBatch({
    kind: answered ? "batch" : "onboarding",
    seed: (deps.newSeed ?? (() => crypto.randomUUID()))(),
    now: (deps.now ?? (() => new Date()))().toISOString(),
    homes: rows.homes,
    events,
    catalog: engineCatalog(catalog).rows,
    isEligible: (row) => eligibleDishes.dishById.has(row.version_id),
    // A stored version choice decides the card's version, only while it passes the rules (AC-12-24, AC-11-54).
    versionChoices: liveVersionChoices(rows, (v) => eligibleDishes.dishById.has(v)),
  });
}

/** Builds and stores a new batch from the user's eligible dishes (AC-03-01..04, AC-03-30). */
async function startBatch(deps: SwipeDeps, ctx: Context): Promise<SwipeState> {
  const [eligibleDishes, history] = await Promise.all([
    getEligibleDishes(ctx.userId, "swipe", deps.eligibility),
    ctx.store.history(),
  ]);
  if (eligibleDishes.dishes.length === 0) {
    // Nothing passes the rules: the empty state, never a dish that breaks a rule (AC-07-16). The event carries the
    // rule count only, never which rules (docs/features/07-dietary-safety.md, analytics).
    await track(
      deps,
      ctx.userId,
      "rules_empty_state",
      { surface: "swipe", n_rules: countRules(eligibleDishes.rules) },
      eligibleDishes.engineVersion,
    );
    return { kind: "rules_empty" };
  }
  const built = await cardStack(deps, ctx.userId, eligibleDishes);
  const dishIds = built.cards.map((c) => c.version_id);
  // Defence in depth: only a dish the entry point handed out may become a card.
  if (dishIds.some((id) => !eligibleDishes.dishById.has(id))) throw new Error("the card stack returned a dish that is not eligible");
  if (dishIds.length === 0) {
    await track(deps, ctx.userId, "swipe_out_of_cards", {}, eligibleDishes.engineVersion);
    return { kind: "out_of_cards" };
  }
  const created = await ctx.store.createBatch(dishIds);
  const catalog = await deps.catalog();
  if (created === null) {
    // Another request opened a batch first: resume that one.
    const open = await readOpenBatch(deps, ctx);
    if (open === null) throw new Error("no batch could be started");
    return batchState(open, catalog, history.batchCount === 0);
  }
  await track(
    deps,
    ctx.userId,
    "swipe_batch_started",
    { batch_id: created.id, n_cards: created.dishIds.length, batch_index: history.batchCount + 1 },
    eligibleDishes.engineVersion,
  );
  return batchState({ batch: created, actions: [] }, catalog, history.batchCount === 0);
}

/** The batch to show: the one in progress, else a new one. A fully swiped batch that was not applied is applied now. */
export async function getSwipeState(deps: SwipeDeps): Promise<SwipeState> {
  const ctx = await context(deps);
  const open = await readOpenBatch(deps, ctx);
  if (open === null) return startBatch(deps, ctx);
  if (isComplete(open)) return applyOpenBatch(deps, ctx, open);
  const [catalog, firstBatch] = await Promise.all([deps.catalog(), isFirstBatch(ctx)]);
  return batchState(open, catalog, firstBatch);
}

async function openBatchFor(deps: SwipeDeps, ctx: Context, batchId: string): Promise<OpenBatch> {
  const open = await readOpenBatch(deps, ctx);
  if (open === null || open.batch.id !== batchId) {
    throw new SwipeError("stale", "this batch is not in progress (applied, or replaced)");
  }
  return open;
}

export interface RecordSwipeInput {
  readonly batchId: string;
  /** 1-based; must be the next card. */
  readonly position: number;
  /** A shared-scale answer, or an old button (mapped onto the shared scale, owner answer 4). */
  readonly action: SwipeAnswerKind;
  readonly input: SwipeInput;
}

/**
 * Stores one swipe as a pending action (AC-03-11). The last card applies the batch and returns `applied`.
 * "I'm eating this now" (`eat`, AC-03-16) is stored here as the card's action; the meal log and stamp come from the
 * Eat this flow, which the client calls separately (it is the only way to log a meal, PRD rule 5).
 */
export async function recordSwipe(deps: SwipeDeps, input: RecordSwipeInput): Promise<SwipeState> {
  const ctx = await context(deps);
  const open = await openBatchFor(deps, ctx, input.batchId);
  const next = open.actions.length + 1;
  if (input.position !== next || next > open.batch.dishIds.length) {
    throw new SwipeError("stale", `card ${input.position} is not the next card (${next})`);
  }
  const dishId = open.batch.dishIds[input.position - 1]!;
  const action = storedKindOf(input.action);
  const reasons = isSharedAnswer(input.action) ? undefined : REASONS_OF_OLD[input.action];
  // A card is the version the stack showed, so the answer is filed under it (AC-12-02, issue 265 note 1).
  const stored = await ctx.store.insertAction(open.batch.id, {
    position: input.position,
    dishId,
    versionId: dishId,
    action,
    input: input.input,
    ...(reasons ? { reasons } : {}),
  });
  if (stored === null) throw new SwipeError("stale", `card ${input.position} is already swiped`);

  const catalog = await deps.catalog();
  await track(
    deps,
    ctx.userId,
    "swipe_action",
    {
      batch_id: open.batch.id,
      position: input.position,
      dish_id: dishId,
      action,
      input: input.input,
      meal_role: catalog.dishById.get(dishId)?.mealRole ?? null,
    },
    catalog.engineVersion,
  );

  const updated: OpenBatch = { batch: open.batch, actions: [...open.actions, stored] };
  if (isComplete(updated)) return applyOpenBatch(deps, ctx, updated);
  return batchState(updated, catalog, await isFirstBatch(ctx));
}

/**
 * Logs `swipe_detail_opened` (issue #81, AC-03-15) for a card of the batch in progress. The dish id is read from the
 * batch here, so the event only ever names a dish the user was shown; a card outside that batch is `stale`.
 */
export async function recordDetailOpened(
  deps: SwipeDeps,
  input: { readonly batchId: string; readonly position: number },
): Promise<void> {
  const ctx = await context(deps);
  const open = await openBatchFor(deps, ctx, input.batchId);
  const dishId = open.batch.dishIds[input.position - 1];
  if (dishId === undefined) throw new SwipeError("stale", `card ${input.position} is not in this batch`);
  await track(deps, ctx.userId, "swipe_detail_opened", { dish_id: dishId });
}

/** Undoes the last action of the batch in progress (AC-03-13); an applied batch cannot be reached (AC-03-14). */
export async function undoLastSwipe(deps: SwipeDeps, input: { readonly batchId: string }): Promise<SwipeState> {
  const ctx = await context(deps);
  const open = await openBatchFor(deps, ctx, input.batchId);
  const last = open.actions.at(-1);
  if (last === undefined) throw new SwipeError("nothing_to_undo", "no swipe in this batch yet");
  if (!(await ctx.store.undoAction(last.id))) {
    throw new SwipeError("stale", "the last swipe is already undone or its batch was applied");
  }
  await track(deps, ctx.userId, "swipe_undone", { batch_id: open.batch.id, position: last.position });
  const [catalog, firstBatch] = await Promise.all([deps.catalog(), isFirstBatch(ctx)]);
  return batchState({ batch: open.batch, actions: open.actions.slice(0, -1) }, catalog, firstBatch);
}
