// Types for the taste profile (#40): what goes into `buildProfile()` and the snapshot it returns.
// Spec: docs/features/01-onboarding.md (AC-01-21), 04-feedback.md (AC-04-12, AC-04-15),
// 05-my-taste.md (bands), 11-data-model.md (region priors, engine_config).
import type { FlavourDimension, FlavourVector, HeatLevel } from "../types";

/**
 * The five update rules (04-feedback.md, "Engine").
 * - `positive`: Loved it, Want to try (swipe right), Eat this favourites.
 * - `neutral`: It was fine. Adds confidence, never moves the band or sweet spot.
 * - `negative`: Not for me / Nope, a whole-dish signal (not attributable to one dimension).
 * - `too_much` / `too_little`: a reason chip scoped to one dimension of that dish.
 * Curious swipes are an openness signal only and are not profile signals.
 */
export const SIGNAL_KINDS = ["positive", "neutral", "negative", "too_much", "too_little"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export const SIGNAL_SOURCES = ["feedback", "card", "swipe"] as const;
export type SignalSource = (typeof SIGNAL_SOURCES)[number];

/** One row of `user_signals`. Signals are never deleted: undo sets `undoneAt`, and replay skips them. */
export interface ProfileSignal {
  readonly id: string;
  readonly kind: SignalKind;
  readonly dishId: string;
  /** Required for `too_much` / `too_little`; ignored otherwise. */
  readonly dimension?: FlavourDimension;
  readonly source: SignalSource;
  /** ISO 8601 timestamp. */
  readonly createdAt: string;
  /** ISO 8601 timestamp, or null while the signal stands. */
  readonly undoneAt: string | null;
}

export type MealGroup = "main" | "snack_small_plate";

/** One row of the `region_priors` mart (AC-11-19). */
export interface RegionPriorRow {
  readonly region: string;
  readonly mealGroup: MealGroup;
  readonly dimension: string;
  readonly priorMean: number;
  readonly priorSd: number | null;
}

export interface ProfileInput {
  /** Cuisine region of each home place (dim_place.cuisine_region), in the user's order. */
  readonly homeRegions: readonly string[];
  /** Region prior rows; rows for other regions are ignored. */
  readonly regionPriors: readonly RegionPriorRow[];
  readonly heat: HeatLevel;
  /**
   * When the user last changed their heat level in My rules (ISO 8601), or null/absent if never (issue 148).
   * Chili-heat `too_much` / `too_little` signals created strictly before it are not replayed: they were
   * judged against the old setting, so chili heat restarts from the new heat seed. Every other signal,
   * and every other dimension, is untouched. The current `heat` is the level set at this moment.
   * Like a signal, the change only counts once `asOf` has reached it.
   * Limit: only the latest change is known, and `heat` is always the current level. With `asOf` before the
   * change, earlier chips replay on the current heat seed; callers that need the exact profile behind
   * shown picks use the snapshot stored at that time.
   */
  readonly heatChangedAt?: string | null;
  /** Dish ids of the onboarding favourites (catalog or custom dishes), applied as strong positives. */
  readonly favourites: readonly string[];
  /** The user's signals in any order; replay sorts them by `createdAt`, then `id`. */
  readonly signals: readonly ProfileSignal[];
  /** Flavour vector of every dish referenced by favourites and signals (custom dishes included). */
  readonly flavours: ReadonlyMap<string, FlavourVector>;
  /**
   * Replay only what was known at this instant (ISO 8601): signals created after it are left out,
   * and undos after it are not yet applied. Lets the caller freeze the profile used for shown picks
   * (AC-04-12). Omit to replay everything.
   */
  readonly asOf?: string;
}

/** What the bands and ranking need for one dimension, on the 0–1 scale (05-my-taste.md, "Band derivation"). */
export interface DimensionProfile {
  readonly low: number;
  readonly high: number;
  readonly sweetSpot: number;
  /** 0–1; grows only with in-app signals, so a user fresh from onboarding is "Still learning" (AC-05-12). */
  readonly confidence: number;
  /** True when confidence is below the configured threshold ("Still learning", dashed edge). */
  readonly uncertain: boolean;
  /** Ranking weight from engine_config; 0 for every dimension not on the validated list. */
  readonly weight: number;
}

export type SkipReason = "unknown_dish" | "missing_dimension" | "invalid_timestamp" | "superseded_by_heat_change";

export interface ProfileSnapshot {
  /** engine_config version the snapshot was built with (stored with every pick as `engine_version`). */
  readonly engineVersion: string;
  /** Dimensions with weight > 0, in FLAVOUR_DIMENSIONS order. Empty until validation passes. */
  readonly weightedDimensions: readonly FlavourDimension[];
  readonly dimensions: Readonly<Record<FlavourDimension, DimensionProfile>>;
  /** Ids of signals applied, in replay order. */
  readonly appliedSignalIds: readonly string[];
  /** Favourites and signals that could not be applied, with why; they never throw. */
  readonly skipped: readonly { readonly id: string; readonly reason: SkipReason }[];
  /** Dimensions with no region prior row for any home; they start from the neutral fallback prior. */
  readonly priorFallbackDimensions: readonly FlavourDimension[];
  readonly asOf: string | null;
}
