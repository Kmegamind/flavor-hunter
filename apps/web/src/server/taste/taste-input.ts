import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { SlotName } from "../../engine/config/taste-constants";
import type { StackRow } from "../../engine/swipe/card-stack";
import { aromaOf, type Chip, type TasteEvent } from "../../engine/taste";
import type { TodayRow } from "../../engine/today/slots";
import type { Dish, DishTaste } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { readLegacyAnswers, type CatalogVersionRow, type SharedChip } from "../legacy/legacy-answers";

/**
 * What the taste model (12) reads about one user, and how it becomes the engine's input (issue 266).
 *
 * The user's rows are read in their table shapes (`TasteRows`) and turned into taste events (`tasteEvents`):
 * shared-scale rows directly, rows written before the shared scale through the one legacy reader (AC-11-48), with
 * undone signals passed so rule (b) holds. Swipe and Today replay those events into the profile (AC-12-08), so an
 * undone row is simply not an event and the profile is exactly the one without it (PRD rule 4).
 *
 * Catalog dishes become engine rows (`engineCatalog`) only when the catalog has every taste-model field for them
 * (owner answer 3, 2026-12-25: a dish with null layer-3 fields is hidden on Swipe and Today). Dietary safety is not
 * decided here: callers pass the shared eligibility verdict (07) as `isEligible`.
 */

// ---- The user's rows, in their table shapes ----

export interface SwipeActionRow {
  readonly id: string;
  readonly batch_id: string;
  readonly position: number;
  readonly dish_id: string;
  readonly version_id: string | null;
  readonly action: string;
  readonly reasons: readonly string[];
  readonly input: string;
  readonly undone_at: string | null;
  readonly created_at: string;
  /** `swipe_batches.completed_at` of the row's batch; null while the batch is open. */
  readonly batch_completed_at: string | null;
}

export interface FeedbackRow {
  readonly id: string;
  readonly dish_id: string;
  readonly version_id: string | null;
  readonly rating: string | null;
  readonly answer: string | null;
  readonly reasons: readonly string[];
  readonly signal_ids: readonly string[];
  readonly undone_at: string | null;
  readonly answered_at: string;
}

export interface SignalRow {
  readonly id: string;
  readonly kind: string;
  readonly dish_id: string;
  readonly version_id: string | null;
  readonly dimension: string | null;
  readonly chip: string | null;
  readonly source: string;
  readonly undone_at: string | null;
  readonly created_at: string;
}

export interface DishListRow {
  readonly id: string;
  readonly list: "liked" | "want_to_eat" | "not_for_me";
  readonly dish_id: string;
  readonly version_id: string;
  readonly crave: boolean;
  readonly source: string;
  readonly created_at: string;
  readonly removed_at: string | null;
}

export interface MealLogRow {
  readonly id: string;
  readonly dish_id: string;
  readonly eaten_at: string;
  readonly undone_at: string | null;
}

/** One `public.user_version_choices` row: a "Not the version I know" pick (AC-11-54, AC-12-05). */
export interface VersionChoiceRow {
  readonly id: string;
  readonly concept_id: string;
  readonly version_id: string;
  readonly created_at: string;
  readonly undone_at: string | null;
}

/** Everything the taste model reads about one user (AC-12-01, AC-12-08, AC-11-48). */
export interface TasteRows {
  /** `user_homes.place_code` in position order. */
  readonly homes: readonly string[];
  /** Onboarding favourites (catalog dishes only); a favourite counts as Crave (AC-12-04). */
  readonly favourites: readonly { readonly dish_id: string; readonly created_at: string }[];
  /** Every row, undone ones included, with its batch's completed_at. */
  readonly swipeActions: readonly SwipeActionRow[];
  readonly feedback: readonly FeedbackRow[];
  /** Live and undone signals (AC-11-48 rule b reads the undone ones). */
  readonly signals: readonly SignalRow[];
  readonly lists: readonly DishListRow[];
  readonly meals: readonly MealLogRow[];
  /** Version choices, undone ones included; the newest live row of a concept is its version_choice (AC-11-54). */
  readonly versionChoices: readonly VersionChoiceRow[];
}

export const EMPTY_TASTE_ROWS: TasteRows = Object.freeze({
  homes: [],
  favourites: [],
  swipeActions: [],
  feedback: [],
  signals: [],
  lists: [],
  meals: [],
  versionChoices: [],
});

/**
 * The version each concept shows for this user (AC-11-54, AC-12-24): concept id -> the version of its newest live
 * choice, only when that version passes the shared eligibility verdict (`isEligible`, 07); a choice that no longer
 * passes is no choice, so the concept shows its common version (if that passes).
 */
export function liveVersionChoices(
  rows: Pick<TasteRows, "versionChoices">,
  isEligible: (versionId: string) => boolean,
): Record<string, string> {
  const newest = new Map<string, VersionChoiceRow>();
  for (const c of rows.versionChoices ?? []) {
    if (c.undone_at !== null) continue;
    const seen = newest.get(c.concept_id);
    if (!seen || Date.parse(c.created_at) > Date.parse(seen.created_at)) newest.set(c.concept_id, c);
  }
  const out: Record<string, string> = {};
  for (const [concept, c] of newest) if (isEligible(c.version_id)) out[concept] = c.version_id;
  return out;
}

// ---- Catalog rows for the engine ----

/** One catalog version row as both the card stack (Swipe) and Today read it. */
export type EngineRow = StackRow & TodayRow;

/** The family of a dish (AC-12-23): eat_format + "·" + main_ingredient, or eat_format alone when the main varies. */
export function familyOf(eatFormat: string, mainIngredient: string): string {
  return mainIngredient === "varies" ? eatFormat : `${eatFormat}\u00b7${mainIngredient}`;
}

/**
 * Whether the row is its concept's shown common version (AC-11-53, AC-12-24). A row shape without the
 * `shown_common_version` column (before migration 20261225400000) reads its delivered flag, which is what it meant.
 */
function shownOf(t: DishTaste): boolean {
  return t.shownCommonVersion ?? t.isCommonVersion;
}

/** The engine row of a catalog dish, or null when the catalog lacks a taste-model field for it (owner answer 3). */
export function engineRowOf(d: Dish): EngineRow | null {
  const t = d.taste;
  if (!t) return null;
  const slots: Record<SlotName, string> = {
    pattern_carrier: `${t.pattern}|${t.carrier}`,
    main_plain: `${t.mainIngredient}|${t.mainSeasoned}`,
    pattern: t.pattern,
    carrier: t.carrier,
    main: t.mainIngredient,
    aroma: aromaOf(t.flavourSources).join("+"),
    texture: t.crispElement,
    format: t.eatFormat,
  };
  return Object.freeze({
    version_id: d.dishId,
    concept_id: d.conceptId,
    country: d.countryCode ?? "",
    family: familyOf(t.eatFormat, t.mainIngredient),
    dims: d.flavour,
    slots: Object.freeze(slots),
    flavour_grammar: d.flavourGrammar,
    flavour_sources: t.flavourSources,
    pop_global: t.popGlobal,
    pop_home_CN: t.popHomeCn,
    meal_eligible: t.mealEligible,
    is_common_version: t.isCommonVersion,
    shown_common_version: shownOf(t),
    gated: d.isGated,
    numbing: t.numbing,
    pattern: t.pattern,
    carrier: t.carrier,
    main_ingredient: t.mainIngredient,
    meal_role: d.mealRole,
    home_tier: t.chinaTier,
    region: d.region,
    // Owner answer 2 (2026-12-25): an unknown make time is not cookable, so the dish goes to Eat out.
    make_time_min: d.makeTimeMin ?? Number.POSITIVE_INFINITY,
    name: d.canonicalName,
  });
}

interface EngineCatalog {
  readonly rows: ReadonlyMap<string, EngineRow>;
  readonly versions: readonly CatalogVersionRow[];
  /** dish id -> the shown common version of its concept (AC-11-53), else the dish id itself. */
  readonly commonOf: ReadonlyMap<string, string>;
}

const engineCatalogs = new WeakMap<CatalogSnapshot, EngineCatalog>();

/** The engine rows of the whole catalog (not only the eligible dishes: twins are looked up here, AC-12-05). */
export function engineCatalog(snapshot: CatalogSnapshot): EngineCatalog {
  const cached = engineCatalogs.get(snapshot);
  if (cached) return cached;
  const rows = new Map<string, EngineRow>();
  for (const d of snapshot.dishes) {
    const row = engineRowOf(d);
    if (row) rows.set(row.version_id, row);
  }
  const versions = snapshot.dishes.map((d) => ({
    dish_id: d.dishId,
    concept_id: d.conceptId,
    is_common_version: d.taste?.isCommonVersion ?? true,
  }));
  // AC-11-53: the shown common version, never the delivered is_common_version (a pending delivered common is not
  // in the snapshot); the legacy reader gets `versions` but never reads its flag (AC-11-48).
  const commonByConcept = new Map<string, string>();
  for (const d of snapshot.dishes) {
    if ((d.taste ? shownOf(d.taste) : true) && !commonByConcept.has(d.conceptId)) commonByConcept.set(d.conceptId, d.dishId);
  }
  const commonOf = new Map(versions.map((v) => [v.dish_id, commonByConcept.get(v.concept_id) ?? v.dish_id]));
  const built = { rows, versions, commonOf };
  engineCatalogs.set(snapshot, built);
  return built;
}

// ---- Rows -> taste events ----

export const SHARED_ANSWERS = ["crave", "would_order", "wouldnt_order", "no_impression"] as const;
export type SharedAnswer = (typeof SHARED_ANSWERS)[number];
const SHARED_SET: ReadonlySet<string> = new Set(SHARED_ANSWERS);
const SIGNAL_ANSWERS: ReadonlySet<string> = new Set(["crave", "would_order", "wouldnt_order"]);

export const isSharedAnswer = (x: string): x is SharedAnswer => SHARED_SET.has(x);

/**
 * A shared reason chip as a taste chip. Has something I don't eat and Not the version I know need a picked
 * ingredient or version, which no stored row carries yet (owner decision 2026-12-25, shared picker issue): they
 * record no taste chip.
 */
function chipOf(chip: string): Chip | null {
  switch (chip as SharedChip) {
    case "too_spicy":
      return { kind: "too_much", dim: "chili_heat" };
    case "too_sweet":
      return { kind: "too_much", dim: "sweet" };
    case "dont_show":
      return { kind: "dont_show_again" };
    default:
      return null;
  }
}

const chipsOf = (reasons: readonly string[]): Chip[] => reasons.flatMap((r) => chipOf(r) ?? []);

/** Where an event was recorded: the surface My dishes names on a list row (AC-05-18), or none of them. */
export type EventSource = "swipe" | "card" | "feedback" | "my_taste" | "onboarding" | "meal";

export interface TimedEvent {
  readonly at: string;
  readonly event: TasteEvent;
  /** Where it was recorded (list rows: their `source` column; old rows: the surface that wrote them). */
  readonly source?: EventSource;
}

const LIST_SOURCES: ReadonlySet<string> = new Set(["swipe", "card", "feedback", "my_taste"]);
const listSource = (s: string): EventSource => (LIST_SOURCES.has(s) ? (s as EventSource) : "my_taste");

function answerEvent(version_id: string, answer: SharedAnswer, reasons: readonly string[]): TasteEvent {
  const chips = answer === "wouldnt_order" ? chipsOf(reasons) : [];
  return chips.length > 0 ? { kind: "answer", version_id, answer, chips } : { kind: "answer", version_id, answer };
}

/**
 * The user's stored taste events, oldest first (AC-12-08). Swipe rows of a batch still open are left out: the
 * card stack gets them as `inBatch` (issue 243 wiring note). Undone rows, removed list rows and undone meals are not
 * events, so undoing any of them gives exactly the profile without it (PRD rule 4).
 */
export function tasteEvents(rows: TasteRows, snapshot: CatalogSnapshot): TimedEvent[] {
  const { versions, commonOf } = engineCatalog(snapshot);
  const resolve = (dishId: string, versionId: string | null): string => versionId ?? commonOf.get(dishId) ?? dishId;
  const out: TimedEvent[] = [];
  const current = new Set<string>();
  // Remove on Liked or Want to eat (AC-05-19, AC-05-20; issue 253): a removed Liked or Want to eat row withdraws every
  // answer and save of its version made up to the row's creation (the answer the row stood for, and any older one it
  // had replaced), so the dish leaves every list and the profile is the one without that answer (AC-12-08, PRD rule
  // 4). Live list rows, favourites and meals are never withdrawn. A move writes its new row after removing the old
  // one, so only what came before the move is withdrawn.
  // Only the user's Remove withdraws (rounds 3 and 4): a `feedback` row stands for the newest "How was it?" answer on
  // its version answered at or before the row's creation (the answer that moved it, or, for a row `syncList` put
  // back during an Undo, the answer still deciding then; such a row may be dated at its answer or, as stored before
  // round 4, at the Undo). When that answer is undone, the row went with the "How was it?" Undo (AC-04-09): it
  // withdraws nothing older, so the Undo gives back exactly the state before the answer (the undone answer itself is
  // skipped below). A user Remove leaves the answer live. Told apart from existing columns; no migration.
  const moveKey = (v: string, at: string) => `${v}|${Date.parse(at)}`;
  const answersOf = new Map<string, { at: number; undone: boolean }[]>();
  for (const r of rows.feedback) {
    const v = resolve(r.dish_id, r.version_id);
    answersOf.set(v, [...(answersOf.get(v) ?? []), { at: Date.parse(r.answered_at), undone: r.undone_at !== null }]);
  }
  const undoRow = (v: string, createdAt: string): boolean => {
    const t = Date.parse(createdAt);
    const standing = (answersOf.get(v) ?? []).filter((a) => a.at <= t).sort((a, b) => b.at - a.at)[0];
    return standing !== undefined && standing.undone;
  };
  const withdrawnUntil = new Map<string, number>();
  for (const l of rows.lists) {
    if (l.removed_at === null || l.list === "not_for_me") continue;
    const v = resolve(l.dish_id, l.version_id);
    if (l.source === "feedback" && undoRow(v, l.created_at)) continue;
    const t = Date.parse(l.created_at);
    if (!(t <= (withdrawnUntil.get(v) ?? Number.NEGATIVE_INFINITY))) withdrawnUntil.set(v, t);
  }
  const withdrawn = (v: string, at: string): boolean => {
    const until = withdrawnUntil.get(v);
    return until !== undefined && Date.parse(at) <= until;
  };
  const shared = (at: string, event: TasteEvent, source: EventSource, liveListRow = false) => {
    current.add(event.version_id);
    if (!liveListRow && withdrawn(event.version_id, at)) return;
    out.push({ at, event, source });
  };

  for (const f of rows.favourites) {
    out.push({ at: f.created_at, event: { kind: "favourite", version_id: resolve(f.dish_id, null) }, source: "onboarding" });
  }

  // Swipe `want` and `eat` rows written since issue 266 carry a version_id (old ones never do, AC-11-48): `want` is a
  // Want to eat entry with no taste weight (AC-03-36), `eat` is Eat this from Swipe (AC-03-16, AC-12-06).
  // A Nope (Wouldn't order + Don't show again) and the `negative` swipe signal apply wrote for its dish are one answer
  // (AC-11-48 rule b, src/server/swipe/swipe.ts REASONS_OF_OLD): once that signal is undone (Undo on My Taste's Not
  // for me, AC-05-21) the answer reads as nothing, as an old Nope does; the signal is not read again below.
  const nopeSignals = new Set<string>();
  const swipeEats: SwipeActionRow[] = [];
  for (const r of rows.swipeActions) {
    if (r.undone_at !== null || r.batch_completed_at === null) continue;
    if (r.action === "wouldnt_order" && r.version_id !== null && r.reasons.includes("dont_show")) {
      // Only the signal apply wrote for this row (same dish, created at the action's time): an older Nope's signal
      // stays with its own row in the legacy reader below.
      const own = rows.signals.filter(
        (s) => s.source === "swipe" && s.kind === "negative" && s.dish_id === r.dish_id && Date.parse(s.created_at) === Date.parse(r.created_at),
      );
      for (const s of own) nopeSignals.add(s.id);
      if (own.length > 0 && own.every((s) => s.undone_at !== null)) continue;
    }
    if (isSharedAnswer(r.action)) {
      shared(r.created_at, answerEvent(resolve(r.dish_id, r.version_id), r.action, r.reasons), "swipe");
    } else if (r.version_id !== null && r.action === "want") {
      shared(r.created_at, { kind: "saved", version_id: r.version_id }, "swipe");
    } else if (r.version_id !== null && r.action === "eat") {
      current.add(r.version_id);
      swipeEats.push(r);
    }
  }
  // One "How was it?" answer counts once (AC-12-07, AC-12-08, AC-11-48 rule b; owner answer 2026-12-25): issue 252
  // writes the feedback row, its signals (listed in `signal_ids`: the answer's kind plus one per chip) and the list
  // move (source `feedback`, created at the row's `answered_at`). The feedback row is the one answer, with its chips as
  // attributes; its signals and its list move add no event of their own.
  const answerSignalIds = new Set(rows.feedback.flatMap((r) => r.signal_ids));
  const answerMoves = new Set(rows.feedback.map((r) => moveKey(resolve(r.dish_id, r.version_id), r.answered_at)));
  // Don't show again stands while its Not for me list row does: Undo there (AC-05-21) leaves a plain Wouldn't order.
  const feedbackMoves = rows.lists.filter((l) => l.source === "feedback");
  const liveMoves = new Set(feedbackMoves.filter((l) => l.removed_at === null).map((l) => moveKey(l.version_id, l.created_at)));
  const removedMoves = new Set(feedbackMoves.filter((l) => l.removed_at !== null).map((l) => moveKey(l.version_id, l.created_at)));
  for (const r of rows.feedback) {
    if (r.undone_at !== null || r.answer === null || !isSharedAnswer(r.answer)) continue;
    const v = resolve(r.dish_id, r.version_id);
    const key = moveKey(v, r.answered_at);
    const reasons = removedMoves.has(key) && !liveMoves.has(key) ? r.reasons.filter((c) => c !== "dont_show") : r.reasons;
    shared(r.answered_at, answerEvent(v, r.answer, reasons), "feedback");
  }
  for (const s of rows.signals) {
    if (s.undone_at !== null || !SIGNAL_ANSWERS.has(s.kind) || answerSignalIds.has(s.id)) continue;
    const source: EventSource = s.source === "swipe" || s.source === "feedback" ? s.source : "card";
    shared(s.created_at, answerEvent(resolve(s.dish_id, s.version_id), s.kind as SharedAnswer, s.chip ? [s.chip] : []), source);
  }
  for (const l of rows.lists) {
    if (l.removed_at !== null) continue;
    const v = resolve(l.dish_id, l.version_id);
    if (l.source === "feedback" && answerMoves.has(moveKey(v, l.created_at))) continue;
    const source = listSource(l.source);
    if (l.list === "liked") shared(l.created_at, { kind: "list_move", version_id: v, to: l.crave ? "crave" : "would_order" }, source, true);
    else if (l.list === "want_to_eat") shared(l.created_at, { kind: "saved", version_id: v }, source, true);
    else shared(l.created_at, { kind: "answer", version_id: v, answer: "wouldnt_order", chips: [{ kind: "dont_show_again" }] }, source, true);
  }
  const mealDishes = new Set<string>();
  const mealsOf = new Map<string, number>();
  for (const m of rows.meals) {
    mealsOf.set(m.dish_id, (mealsOf.get(m.dish_id) ?? 0) + 1);
    if (m.undone_at !== null) continue;
    mealDishes.add(resolve(m.dish_id, null));
    out.push({ at: m.eaten_at, event: { kind: "eat_this", version_id: resolve(m.dish_id, null) }, source: "meal" });
  }
  // An `eat` swipe counts once with its meal log. When the dish's meals were all undone (the Eat this toast's Undo,
  // PRD rule 4), the swipe no longer counts as Eat this either; with no meal row at all, the swipe row stands.
  for (const r of swipeEats) {
    const v = r.version_id!;
    if (mealDishes.has(v) || mealDishes.has(resolve(r.dish_id, null))) continue;
    if ((mealsOf.get(r.dish_id) ?? 0) > 0) continue;
    out.push({ at: r.created_at, event: { kind: "eat_this", version_id: v }, source: "swipe" });
  }

  // Rows from before the shared scale, through the one AC-11-48 reader; a shared-scale record of the same version
  // replaces them (rule d).
  const at = new Map<string, string>();
  const sourceOf = new Map<string, EventSource>();
  for (const r of rows.swipeActions) {
    at.set(`swipe_actions:${r.id}`, r.created_at);
    sourceOf.set(`swipe_actions:${r.id}`, "swipe");
  }
  for (const r of rows.feedback) {
    at.set(`feedback:${r.id}`, r.answered_at);
    sourceOf.set(`feedback:${r.id}`, "feedback");
  }
  for (const s of rows.signals) {
    at.set(`user_signals:${s.id}`, s.created_at);
    sourceOf.set(`user_signals:${s.id}`, s.source === "swipe" || s.source === "feedback" ? s.source : "card");
  }
  const readings = readLegacyAnswers({
    swipeActions: rows.swipeActions,
    feedback: rows.feedback,
    signals: rows.signals.filter((s) => !nopeSignals.has(s.id)),
    current: [...current].map((version_id) => ({ version_id })),
    catalog: versions,
  });
  for (const r of readings) {
    let when = "";
    let source: EventSource | undefined;
    for (const ref of r.from) {
      const key = `${ref.table}:${ref.id}`;
      const t = at.get(key) ?? "";
      if (source === undefined || t > when) {
        when = t;
        source = sourceOf.get(key);
      }
    }
    const kept = !withdrawn(r.versionId, when);
    // An old Swipe Nope reads as Wouldn't order + Don't show again in the reader itself (AC-11-48, 2026-12-25).
    if (kept && r.answer !== null) out.push({ at: when, event: answerEvent(r.versionId, r.answer, r.chips), source });
    if (kept && r.list === "want_to_eat") out.push({ at: when, event: { kind: "saved", version_id: r.versionId }, source });
    if (r.eatThis && !mealDishes.has(r.versionId)) out.push({ at: when, event: { kind: "eat_this", version_id: r.versionId }, source });
  }

  // Stable sort by time: events of one instant keep the order above.
  return out
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : a.i - b.i))
    .map(({ e }) => e);
}

// ---- Supabase reader ----

/** PostgREST returns at most this many rows per request (supabase/config.jsonc `api.max_rows`). */
const PAGE_SIZE = 1000;

type Page = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;

async function readAll<T>(what: string, page: (from: number, to: number) => Page): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`reading ${what} failed: ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < PAGE_SIZE) return out;
  }
}

/**
 * The signed-in user's taste rows on Supabase (row level security limits every read to the caller's own rows).
 * Undone rows are read too: the legacy reader needs undone signals (AC-11-48 rule b).
 */
export function supabaseTasteRows(client: SupabaseClient): (userId: string) => Promise<TasteRows> {
  return async (userId) => {
    // Ordered by `order` then by the table's unique key, so pages never overlap.
    const q = (table: string, columns: string, order: string, key = "id") => (from: number, to: number) =>
      client.from(table).select(columns).eq("user_id", userId).order(order).order(key).range(from, to) as unknown as Page;
    const [homes, favourites, swipes, batches, feedback, signals, lists, meals, versionChoices] = await Promise.all([
      readAll<{ place_code: string }>("homes", q("user_homes", "place_code", "position", "place_code")),
      readAll<{ dish_id: string | null; created_at: string }>("favourites", q("user_favourites", "dish_id, created_at", "position", "position")),
      readAll<Omit<SwipeActionRow, "batch_completed_at">>(
        "swipe actions",
        q("swipe_actions", "id, batch_id, position, dish_id, version_id, action, reasons, input, undone_at, created_at", "created_at"),
      ),
      readAll<{ id: string; completed_at: string | null }>("swipe batches", q("swipe_batches", "id, completed_at", "started_at")),
      readAll<Omit<FeedbackRow, "dish_id"> & { meal_log_id: string }>(
        "feedback",
        q("feedback", "id, meal_log_id, version_id, rating, answer, reasons, signal_ids, undone_at, answered_at", "answered_at"),
      ),
      readAll<SignalRow>("signals", q("user_signals", "id, kind, dish_id, version_id, dimension, chip, source, undone_at, created_at", "created_at")),
      readAll<DishListRow>("dish lists", q("user_dish_lists", "id, list, dish_id, version_id, crave, source, created_at, removed_at", "created_at")),
      readAll<MealLogRow>("meal logs", q("meal_logs", "id, dish_id, eaten_at, undone_at", "eaten_at")),
      readAll<VersionChoiceRow>(
        "version choices",
        q("user_version_choices", "id, concept_id, version_id, created_at, undone_at", "created_at"),
      ),
    ]);
    const completedAt = new Map(batches.map((b) => [b.id, b.completed_at]));
    const mealDish = new Map(meals.map((m) => [m.id, m.dish_id]));
    return {
      homes: homes.map((h) => h.place_code),
      favourites: favourites.flatMap((f) => (f.dish_id === null ? [] : [{ dish_id: f.dish_id, created_at: f.created_at }])),
      swipeActions: swipes.map((s) => ({ ...s, reasons: s.reasons ?? [], batch_completed_at: completedAt.get(s.batch_id) ?? null })),
      feedback: feedback.flatMap(({ meal_log_id, ...f }) => {
        const dish = mealDish.get(meal_log_id);
        return dish === undefined ? [] : [{ ...f, dish_id: dish, reasons: f.reasons ?? [], signal_ids: f.signal_ids ?? [] }];
      }),
      signals,
      lists,
      meals,
      versionChoices,
    };
  };
}
