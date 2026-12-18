// applyBatch (#46): applies a finished Swipe batch in one update (engine part of AC-03-17). Pure: no I/O.
// Spec: docs/features/03-swipe.md AC-03-11, AC-03-16, AC-03-17; 05-my-taste.md (ledger, "Changed").
//
// Pending actions → what the caller writes in one transaction:
//   nope    → a `negative` swipe signal + a Not for me ledger row
//   want    → a `positive` swipe signal + a Want to try ledger row
//   curious → openness count only: no signal, no list (Q2)
//   eat     → a `positive` signal at full strength (source `card`, "strong positive", AC-03-16), no list;
//             the meal log and stamp come from the Eat this flow (02), not from here.
// The new profile is `buildProfile` over the old log plus these signals (the profile is always rebuilt, #40),
// and `changedDims` lists the weighted dimensions whose band or sweet spot moved by at least CHANGE_THRESHOLD,
// for the Picks Refreshed change lines and the My Taste "Changed" caption.
import { DEFAULT_ENGINE_CONFIG, type EngineConfig } from "../profile/config";
import { buildProfile } from "../profile/profile";
import type { DimensionProfile, ProfileInput, ProfileSignal, ProfileSnapshot } from "../profile/types";
import type { FlavourDimension } from "../types";

export const SWIPE_ACTION_KINDS = ["nope", "curious", "want", "eat"] as const;
export type SwipeActionKind = (typeof SWIPE_ACTION_KINDS)[number];

/** One row of `swipe_actions`. Undo sets `undoneAt`; the row is never deleted. */
export interface SwipeAction {
  readonly batchId: string;
  /** 0-based card position in the batch. */
  readonly position: number;
  readonly dishId: string;
  readonly action: SwipeActionKind;
  /** ISO 8601. */
  readonly createdAt: string;
  readonly undoneAt?: string | null;
}

export type LedgerList = "not_for_me" | "want_to_try";

export interface LedgerAdd {
  readonly list: LedgerList;
  readonly dishId: string;
}

/** Smallest move (0–1 scale) of a band edge or sweet spot that counts as a change worth telling the user. */
export const CHANGE_THRESHOLD = 0.05;

export interface DimensionChange {
  readonly dimension: FlavourDimension;
  readonly from: DimensionProfile;
  readonly to: DimensionProfile;
  /** Largest absolute move of low, high or sweet spot. */
  readonly shift: number;
  /** Direction of the sweet spot ("up" = likes more of it); "same" when only the band width changed. */
  readonly direction: "up" | "down" | "same";
}

export interface ApplyBatchInput {
  /** The user's profile input as stored now (onboarding answers, favourites, every signal, flavours). */
  readonly profile: ProfileInput;
  /** Curious swipes before this batch. */
  readonly curiousCount: number;
}

export interface ApplyBatchResult {
  readonly before: ProfileSnapshot;
  /** The new snapshot to store in `taste_profile_snapshots`. */
  readonly profile: ProfileSnapshot;
  /** New `user_signals` rows, in card order. */
  readonly signals: readonly ProfileSignal[];
  /** New ledger rows, in card order. */
  readonly ledger: readonly LedgerAdd[];
  readonly curiousAdded: number;
  readonly curiousCount: number;
  /** Biggest change first; empty when the batch moved nothing meaningfully. */
  readonly changedDims: readonly DimensionChange[];
  /** True when nothing changed: "Your taste is steady. Your picks are still a good fit." (AC-03-18). */
  readonly steady: boolean;
}

/** The standing action per card position: undone actions are dropped, and a redo replaces the earlier one. */
export function activeActions(actions: readonly SwipeAction[]): SwipeAction[] {
  const byPosition = new Map<number, SwipeAction>();
  for (const a of actions) {
    if (a.undoneAt) continue;
    const current = byPosition.get(a.position);
    if (current === undefined || Date.parse(a.createdAt) >= Date.parse(current.createdAt)) byPosition.set(a.position, a);
  }
  return [...byPosition.values()].sort((a, b) => a.position - b.position);
}

function toSignal(a: SwipeAction): ProfileSignal | null {
  const base = { id: `swipe:${a.batchId}:${a.position}`, dishId: a.dishId, createdAt: a.createdAt, undoneAt: null };
  switch (a.action) {
    case "nope":
      return { ...base, kind: "negative", source: "swipe" };
    case "want":
      return { ...base, kind: "positive", source: "swipe" };
    case "eat":
      return { ...base, kind: "positive", source: "card" };
    default:
      return null;
  }
}

function changes(before: ProfileSnapshot, after: ProfileSnapshot, threshold: number): DimensionChange[] {
  const out: DimensionChange[] = [];
  for (const dimension of after.weightedDimensions) {
    const from = before.dimensions[dimension];
    const to = after.dimensions[dimension];
    const dSweet = to.sweetSpot - from.sweetSpot;
    const shift = Math.max(Math.abs(to.low - from.low), Math.abs(to.high - from.high), Math.abs(dSweet));
    if (shift < threshold) continue;
    const direction = Math.abs(dSweet) < 1e-9 ? "same" : dSweet > 0 ? "up" : "down";
    out.push({ dimension, from, to, shift, direction });
  }
  return out.sort((a, b) => b.shift - a.shift);
}

export function applyBatch(
  user: ApplyBatchInput,
  actions: readonly SwipeAction[],
  config: EngineConfig = DEFAULT_ENGINE_CONFIG,
  threshold: number = CHANGE_THRESHOLD,
): ApplyBatchResult {
  if (new Set(actions.map((a) => a.batchId)).size > 1) throw new Error("applyBatch: actions must come from one batch");
  const standing = activeActions(actions);
  const signals: ProfileSignal[] = [];
  const ledger: LedgerAdd[] = [];
  let curiousAdded = 0;
  for (const a of standing) {
    if (a.action === "curious") curiousAdded += 1;
    if (a.action === "nope") ledger.push({ list: "not_for_me", dishId: a.dishId });
    if (a.action === "want") ledger.push({ list: "want_to_try", dishId: a.dishId });
    const s = toSignal(a);
    if (s !== null) signals.push(s);
  }
  const before = buildProfile(user.profile, config);
  const profile =
    signals.length === 0 ? before : buildProfile({ ...user.profile, signals: [...user.profile.signals, ...signals] }, config);
  const changedDims = changes(before, profile, threshold);
  return {
    before,
    profile,
    signals,
    ledger,
    curiousAdded,
    curiousCount: user.curiousCount + curiousAdded,
    changedDims,
    steady: changedDims.length === 0,
  };
}
