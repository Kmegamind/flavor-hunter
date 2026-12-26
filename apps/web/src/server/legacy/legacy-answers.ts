/**
 * The legacy reader (issue 247; docs/features/11-data-model.md AC-11-48, AC-03-36, 04 data dependencies, AC-05-30).
 *
 * Rows written before the shared answer scale stay stored as they were: swipe `nope` / `curious` / `want` / `eat`,
 * feedback `loved` / `fine` / `not_for_me` with the old reasons, and `positive` / `negative` / `too_much` /
 * `too_little` signals, with `version_id` null. This module is the one AC-11-48 table that says what those rows mean
 * on the new scale, as a pure function over one user's rows. Nothing here writes; nothing here is imported by
 * eligibility or the engine yet (wiring it in is a separate eligibility-core change the owner merges).
 *
 * Row shapes are the database columns (snake_case), so query results can be passed in unchanged (swipe rows carry
 * their batch's `completed_at` as `batch_completed_at`). Rows already on the shared scale (a feedback `answer`, a
 * swipe `crave`, a signal `wouldnt_order` or with a `chip`) are not legacy rows and are ignored here; pass the
 * versions they are about as `current` (rule d). Pass undone signals too: rule (b) needs them.
 *
 * Rules as AC-11-48 states them:
 *   (b) A swipe or feedback row and the signals it wrote are one answer, and the answer stands only while those
 *       signals are live: when they exist and are all undone, the row reads as nothing although it stays live (the
 *       old app removed a dish from a list by undoing its signals only). The signals are `feedback.signal_ids`; for
 *       a feedback row with empty `signal_ids`, the `feedback` signals of the same version and kind; for a swipe
 *       row, the `swipe` signal of the same version and kind (`eat`: the `card` positive). A reason chip whose scoped
 *       signal was written and is undone is gone. A row that never wrote a signal follows its own `undone_at`.
 *   (e) Removal undoes the entry's live signals; a swipe or feedback row is updated directly only when it has no
 *       signal, so a row in an applied batch is never updated (AC-03-14).
 *   (g) A swipe in a batch never applied (`batch_completed_at` null) reads as nothing (coordinator default).
 *
 * Choices AC-11-48 leaves open, made here so the reading is deterministic:
 *   - Several old answers on one version (e.g. Loved it feedback and a later Nope): the latest one sets the answer.
 *   - Lists: Not for me (an old Today "Not for me", Don't show again) wins over Liked, Liked over Want to eat
 *     (rule c). Not for me always reads as Wouldn't order; Liked needs the answer to be Crave.
 *   - A source `swipe` or `feedback` signal not paired with a live row reads like the row that would have written it.
 */
import "server-only";

/** One catalog row as the reader needs it (11, AC-11-44). */
export interface CatalogVersionRow {
  readonly dish_id: string;
  readonly concept_id: string;
  readonly is_common_version: boolean;
}

export interface LegacySwipeRow {
  readonly id: string;
  readonly dish_id: string;
  readonly version_id: string | null;
  readonly action: string;
  readonly undone_at: string | null;
  readonly created_at: string;
  /** `swipe_batches.completed_at` of the row's batch; null = the batch was never applied (rule g). */
  readonly batch_completed_at: string | null;
}

/** A `feedback` row with `dish_id` from its meal log. */
export interface LegacyFeedbackRow {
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

export interface LegacySignalRow {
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

/** The shared reason chips (AC-03-34, AC-04-07). */
export type SharedChip = "too_spicy" | "too_sweet" | "has_avoided" | "other_version" | "dont_show";
export type LegacyList = "liked" | "want_to_eat" | "not_for_me";
export type LegacyTable = "swipe_actions" | "feedback" | "user_signals";

export interface LegacyRowRef {
  readonly table: LegacyTable;
  readonly id: string;
  /**
   * True on a swipe or feedback row that wrote signals: removing it undoes those signals instead (rule e). Absent or
   * false: the row has no signal and removal sets its own `undone_at`.
   */
  readonly removedThroughSignals?: boolean;
}

/** What one version's old rows read as. The star on Liked is `answer: "crave"`; no taste weight is `answer: null`. */
export interface LegacyReading {
  readonly versionId: string;
  readonly answer: "crave" | "wouldnt_order" | null;
  readonly chips: readonly SharedChip[];
  readonly list: LegacyList | null;
  readonly eatThis: boolean;
  /** Every old row the reading was read from (live signals only). */
  readonly from: readonly LegacyRowRef[];
}

export interface LegacyRemovalUpdate {
  readonly table: LegacyTable;
  readonly id: string;
  readonly column: "undone_at";
}

export interface LegacyInput {
  readonly swipeActions: readonly LegacySwipeRow[];
  readonly feedback: readonly LegacyFeedbackRow[];
  /** Live and undone signals (rule b reads the undone ones). */
  readonly signals: readonly LegacySignalRow[];
  /** Versions with a record on the shared scale (answer, chip, Eat this or list row): their old readings go (rule d). */
  readonly current: readonly { readonly version_id: string }[];
  readonly catalog: readonly CatalogVersionRow[];
}

/**
 * A null version_id is the row the user actually rated: the row's own dish id (the old `/ref` row), even when its
 * concept has a different common version, and also when that id is no longer a catalog row (AC-11-48 as revised by
 * issue 265, owner decision 2026-12-24). A non-null version_id is kept. The catalog is not consulted; the parameter
 * stays so callers keep one signature (new rows get the common version from the insert triggers, AC-12-02).
 */
export function resolveVersionId(
  row: { readonly dish_id: string; readonly version_id: string | null },
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  catalog: readonly CatalogVersionRow[],
): string {
  return row.version_id ?? row.dish_id;
}

/** Old feedback reasons and chips that read as a shared chip; every other old reason reads as no chip. */
const CHIP_OF_OLD_REASON: Readonly<Record<string, SharedChip>> = {
  too_spicy: "too_spicy",
  too_sweet: "too_sweet",
  has_avoided: "has_avoided",
  other_version: "other_version",
};
/** The scoped signal an old reason wrote (src/server/feedback/answer.ts); reasons not listed wrote none. */
const SCOPED_SIGNAL_OF_REASON: Readonly<Record<string, { kind: string; dimension: string }>> = {
  too_spicy: { kind: "too_much", dimension: "chili_heat" },
};

const LEGACY_SWIPE_ACTIONS = new Set(["nope", "curious", "want", "eat"]);
const LEGACY_RATINGS = new Set(["loved", "fine", "not_for_me"]);
const LEGACY_SIGNAL_KINDS = new Set(["positive", "neutral", "negative", "too_much", "too_little"]);

/** The signal (source, kind) a swipe action wrote when its batch was applied (src/engine/swipe/apply.ts). */
const SIGNAL_OF_SWIPE: Readonly<Record<string, { source: string; kind: string }>> = {
  nope: { source: "swipe", kind: "negative" },
  want: { source: "swipe", kind: "positive" },
  eat: { source: "card", kind: "positive" },
};
/** The main signal kind a feedback rating wrote. */
const SIGNAL_KIND_OF_RATING: Readonly<Record<string, string>> = {
  loved: "positive",
  fine: "neutral",
  not_for_me: "negative",
};

/** What one old row contributes; null when it reads as nothing. */
interface Contribution {
  readonly answer?: "crave" | "wouldnt_order";
  readonly chips?: readonly SharedChip[];
  readonly list?: LegacyList;
  readonly eatThis?: boolean;
}

interface Acc {
  latestAnswer: { readonly value: "crave" | "wouldnt_order"; readonly at: string } | null;
  readonly chips: Set<SharedChip>;
  readonly lists: Set<LegacyList>;
  eatThis: boolean;
  readonly from: LegacyRowRef[];
}

/** An old Swipe Nope (the swipe row or its negative swipe signal), AC-11-48 as revised 2026-12-25. */
const NOPE_READING: Contribution = { answer: "wouldnt_order", chips: ["dont_show"], list: "not_for_me" };

function swipeContribution(action: string): Contribution | null {
  switch (action) {
    case "nope":
      // AC-11-48 Nope row (owner decision 2026-12-25): Wouldn't order + Don't show again, on Not for me.
      return NOPE_READING;
    case "want":
      return { list: "want_to_eat" };
    case "eat":
      return { eatThis: true };
    default:
      return null; // curious
  }
}

function feedbackContribution(row: LegacyFeedbackRow, chipGone: (reason: string) => boolean): Contribution | null {
  switch (row.rating) {
    case "loved":
      return { answer: "crave", list: "liked" };
    case "not_for_me": {
      const chips = row.reasons.flatMap((r) => (CHIP_OF_OLD_REASON[r] && !chipGone(r) ? [CHIP_OF_OLD_REASON[r]] : []));
      return { answer: "wouldnt_order", chips };
    }
    default:
      return null; // fine
  }
}

function signalContribution(s: LegacySignalRow): Contribution | null {
  const tooSpicy = s.kind === "too_much" && s.dimension === "chili_heat";
  switch (s.source) {
    case "card":
      if (s.kind === "negative") return { answer: "wouldnt_order", chips: ["dont_show"], list: "not_for_me" };
      if (s.kind === "positive") return { list: "want_to_eat" };
      if (tooSpicy) return { answer: "wouldnt_order", chips: ["too_spicy"] };
      return null;
    case "swipe":
      if (s.kind === "negative") return NOPE_READING;
      if (s.kind === "positive") return { list: "want_to_eat" };
      return null;
    case "feedback":
      if (s.kind === "positive") return { answer: "crave", list: "liked" };
      if (s.kind === "negative") return { answer: "wouldnt_order" };
      if (tooSpicy) return { answer: "wouldnt_order", chips: ["too_spicy"] };
      return null;
    default:
      return null;
  }
}

const isLive = (s: LegacySignalRow) => s.undone_at === null;

/** One reading per resolved version that reads as something (AC-11-48 table and rules a to g). */
export function readLegacyAnswers(input: LegacyInput): LegacyReading[] {
  const { catalog } = input;
  const byVersion = new Map<string, Acc>();
  const acc = (versionId: string): Acc => {
    let a = byVersion.get(versionId);
    if (!a) {
      a = { latestAnswer: null, chips: new Set(), lists: new Set(), eatThis: false, from: [] };
      byVersion.set(versionId, a);
    }
    return a;
  };
  const add = (versionId: string, c: Contribution, refs: readonly LegacyRowRef[], at: string) => {
    const a = acc(versionId);
    if (c.answer && (a.latestAnswer === null || at >= a.latestAnswer.at)) a.latestAnswer = { value: c.answer, at };
    for (const chip of c.chips ?? []) a.chips.add(chip);
    if (c.list) a.lists.add(c.list);
    if (c.eatThis) a.eatThis = true;
    a.from.push(...refs);
  };
  const signalRef = (s: LegacySignalRow): LegacyRowRef => ({ table: "user_signals", id: s.id });

  // Rule a: only live old rows are read; rule g: a swipe in a batch never applied reads as nothing.
  const swipes = input.swipeActions.filter(
    (r) => r.undone_at === null && r.batch_completed_at !== null && LEGACY_SWIPE_ACTIONS.has(r.action),
  );
  const feedback = input.feedback.filter(
    (r) => r.undone_at === null && r.answer === null && r.rating !== null && LEGACY_RATINGS.has(r.rating),
  );
  // Live and undone legacy signals, each with its resolved version.
  const signals = input.signals
    .filter((s) => s.chip === null && LEGACY_SIGNAL_KINDS.has(s.kind))
    .map((s) => ({ s, v: resolveVersionId(s, catalog) }));
  const signalById = new Map(signals.map((x) => [x.s.id, x.s]));
  const paired = new Set<string>();
  const matching = (v: string, source: string, kind: string) =>
    signals.filter((x) => x.v === v && x.s.source === source && x.s.kind === kind).map((x) => x.s);

  // Rule b: a feedback row and the signals it wrote are one answer, standing only while one of them is live.
  for (const row of feedback) {
    const v = resolveVersionId(row, catalog);
    const own =
      row.signal_ids.length > 0
        ? row.signal_ids.flatMap((id) => (signalById.has(id) ? [signalById.get(id)!] : []))
        : matching(v, "feedback", SIGNAL_KIND_OF_RATING[row.rating!]);
    for (const s of own) paired.add(s.id);
    if (own.length > 0 && !own.some(isLive)) continue;
    const chipGone = (reason: string) => {
      const scoped = SCOPED_SIGNAL_OF_REASON[reason];
      if (!scoped) return false;
      const written = own.filter((s) => s.kind === scoped.kind && s.dimension === scoped.dimension);
      return written.length > 0 && !written.some(isLive);
    };
    const c = feedbackContribution(row, chipGone);
    if (!c) continue;
    const refs: LegacyRowRef[] = [
      { table: "feedback", id: row.id, removedThroughSignals: own.length > 0 },
      ...own.filter(isLive).map(signalRef),
    ];
    add(v, c, refs, row.answered_at);
  }

  // Rule b for swipes: the signal the batch applied for that version and kind (eat: the card positive).
  for (const row of swipes) {
    const c = swipeContribution(row.action);
    if (!c) continue;
    const v = resolveVersionId(row, catalog);
    const sig = SIGNAL_OF_SWIPE[row.action];
    const own = sig ? matching(v, sig.source, sig.kind) : [];
    for (const s of own) paired.add(s.id);
    if (own.length > 0 && !own.some(isLive)) continue;
    const refs: LegacyRowRef[] = [
      { table: "swipe_actions", id: row.id, removedThroughSignals: own.length > 0 },
      ...own.filter(isLive).map(signalRef),
    ];
    add(v, c, refs, row.created_at);
  }

  // Signals no live row wrote (old Today card signals, or rows the caller did not pass).
  for (const { s, v } of signals) {
    if (paired.has(s.id) || !isLive(s)) continue;
    const c = signalContribution(s);
    if (c) add(v, c, [signalRef(s)], s.created_at);
  }

  // Rule d: a record on the shared scale for the same version replaces every old reading.
  const current = new Set(input.current.map((c) => c.version_id));
  const readings: LegacyReading[] = [];
  for (const [versionId, a] of byVersion) {
    if (current.has(versionId)) continue;
    const notForMe = a.lists.has("not_for_me");
    const answer = notForMe ? "wouldnt_order" : (a.latestAnswer?.value ?? null);
    const list: LegacyList | null = notForMe
      ? "not_for_me"
      : a.lists.has("liked") && answer === "crave"
        ? "liked"
        : a.lists.has("want_to_eat")
          ? "want_to_eat"
          : null;
    const chips = answer === "wouldnt_order" ? [...a.chips] : [];
    if (answer === null && list === null && !a.eatThis) continue;
    readings.push({ versionId, answer, chips, list, eatThis: a.eatThis, from: [...a.from] });
  }
  return readings;
}

/**
 * Removing a dish read from old rows (rule e): undone_at on the reading's live signals, and on a swipe or feedback
 * row only when it wrote no signal. A row in an applied batch always wrote one, so it is never updated (AC-03-14).
 * Nothing is deleted or rewritten.
 */
export function legacyRemovalUpdates(reading: LegacyReading): LegacyRemovalUpdate[] {
  const seen = new Set<string>();
  const updates: LegacyRemovalUpdate[] = [];
  for (const { table, id, removedThroughSignals } of reading.from) {
    if (table !== "user_signals" && removedThroughSignals) continue;
    const key = `${table}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    updates.push({ table, id, column: "undone_at" });
  }
  return updates;
}
