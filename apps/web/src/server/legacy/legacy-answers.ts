/**
 * The legacy reader (issue 247; docs/features/11-data-model.md AC-11-48, AC-03-36, 04 data dependencies, AC-05-30).
 *
 * Rows written before the shared answer scale stay stored as they were: swipe `nope` / `curious` / `want` / `eat`,
 * feedback `loved` / `fine` / `not_for_me` with the old reasons, and `positive` / `negative` / `too_much` /
 * `too_little` signals, with `version_id` null. This module is the one AC-11-48 table that says what those rows mean
 * on the new scale, as a pure function over one user's rows. Nothing here writes; nothing here is imported by
 * eligibility or the engine yet (wiring it in is a separate eligibility-core change the owner merges).
 *
 * Row shapes are the database columns (snake_case), so query results can be passed in unchanged. Rows already on
 * the shared scale (a feedback `answer`, a swipe `crave`, a signal `wouldnt_order` or with a `chip`) are not legacy
 * rows and are ignored here; pass the versions they are about as `current` (rule d).
 *
 * Choices AC-11-48 leaves open, made here so the reading is deterministic:
 *   - Several old answers on one version (e.g. Loved it feedback and a later Nope): the latest one sets the answer.
 *   - Lists: Not for me (an old Today "Not for me", Don't show again) wins over Liked, Liked over Want to eat
 *     (rule c). Not for me always reads as Wouldn't order; Liked needs the answer to be Crave.
 *   - A source `card` positive signal on a version with a live swipe `eat` is that eat's signal (rule b), not Save.
 *   - A source `swipe` or `feedback` signal not linked to a live row reads like the row that would have written it.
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
}

/** What one version's old rows read as. The star on Liked is `answer: "crave"`; no taste weight is `answer: null`. */
export interface LegacyReading {
  readonly versionId: string;
  readonly answer: "crave" | "wouldnt_order" | null;
  readonly chips: readonly SharedChip[];
  readonly list: LegacyList | null;
  readonly eatThis: boolean;
  /** Every old row the reading was read from. */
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
  readonly signals: readonly LegacySignalRow[];
  /** Versions with a record on the shared scale (answer, chip, Eat this or list row): their old readings go (rule d). */
  readonly current: readonly { readonly version_id: string }[];
  readonly catalog: readonly CatalogVersionRow[];
}

/** A null version_id is the common version of the row's dish concept (AC-11-44); an unsplit dish is itself. */
export function resolveVersionId(
  row: { readonly dish_id: string; readonly version_id: string | null },
  catalog: readonly CatalogVersionRow[],
): string {
  if (row.version_id !== null) return row.version_id;
  const dish = catalog.find((c) => c.dish_id === row.dish_id);
  if (!dish) return row.dish_id;
  const common = catalog.find((c) => c.concept_id === dish.concept_id && c.is_common_version);
  return common?.dish_id ?? row.dish_id;
}

/** Old feedback reasons and chips that read as a shared chip; every other old reason reads as no chip. */
const CHIP_OF_OLD_REASON: Readonly<Record<string, SharedChip>> = {
  too_spicy: "too_spicy",
  too_sweet: "too_sweet",
  has_avoided: "has_avoided",
  other_version: "other_version",
};

const LEGACY_SWIPE_ACTIONS = new Set(["nope", "curious", "want", "eat"]);
const LEGACY_RATINGS = new Set(["loved", "fine", "not_for_me"]);
const LEGACY_SIGNAL_KINDS = new Set(["positive", "neutral", "negative", "too_much", "too_little"]);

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

function swipeContribution(action: string): Contribution | null {
  switch (action) {
    case "nope":
      return { answer: "wouldnt_order" };
    case "want":
      return { list: "want_to_eat" };
    case "eat":
      return { eatThis: true };
    default:
      return null; // curious
  }
}

function feedbackContribution(row: LegacyFeedbackRow): Contribution | null {
  switch (row.rating) {
    case "loved":
      return { answer: "crave", list: "liked" };
    case "not_for_me": {
      const chips = row.reasons.flatMap((r) => (CHIP_OF_OLD_REASON[r] ? [CHIP_OF_OLD_REASON[r]] : []));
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
      if (s.kind === "negative") return { answer: "wouldnt_order" };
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

/** One reading per resolved version that reads as something (AC-11-48 table and rules a to f). */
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
  const add = (versionId: string, c: Contribution, ref: LegacyRowRef, at: string) => {
    const a = acc(versionId);
    if (c.answer && (a.latestAnswer === null || at >= a.latestAnswer.at)) a.latestAnswer = { value: c.answer, at };
    for (const chip of c.chips ?? []) a.chips.add(chip);
    if (c.list) a.lists.add(c.list);
    if (c.eatThis) a.eatThis = true;
    a.from.push(ref);
  };

  // Rule a: only live old rows are read.
  const swipes = input.swipeActions.filter((r) => r.undone_at === null && LEGACY_SWIPE_ACTIONS.has(r.action));
  const feedback = input.feedback.filter(
    (r) => r.undone_at === null && r.answer === null && r.rating !== null && LEGACY_RATINGS.has(r.rating),
  );
  const signals = input.signals.filter(
    (s) => s.undone_at === null && s.chip === null && LEGACY_SIGNAL_KINDS.has(s.kind),
  );
  const signalById = new Map(signals.map((s) => [s.id, s]));
  const consumed = new Set<string>();

  // Rule b: a feedback row and the signals in its signal_ids are one answer.
  for (const row of feedback) {
    const c = feedbackContribution(row);
    if (!c) continue;
    const v = resolveVersionId(row, catalog);
    add(v, c, { table: "feedback", id: row.id }, row.answered_at);
    for (const id of row.signal_ids) {
      const s = signalById.get(id);
      if (!s || consumed.has(id)) continue;
      consumed.add(id);
      acc(v).from.push({ table: "user_signals", id });
    }
  }

  // Swipe rows; a live swipe eat owns the card positive signal its batch wrote for that version (rule b).
  const eatVersions = new Set<string>();
  for (const row of swipes) {
    const c = swipeContribution(row.action);
    if (!c) continue;
    const v = resolveVersionId(row, catalog);
    add(v, c, { table: "swipe_actions", id: row.id }, row.created_at);
    if (row.action === "eat") eatVersions.add(v);
  }

  for (const s of signals) {
    if (consumed.has(s.id)) continue;
    const v = resolveVersionId(s, catalog);
    const ref: LegacyRowRef = { table: "user_signals", id: s.id };
    if (s.source === "card" && s.kind === "positive" && eatVersions.has(v)) {
      acc(v).from.push(ref);
      continue;
    }
    const c = signalContribution(s);
    if (c) add(v, c, ref, s.created_at);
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

/** Removing a dish read from old rows (rule e): undone_at on each row it was read from; nothing deleted or rewritten. */
export function legacyRemovalUpdates(reading: LegacyReading): LegacyRemovalUpdate[] {
  const seen = new Set<string>();
  const updates: LegacyRemovalUpdate[] = [];
  for (const { table, id } of reading.from) {
    const key = `${table}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    updates.push({ table, id, column: "undone_at" });
  }
  return updates;
}
