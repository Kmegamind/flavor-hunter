import "server-only";

import { SHOWN_BAND_DIMENSIONS, compareBands, deriveBands } from "../../engine/bands/bands";
import type { ProfileSnapshot } from "../../engine/profile/types";
import { FLAVOUR_DIMENSIONS, type FlavourDimension } from "../../engine/types";
import type { BandExtent, BandRowView, ComfortZoneView } from "../../features/bands/model";
import { BAND_WORDS, bandLabel } from "../../features/bands/wording";

/**
 * "Your comfort zone" on My Taste and the pushed "All flavors" screen (issue #88, feature 05 AC-05-05 to AC-05-12).
 *
 * Bands come from the newest stored profile snapshot through the engine's deriveBands, so they change only when a
 * snapshot is stored (onboarding, a finished swipe batch, a refresh, feedback). "Changed" (AC-05-07): a band shows it
 * on the first My Taste visit after it moved. The baseline is the snapshot the user last saw: the newest one stored
 * at or before their previous `my_taste_opened` event (or the one before the newest when they never opened My
 * Taste). So call loadComfortZone BEFORE openMyTaste logs this visit. A visit after that one finds no newer
 * snapshot, and the caption is gone. A snapshot from onboarding (first run or Start over) never shows "Changed".
 */

export interface StoredBandSnapshot {
  readonly id: string;
  readonly trigger: string;
  readonly snapshot: ProfileSnapshot;
  /** ISO 8601. */
  readonly createdAt: string;
}

export interface ComfortZoneDeps {
  /** Newest first. */
  latestSnapshots(userId: string, limit: number): Promise<StoredBandSnapshot[]>;
  /** The newest snapshot stored at or before `iso`, or null. */
  snapshotAtOrBefore(userId: string, iso: string): Promise<StoredBandSnapshot | null>;
  /** When the user last opened My Taste (their newest `my_taste_opened` event, ISO 8601), or null. */
  lastMyTasteOpenedAt(userId: string): Promise<string | null>;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

/** Dimensions a stored snapshot can draw: it has the numbers, and the screen has words for it. */
const drawable = (snap: ProfileSnapshot, dims: readonly FlavourDimension[]) =>
  dims.filter((d) => snap.dimensions?.[d] !== undefined && BAND_WORDS[d] !== undefined);

/** Band rows of `snap`, each "Changed" with its old extent when it moved since `baseline` (also Picks Refreshed, #82). */
export function rowsOf(
  snap: ProfileSnapshot,
  dims: readonly FlavourDimension[],
  baseline: ProfileSnapshot | null,
): BandRowView[] {
  const shown = drawable(snap, dims);
  const comparable = baseline ? drawable(baseline, shown) : [];
  const changed = new Set(baseline ? compareBands(baseline, snap, comparable).map((c) => c.dimension) : []);
  const before = new Map(baseline ? deriveBands(baseline, comparable).map((b) => [b.dimension, b]) : []);
  return deriveBands(snap, shown).map((band) => {
    const words = BAND_WORDS[band.dimension]!;
    const isChanged = changed.has(band.dimension);
    const old = before.get(band.dimension);
    const previous: BandExtent | null =
      isChanged && old ? { low: old.low, high: old.high, sweetSpot: old.sweetSpot } : null;
    return {
      dimension: band.dimension,
      name: words.name,
      ends: words.ends,
      low: band.low,
      high: band.high,
      sweetSpot: band.sweetSpot,
      uncertain: band.uncertain,
      changed: isChanged,
      previous,
      label: bandLabel(band.dimension, band, isChanged),
    };
  });
}

/** The six "Your comfort zone" rows with their one-time "Changed" state; null before any snapshot exists. */
export async function loadComfortZone(deps: ComfortZoneDeps, userId: string): Promise<ComfortZoneView | null> {
  const [latestTwo, lastOpen] = await Promise.all([
    deps.latestSnapshots(userId, 2),
    deps.lastMyTasteOpenedAt(userId),
  ]);
  const [latest, previous] = latestTwo;
  if (!latest) return null;

  let baseline: StoredBandSnapshot | null = null;
  const seenSinceLatest = lastOpen !== null && Date.parse(lastOpen) >= Date.parse(latest.createdAt);
  if (latest.trigger !== "onboarding" && !seenSinceLatest) {
    baseline = (lastOpen ? await deps.snapshotAtOrBefore(userId, lastOpen) : null) ?? previous ?? null;
    if (baseline?.id === latest.id) baseline = null;
  }
  return { rows: rowsOf(latest.snapshot, SHOWN_BAND_DIMENSIONS, baseline?.snapshot ?? null) };
}

/**
 * Every dimension that carries ranking weight in the newest snapshot (AC-05-11), the six My Taste rows first, then
 * the rest in the engine's dimension order. A dimension that failed validation carries no weight
 * (parseVerifiedEngineConfig refuses that), so it is absent. No "Changed" here: that belongs to the My Taste visit.
 */
export async function loadAllFlavors(deps: ComfortZoneDeps, userId: string): Promise<ComfortZoneView | null> {
  const [latest] = await deps.latestSnapshots(userId, 1);
  if (!latest) return null;
  const snap = latest.snapshot;
  const weighted = new Set((snap.weightedDimensions ?? []).filter((d) => (snap.dimensions?.[d]?.weight ?? 0) > 0));
  const shownFirst: FlavourDimension[] = SHOWN_BAND_DIMENSIONS.filter((d) => weighted.has(d));
  const rest = FLAVOUR_DIMENSIONS.filter((d) => weighted.has(d) && !shownFirst.includes(d));
  return { rows: rowsOf(snap, [...shownFirst, ...rest], null) };
}

/** `all_flavors_opened` (no props). Never throws: the event is a hint, not the screen. */
export async function openAllFlavors(deps: Pick<ComfortZoneDeps, "logEvent">, userId: string): Promise<void> {
  try {
    await deps.logEvent(userId, "all_flavors_opened", {});
  } catch (err) {
    console.error("all_flavors_opened was not recorded:", err instanceof Error ? err.message : err);
  }
}

/** `bands_help_opened` (no props). Never throws; false when the event was not recorded. */
export async function recordBandsHelpOpened(logEvent: ComfortZoneDeps["logEvent"], userId: string): Promise<boolean> {
  try {
    await logEvent(userId, "bands_help_opened", {});
    return true;
  } catch (err) {
    console.error("bands_help_opened was not recorded:", err instanceof Error ? err.message : err);
    return false;
  }
}
