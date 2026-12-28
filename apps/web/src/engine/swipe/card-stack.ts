// The swipe card stack (issue 243): the onboarding stack and later batches built by the taste model.
// Spec: docs/features/12-taste-model.md AC-12-10 (steps 0-7), AC-12-11, AC-12-12, AC-12-23 to AC-12-26;
// docs/features/03-swipe.md AC-03-02, AC-03-03, AC-03-04, AC-03-30, AC-03-32.
//
// Pure and deterministic: no I/O, no clock (the caller passes `now`), randomness only from `seed`. Every model
// constant comes from ../config/taste-constants. The dietary floor is the shared eligibility function (07) passed in
// as `isEligible`; it runs on every card of every slot through the taste filter (filterCandidate). The old
// ./batch module is untouched; the server switches over in issue 266.
//
// Coordinator defaults while the owner decides (each one is a small named piece below; see impl.md):
//   (a) a stamped dish (Eat this) stays hidden in Swipe, also after a No impression (AC-03-02 wins over AC-03-32):
//       `listedOrStamped`;
//   (b) a later batch uses the ceiling card while a ladder dimension is unchecked, else the crave check:
//       `pickCeilingOrCraveCheck`;
//   (c) when staples run out in staple mode, the rest comes from the normal stack: `stapleModeCards`;
//   (d) staple mode carries over into the next batch until the next Crave or Would order: `inStapleMode` reads the
//       stored answers and this batch's answers as one sequence;
//   (e) the numbing ladder step on the 0 / 1 / 2 numbing column is one level: `NUMBING_LADDER_STEP`.
import { roundDim, SLOT_NAMES, TASTE_CONSTANTS as K } from "../config/taste-constants";
import {
  createProfile,
  filterCandidate,
  isBitterLed,
  isHomeDish,
  liveTasteEvents,
  pEaten,
  replay,
  withVersionChoices,
  type Answer,
  type PopularityRow,
  type TasteDish,
  type TasteEvent,
  type TasteProfile,
} from "../taste";
import type { FlavourDimension } from "../types";

/** The slot a card fills (03 `stack_slot`; `crave_check` is a coordinator default name, not yet in 03). */
export type StackSlot = "easy_yes" | "coverage" | "twin" | "ceiling" | "crave_check" | "surprise";

/** What the card stack reads from one catalog version row (structural: any row with these fields works). */
export interface StackRow extends TasteDish, PopularityRow {
  readonly meal_eligible: boolean;
  /** The delivered common version (AC-11-44): kept as data, not read for the shown version (AC-11-53). */
  readonly is_common_version: boolean;
  /** The version the concept shows without a version_choice (AC-12-24, AC-11-53). */
  readonly shown_common_version: boolean;
  /** Acquired-taste flag (AC-03-03). */
  readonly gated: boolean;
  /** Layer-3 numbing column, 0 / 1 / 2 (11); read for ladder card picking only (AC-12-10 step 4). */
  readonly numbing: number;
  // coverage vocabularies (AC-12-10 step 2)
  readonly pattern: string;
  readonly carrier: string;
  readonly main_ingredient: string;
  readonly flavour_sources: Readonly<Record<string, number>>;
}

export interface BuildBatchInput {
  readonly kind: "onboarding" | "batch";
  readonly seed: string;
  /** ISO time; the No impression cooldown counts UTC calendar days up to it. */
  readonly now: string;
  /** The user's home countries, in order (AC-12-01). */
  readonly homes: readonly string[];
  /** Stored events, oldest first; the profile is their replay (AC-12-08). */
  readonly events: readonly { readonly at: string; readonly event: TasteEvent }[];
  /** The full catalog, not only the pool (twins of excluded dishes are looked up here, AC-12-05). */
  readonly catalog: ReadonlyMap<string, StackRow>;
  /** The shared server-side eligibility function (07). */
  readonly isEligible: (row: StackRow) => boolean;
  /**
   * The user's stored version choices, concept id -> version id (`user_version_choices`, AC-11-54, AC-12-24); they
   * override the replayed profile's version_choice. The caller passes only choices whose version passes the rules.
   */
  readonly versionChoices?: Readonly<Record<string, string>>;
  /** This batch's answers so far (not yet applied to the profile). */
  readonly inBatch?: readonly { readonly version_id: string; readonly answer: Answer }[];
}

export interface StackCard {
  readonly version_id: string;
  readonly slot: StackSlot;
}

export interface CardStack {
  /** The rest of the batch after `inBatch`, in showing order. */
  readonly cards: readonly StackCard[];
  /** True when no dish passes the filters: the out-of-cards state shows (AC-03-20). */
  readonly outOfCards: boolean;
}

// ---- Units and scales (not model constants: not in the feature 12 table, they tune nothing) ----

const DAY_MS = 86_400_000;
/** A coverage value is covered after this many answered dishes (AC-12-10 step 2 text). */
const COVERED_AFTER = 2;
/** Top of the 0-1 dim scale. */
const DIM_SCALE_TOP = 1;
/** Top of the 0 / 1 / 2 numbing column (11). */
const NUMBING_TOP = 2;
/** Default (e): the numbing ladder steps one level on the 0 / 1 / 2 column. */
const NUMBING_LADDER_STEP = 1;
/** Search steps for the no-two-in-a-row order before falling back to a best-effort order. */
const ARRANGE_BUDGET = 20_000;

// ---- Seeded randomness ----

/** FNV-1a string hash feeding mulberry32, so a seed string always gives the same sequence. */
function rng(seed: string): () => number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(xs: readonly T[], rand: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

// ---- What the stored events say ----

interface EventFacts {
  /** Concepts with a Want to eat save or an Eat this stamp (AC-03-02: in a list or stamped). */
  readonly listedOrStamped: ReadonlySet<string>;
  /** Concept -> No impression answers (event index, UTC day). */
  readonly noImpressions: ReadonlyMap<string, readonly { readonly index: number; readonly day: number }[]>;
  /** Concept -> index of the latest eaten sign that is not an answer (cooked or Eat this). */
  readonly lastEatenSign: ReadonlyMap<string, number>;
  /** Dims that have a Too much reason chip on a live answer (AC-12-10 step 4: checked; AC-12-08: a replaced answer's
   * chips are gone). */
  readonly chipDims: ReadonlySet<FlavourDimension>;
}

const utcDay = (iso: string): number => Math.floor(Date.parse(iso) / DAY_MS);

function readEvents(input: BuildBatchInput): EventFacts {
  const listedOrStamped = new Set<string>();
  const noImpressions = new Map<string, { index: number; day: number }[]>();
  const lastEatenSign = new Map<string, number>();
  const chipDims = new Set<FlavourDimension>();
  input.events.forEach(({ at, event }, index) => {
    const row = input.catalog.get(event.version_id);
    if (!row) return;
    const concept = row.concept_id;
    if (event.kind === "saved" || event.kind === "eat_this") listedOrStamped.add(concept);
    if (event.kind === "eat_this" || event.kind === "cooked") lastEatenSign.set(concept, index);
    const ni =
      (event.kind === "answer" && event.answer === "no_impression") ||
      (event.kind === "list_move" && event.to === "no_impression");
    if (ni) noImpressions.set(concept, [...(noImpressions.get(concept) ?? []), { index, day: utcDay(at) }]);
  });
  const live = liveTasteEvents(
    input.events.map((e) => e.event),
    input.catalog,
  );
  for (const event of live) {
    if (event.kind !== "answer") continue;
    for (const c of event.chips ?? []) if (c.kind === "too_much") chipDims.add(c.dim);
  }
  return { listedOrStamped, noImpressions, lastEatenSign, chipDims };
}

/**
 * True while a No impression dish stays out (AC-03-32, AC-12-10 step 0): after more than NO_IMPRESSION_MAX_REASKS
 * re-asks it never returns; otherwise it returns on the day its cooldown ends, or earlier after an eaten sign.
 */
function inCooldown(concept: string, facts: EventFacts, today: number): boolean {
  const nis = facts.noImpressions.get(concept);
  if (!nis || nis.length === 0) return false;
  if (nis.length > K.NO_IMPRESSION_MAX_REASKS) return true;
  const last = nis[nis.length - 1];
  if ((facts.lastEatenSign.get(concept) ?? -1) > last.index) return false;
  return today - last.day < K.NO_IMPRESSION_COOLDOWN_DAYS;
}

/** The answers in order: stored ones (a favourite is a Crave), then this batch's. */
function answerSequence(input: BuildBatchInput): Answer[] {
  const stored = input.events.flatMap(({ event }): Answer[] => {
    if (event.kind === "favourite") return ["crave"];
    if (event.kind === "answer") return [event.answer];
    return [];
  });
  return [...stored, ...(input.inBatch ?? []).map((b) => b.answer)];
}

/**
 * Step 7 (AC-12-10, AC-03-32): after NOIMP_STREAK No impressions in a row the stack switches to home staples until
 * the next Crave or Would order. A Wouldn't order breaks the streak count but does not end the mode. Default (d):
 * the mode carries over from earlier batches, since stored and in-batch answers are read as one sequence.
 */
function inStapleMode(answers: readonly Answer[]): boolean {
  let run = 0;
  let on = false;
  for (const a of answers) {
    if (a === "no_impression") {
      run += 1;
      if (run >= K.NOIMP_STREAK) on = true;
    } else {
      run = 0;
      if (a === "crave" || a === "would_order") on = false;
    }
  }
  return on;
}

// ---- Step 0 and step 1: the pool ----

interface Candidate {
  readonly row: StackRow;
  readonly p: number;
  /** Seeded position; the last tie-break everywhere. */
  readonly order: number;
}

interface Pool {
  /** Passing step 0 and the familiarity gate of this kind. */
  readonly main: readonly Candidate[];
  /** Later batches: passing step 0, under P_GATE_BATCH but at least SURPRISE_P_MIN (AC-12-11). */
  readonly surprise: readonly Candidate[];
}

/**
 * The version a concept shows (AC-12-24): the user's version_choice when it is a row of the concept, else the
 * concept's shown_common_version row (AC-11-53), never a row picked by the delivered is_common_version.
 */
function shownVersions(catalog: ReadonlyMap<string, StackRow>, p: TasteProfile): StackRow[] {
  const byConcept = new Map<string, StackRow>();
  const rows = [...catalog.values()].sort((a, b) => (a.version_id < b.version_id ? -1 : a.version_id > b.version_id ? 1 : 0));
  for (const row of rows) {
    const choice = p.version_choice[row.concept_id];
    const chosen = choice !== undefined && catalog.get(choice)?.concept_id === row.concept_id ? row.version_id === choice : row.shown_common_version;
    if (chosen && !byConcept.has(row.concept_id)) byConcept.set(row.concept_id, row);
  }
  return [...byConcept.values()];
}

/** Crave and Would order answers in total (AC-03-03; a favourite counts as Crave, a save does not). */
function lovedCount(p: TasteProfile): number {
  return Object.values(p.answers).filter((v) => v === K.V_CRAVE || v === K.V_LIKE).length;
}

function buildPool(input: BuildBatchInput, p: TasteProfile, facts: EventFacts, rand: () => number): Pool {
  const { catalog } = input;
  const conceptOf = (id: string): string | undefined => catalog.get(id)?.concept_id;
  // Answered = a live Crave, Would order or Wouldn't order on any version of the concept (AC-12-25).
  const answered = new Set(Object.keys(p.answers).flatMap((id) => conceptOf(id) ?? []));
  // This batch's answered cards stay in the pool: the batch is composed from the stored events alone, so a re-call
  // with `inBatch` composes the same batch and continues it (buildBatch).
  const today = utcDay(input.now);
  const locked = lovedCount(p) < K.GATED_UNLOCK;
  const ctx = {
    catalog,
    // Every row filterCandidate sees comes from input.catalog, so it is a StackRow.
    isEligible: (d: TasteDish) => input.isEligible(d as StackRow),
    surface: "swipe" as const,
  };
  const gate = input.kind === "onboarding" ? K.P_GATE_ONBOARDING : K.P_GATE_BATCH;

  const main: Omit<Candidate, "order">[] = [];
  const surprise: Omit<Candidate, "order">[] = [];
  for (const row of shownVersions(catalog, p)) {
    const c = row.concept_id;
    if (!row.meal_eligible) continue;
    if (answered.has(c) || facts.listedOrStamped.has(c)) continue;
    if (inCooldown(c, facts, today)) continue;
    // Dietary floor (07, via isEligible), avoid ingredients, ceilings, excluded and their twins (AC-12-12).
    if (!filterCandidate(row, p, ctx).keep) continue;
    if (locked && (row.gated || isBitterLed(row))) continue; // AC-03-03, AC-12-15
    const pe = pEaten(row, p);
    if (pe >= gate) main.push({ row, p: pe });
    else if (input.kind === "batch" && pe >= K.SURPRISE_P_MIN) surprise.push({ row, p: pe });
  }
  const withOrder = (xs: Omit<Candidate, "order">[]): Candidate[] => shuffle(xs, rand).map((x, order) => ({ ...x, order }));
  return { main: withOrder(main), surprise: withOrder(surprise) };
}

// ---- Slot helpers ----

/** Number of layer-3 slots on which two rows differ; a twin differs in exactly one (AC-12-10 step 3). */
function slotDifferences(a: TasteDish, b: TasteDish): number {
  return SLOT_NAMES.filter((s) => a.slots[s] !== b.slots[s]).length;
}

const isTwinOf = (x: TasteDish, anchors: readonly TasteDish[]): boolean => anchors.some((a) => slotDifferences(x, a) === 1);

function rowsOf(ids: readonly string[], catalog: ReadonlyMap<string, StackRow>): StackRow[] {
  return ids.flatMap((id) => catalog.get(id) ?? []);
}

/** Crave anchors (a favourite counts as Crave). */
function craveAnchors(p: TasteProfile, catalog: ReadonlyMap<string, StackRow>): StackRow[] {
  return rowsOf(
    Object.keys(p.answers).filter((id) => p.answers[id] === K.V_CRAVE),
    catalog,
  );
}

/** The dish of the latest event that left it a live Crave or Wouldn't order (AC-12-11, later-batch twin). */
function latestCraveOrNo(input: BuildBatchInput, p: TasteProfile): StackRow | null {
  for (let i = input.events.length - 1; i >= 0; i -= 1) {
    const e = input.events[i].event;
    if (e.kind !== "answer" && e.kind !== "favourite" && e.kind !== "list_move") continue;
    const v = p.answers[e.version_id];
    if (v === K.V_CRAVE || v === K.V_NO) return input.catalog.get(e.version_id) ?? null;
  }
  return null;
}

/** Coverage values of a row (AC-12-10 step 2): pattern, carrier, main ingredient and flavour sources. */
function coverageValues(r: StackRow): string[] {
  return [
    `pattern:${r.pattern}`,
    `carrier:${r.carrier}`,
    `main:${r.main_ingredient}`,
    ...Object.entries(r.flavour_sources)
      .filter(([, w]) => w > 0)
      .map(([s]) => `source:${s}`),
  ];
}

// ---- Step 4: the ceiling ladder ----

interface Rung {
  readonly name: "heat" | "numbing" | "funk" | "sour" | "sweet";
  /** The ceiling dims behind the rung (none for numbing: its limit is a 07 rule, not a learned ceiling). */
  readonly dims: readonly FlavourDimension[];
  readonly value: (r: StackRow) => number;
  readonly step: number;
  readonly top: number;
}

/** AC-12-10 step 4: heat, numbing (layer-3 column), funk, sour (the higher of the two), sweet. */
const LADDER: readonly Rung[] = [
  { name: "heat", dims: ["chili_heat"], value: (r) => r.dims.chili_heat, step: K.LADDER_STEP, top: DIM_SCALE_TOP },
  { name: "numbing", dims: [], value: (r) => r.numbing, step: NUMBING_LADDER_STEP, top: NUMBING_TOP },
  { name: "funk", dims: ["funky_ferment"], value: (r) => r.dims.funky_ferment, step: K.LADDER_STEP, top: DIM_SCALE_TOP },
  {
    name: "sour",
    dims: ["sour_citrus", "sour_ferment"],
    value: (r) => Math.max(r.dims.sour_citrus, r.dims.sour_ferment),
    step: K.LADDER_STEP,
    top: DIM_SCALE_TOP,
  },
  { name: "sweet", dims: ["sweet"], value: (r) => r.dims.sweet, step: K.LADDER_STEP, top: DIM_SCALE_TOP },
];

interface LadderTarget {
  readonly rung: Rung;
  /** The highest value answered on the rung; a ceiling card must sit above it. */
  readonly highest: number;
  readonly target: number;
}

/**
 * The rungs not yet checked, in ladder order, each with its target value (one step above the highest value answered
 * on a live answer). A rung is checked when the user has a ceiling on it (set by a chip; a loved dish above it only
 * lifts it), a Too much chip on a live answer for it, or its target is above the top of the scale. Numbing has no
 * learned ceiling: it is checked at the top level, or after a Wouldn't order on a dish more numbing than every loved
 * dish. A rung with no passing dish above its highest value is skipped when the card is picked (Composer.ceiling).
 */
function ladderTargets(p: TasteProfile, catalog: ReadonlyMap<string, StackRow>, facts: EventFacts): LadderTarget[] {
  const answered = rowsOf(Object.keys(p.answers), catalog);
  const loved = answered.filter((r) => p.answers[r.version_id] !== K.V_NO);
  const turnedDown = answered.filter((r) => p.answers[r.version_id] === K.V_NO);
  const out: LadderTarget[] = [];
  for (const rung of LADDER) {
    const highest = Math.max(0, ...answered.map(rung.value));
    const target = roundDim(highest + rung.step);
    if (target > rung.top) continue;
    if (rung.dims.some((k) => p.ceilings[k] !== undefined || facts.chipDims.has(k))) continue;
    if (rung.name === "numbing") {
      const lovedTop = Math.max(0, ...loved.map(rung.value));
      if (turnedDown.some((r) => rung.value(r) > lovedTop)) continue;
    }
    out.push({ rung, highest, target });
  }
  return out;
}

// ---- Composition ----

interface Pick {
  readonly c: Candidate;
  readonly slot: StackSlot;
}

type Key = readonly number[];

function best(cands: readonly Candidate[], key: (c: Candidate) => Key): Candidate | null {
  let out: Candidate | null = null;
  let outKey: Key = [];
  for (const c of cands) {
    const k = [...key(c), c.order];
    let less = out === null;
    for (let i = 0; !less && i < k.length; i += 1) {
      if (k[i] !== outKey[i]) {
        less = k[i] < outKey[i];
        break;
      }
    }
    if (less) {
      out = c;
      outKey = k;
    }
  }
  return out;
}

interface ComposeContext {
  readonly input: BuildBatchInput;
  readonly p: TasteProfile;
  readonly pool: Pool;
  readonly facts: EventFacts;
}

class Composer {
  readonly picks: Pick[] = [];
  private readonly used = new Set<string>();
  private readonly blocked = new Set<string>();
  /** While set, only candidates it accepts are open (a replacement that fits the order rule, `replacement`). */
  private only: ((c: Candidate) => boolean) | null = null;
  private readonly countryUse = new Map<string, number>();
  private readonly covered = new Map<string, number>();
  private readonly valueShare = new Map<string, number>();
  private homeCards = 0;

  constructor(private readonly x: ComposeContext) {
    for (const r of rowsOf(Object.keys(x.p.answers), x.input.catalog)) this.count(r);
    const n = x.pool.main.length;
    for (const c of x.pool.main) {
      for (const v of coverageValues(c.row)) this.valueShare.set(v, (this.valueShare.get(v) ?? 0) + 1 / n);
    }
  }

  private count(r: StackRow): void {
    for (const v of coverageValues(r)) this.covered.set(v, (this.covered.get(v) ?? 0) + 1);
  }

  /** A home dish (AC-12-09): it has a home score, so a China-region row with no pop_home_CN is not one. */
  isHome(r: StackRow): boolean {
    return isHomeDish(r, this.x.input.homes);
  }

  /** Concepts already shown in this batch outside the composition (a replacement never repeats them). */
  block(concept: string): void {
    this.blocked.add(concept);
  }

  /**
   * A card already in the stored batch (drawReplacement): it is never drawn again, and it counts toward the country
   * use, the coverage and HOME_CARD_MAX as a pick of this composition would.
   */
  account(r: StackRow): void {
    this.blocked.add(r.concept_id);
    this.used.add(r.version_id);
    this.countryUse.set(r.country, (this.countryUse.get(r.country) ?? 0) + 1);
    if (this.isHome(r)) this.homeCards += 1;
    this.count(r);
  }

  /** Main-pool candidates not yet picked; in onboarding, no more home cards than HOME_CARD_MAX (AC-12-11). */
  open(): Candidate[] {
    const capHome = this.x.input.kind === "onboarding" && this.homeCards >= K.HOME_CARD_MAX;
    return this.x.pool.main.filter(
      (c) =>
        !this.used.has(c.row.version_id) &&
        !this.blocked.has(c.row.concept_id) &&
        !(capHome && this.isHome(c.row)) &&
        (this.only === null || this.only(c)),
    );
  }


  /**
   * One replacement card for an onboarding No impression (AC-12-11): the slot of the card it replaces, so the
   * answered cards keep the 1 / 6 / 2 / 1 mix; coverage when that slot has nothing left. Returns the new pick.
   */
  replacement(slot: StackSlot, wasHome: boolean, fits: (c: Candidate) => boolean): Pick | null {
    const before = this.picks.length;
    const sameSlot = (): boolean =>
      slot === "easy_yes"
        ? this.easyYes()
        : slot === "twin"
          ? this.twinOf(craveAnchors(this.x.p, this.x.input.catalog), "twin")
          : slot === "ceiling"
            ? this.ceiling()
            : this.coverage(!wasHome);
    // The same slot that keeps the order rule, then the same slot anywhere, then coverage the same two ways.
    const tries = [sameSlot, sameSlot, () => this.coverage(false), () => this.coverage(false)];
    let ok = false;
    for (let i = 0; !ok && i < tries.length; i += 1) {
      this.only = i % 2 === 0 ? fits : null;
      ok = tries[i]();
    }
    this.only = null;
    return ok && this.picks.length > before ? this.picks[this.picks.length - 1] : null;
  }

  private use(c: Candidate): number {
    return this.countryUse.get(c.row.country) ?? 0;
  }

  add(c: Candidate | null, slot: StackSlot): boolean {
    if (!c) return false;
    this.picks.push({ c, slot });
    this.used.add(c.row.version_id);
    this.countryUse.set(c.row.country, this.use(c) + 1);
    if (this.isHome(c.row)) this.homeCards += 1;
    this.count(c.row);
    return true;
  }

  /** Step 5 (AC-12-26): a staple, a home dish with P >= STAPLE_P (any country for a user with no home). */
  isStaple(c: Candidate): boolean {
    const homeOk = this.x.input.homes.length === 0 || this.isHome(c.row);
    return homeOk && c.p >= K.STAPLE_P;
  }

  easyYes(): boolean {
    return this.add(
      best(
        this.open().filter((c) => this.isStaple(c)),
        () => [],
      ),
      "easy_yes",
    );
  }

  twinOf(anchors: readonly StackRow[], slot: "twin" | "crave_check"): boolean {
    if (anchors.length === 0) return false;
    const cands = this.open().filter((c) => isTwinOf(c.row, anchors));
    return this.add(
      best(cands, (c) => [this.use(c)]),
      slot,
    );
  }

  /**
   * Step 4 (AC-12-10): on the first unchecked rung that has a passing dish above the highest value answered, the
   * dish nearest the target. A dish at or below the highest value never fills the slot; no such dish on any rung
   * means no ceiling card.
   */
  ceiling(): boolean {
    for (const t of ladderTargets(this.x.p, this.x.input.catalog, this.x.facts)) {
      const above = this.open().filter((c) => t.rung.value(c.row) > t.highest);
      if (above.length === 0) continue;
      return this.add(
        best(above, (c) => [roundDim(Math.abs(t.rung.value(c.row) - t.target)), this.use(c)]),
        "ceiling",
      );
    }
    return false;
  }

  /** Default (b): the ceiling card while a ladder dim is unchecked, else a crave check (a twin of a Crave anchor). */
  pickCeilingOrCraveCheck(): boolean {
    return this.ceiling() || this.twinOf(craveAnchors(this.x.p, this.x.input.catalog), "crave_check");
  }

  private gain(r: StackRow): number {
    let g = 0;
    for (const v of coverageValues(r)) {
      if ((this.covered.get(v) ?? 0) < COVERED_AFTER) g += this.valueShare.get(v) ?? 0;
    }
    return g;
  }

  /**
   * Step 2 (AC-12-10): greedily the dish covering the most uncovered values, weighted by how common each value is
   * among reachable dishes; a dish that covers nothing new comes last; ties go to the least-used country (so the
   * order rule can be kept). `nonHomeOnly` serves NONHOME_COVERAGE_MIN (AC-12-11).
   */
  coverage(nonHomeOnly: boolean): boolean {
    let cands = this.open();
    if (nonHomeOnly && cands.some((c) => !this.isHome(c.row))) cands = cands.filter((c) => !this.isHome(c.row));
    return this.add(
      best(cands, (c) => {
        const g = this.gain(c.row);
        return [g > 0 ? 0 : 1, -g, this.use(c)];
      }),
      "coverage",
    );
  }

  /** AC-12-11: the surprise, from under the batch gate (down to SURPRISE_P_MIN), else the least familiar dish. */
  surprise(): boolean {
    const low = this.x.pool.surprise.filter((c) => !this.used.has(c.row.version_id));
    if (low.length > 0) return this.add(best(low, () => []), "surprise");
    return this.add(
      best(this.open(), (c) => [c.p]),
      "surprise",
    );
  }

  nonHomeCoverage(): number {
    return this.picks.filter((k) => k.slot === "coverage" && !this.isHome(k.c.row)).length;
  }
}

/** Onboarding (AC-12-11): 1 easy yes, 2 twins, 1 ceiling, then coverage for the rest (6). */
function composeOnboarding(x: ComposeContext, total: number): Composer {
  const k = new Composer(x);
  const twins = craveAnchors(x.p, x.input.catalog);
  const coverageNeeded = (): number => total - k.picks.length;
  const fallback = (): boolean => k.coverage(false);
  if (!k.easyYes()) fallback();
  for (let i = 0; i < 2; i += 1) if (!k.twinOf(twins, "twin")) fallback();
  if (!k.ceiling()) fallback();
  while (k.picks.length < total) {
    const nonHomeOnly = coverageNeeded() <= K.NONHOME_COVERAGE_MIN - k.nonHomeCoverage();
    if (!k.coverage(nonHomeOnly)) break;
  }
  return k;
}

/**
 * Later batch (AC-12-11): 1 twin of the latest Crave or Wouldn't order, 1 ceiling or crave check, 2 coverage,
 * 1 surprise. An empty twin slot, and an empty ceiling or crave-check slot, are filled from coverage (step 2,
 * greedy by gain), never with a second ceiling or crave-check card. The batch holds SWIPE_BATCH_SIZE cards while
 * enough passing unseen dishes exist; fewer only when the pool runs out (AC-03-04). Every card, fill cards
 * included, comes from the filtered and gated pool.
 */
function composeBatch(x: ComposeContext): Composer {
  const k = new Composer(x);
  const latest = latestCraveOrNo(x.input, x.p);
  const twinOk = k.twinOf(latest ? [latest] : [], "twin");
  const ceilingOk = k.pickCeilingOrCraveCheck();
  k.coverage(false);
  k.coverage(false);
  if (!twinOk) k.coverage(false);
  if (!ceilingOk) k.coverage(false);
  k.surprise();
  // Any slot still empty (no surprise, a short coverage pick) is topped up from coverage until the pool runs out.
  while (k.picks.length < K.SWIPE_BATCH_SIZE) {
    if (!k.coverage(false)) break;
  }
  return k;
}

// ---- Step 6: order ----

function canFollow(a: StackRow, b: StackRow, checkCountry: boolean): boolean {
  return a.family !== b.family && (!checkCountry || a.country !== b.country);
}

/**
 * Step 6 (AC-12-10, AC-12-23): the easy yes first, then never two of the same family or country in a row. A search
 * finds such an order when one exists; otherwise (a short pool) the best-effort order keeps every card. `after` is
 * the card shown just before the first one (the last answer of this batch), when there is one.
 */
function arrange(picks: readonly Pick[], checkCountry: boolean, after: StackRow | null = null): Pick[] {
  const lead = picks.find((k) => k.slot === "easy_yes");
  const rest = picks.filter((k) => k !== lead).sort((a, b) => a.c.order - b.c.order);
  const out: Pick[] = lead ? [lead] : [];
  const taken = rest.map(() => false);
  let budget = ARRANGE_BUDGET;
  const search = (): boolean => {
    if (out.length === picks.length) return true;
    if ((budget -= 1) < 0) return false;
    const prev = out.length > 0 ? out[out.length - 1].c.row : after;
    for (let i = 0; i < rest.length; i += 1) {
      if (taken[i] || (prev && !canFollow(prev, rest[i].c.row, checkCountry))) continue;
      taken[i] = true;
      out.push(rest[i]);
      if (search()) return true;
      out.pop();
      taken[i] = false;
    }
    return false;
  };
  if (search()) return out;

  const greedy: Pick[] = lead ? [lead] : [];
  const left = [...rest];
  while (left.length > 0) {
    const prev = greedy.length > 0 ? greedy[greedy.length - 1].c.row : after;
    const i = Math.max(0, prev ? left.findIndex((k) => canFollow(prev, k.c.row, checkCountry)) : 0);
    greedy.push(left.splice(i, 1)[0]);
  }
  return greedy;
}

/** True when no card in `seq` has the family or country of the card before it (`after` before the first). */
function keepsOrder(seq: readonly Pick[], after: StackRow | null): boolean {
  return seq.every((k, i) => {
    const prev = i > 0 ? seq[i - 1].c.row : after;
    return !prev || canFollow(prev, k.c.row, true);
  });
}

// ---- Step 7: staple mode ----

/**
 * The staple-mode cards (AC-12-10 step 7, AC-12-26): home staples first (same country may follow itself), then
 * default (c): when staples run out, the rest from the normal stack. The family rule (step 6) holds across the whole
 * sequence, counted from the last answered card: no card follows a card of its family. When every staple left shares
 * the family of the card just shown, a normal-stack card goes in between; a normal card that cannot be placed is left
 * out (a short batch rather than two of one family in a row). Null when no eligible home staple is left: the caller
 * then builds a normal batch (owner answer 2026-12-25, issue 266).
 */
function stapleModeCards(
  x: ComposeContext,
  normal: readonly Pick[],
  remaining: number,
  shown: ReadonlySet<string>,
  last: StackRow | null,
): Pick[] | null {
  const probe = new Composer(x);
  const staples = x.pool.main
    .filter((c) => probe.isStaple(c) && !shown.has(c.row.concept_id))
    .sort((a, b) => a.order - b.order)
    .slice(0, remaining)
    .map((c): Pick => ({ c, slot: "easy_yes" }));
  // No eligible home staple: a normal batch, never an empty one, with no hint or message (owner answer, 2026-12-25).
  if (staples.length === 0) return null;
  const stapleIds = new Set(staples.map((k) => k.c.row.version_id));
  const left = normal.filter((k) => !stapleIds.has(k.c.row.version_id));
  const out: Pick[] = [];
  while (out.length < remaining && (staples.length > 0 || left.length > 0)) {
    const prevPick = out[out.length - 1];
    const prev = prevPick ? prevPick.c.row : last;
    // A staple first: only the family is checked (step 7 lifts the country part). Among the staples that fit, the
    // one whose family has the most staples left, so fewer normal cards are needed between them.
    const familyLeft = (f: string): number => staples.filter((k) => k.c.row.family === f).length;
    let si = -1;
    staples.forEach((k, i) => {
      if (prev && !canFollow(prev, k.c.row, false)) return;
      if (si < 0 || familyLeft(k.c.row.family) > familyLeft(staples[si].c.row.family)) si = i;
    });
    if (si >= 0) {
      out.push(staples.splice(si, 1)[0]);
      continue;
    }
    // No staple fits (every one left shares the family of the card just shown, or none is left): a normal-stack
    // card goes in between (coordinator default 2026-12-24); the staples wait for the next slot, never dropped.
    // Country spacing is lifted only between staples (step 7); a normal-stack card keeps it after a normal card.
    const checkCountry = prevPick !== undefined && !stapleIds.has(prevPick.c.row.version_id);
    const i = prev ? left.findIndex((k) => canFollow(prev, k.c.row, checkCountry)) : 0;
    if (i < 0) break;
    out.push(left.splice(i, 1)[0]);
  }
  return out;
}

// ---- Continuing a batch (inBatch) ----

/**
 * The cards still to come after this batch's answers (AC-12-11, AC-03-32). The batch is composed from the stored
 * events alone, so every call composes the same batch; the answers are then walked in order: each answered card
 * leaves the queue, and in onboarding a No impression (while ONBOARDING_REPLACEMENTS_MAX allows) draws one
 * replacement of the same slot, placed at the first point of the queue where the order rule holds. So a re-call
 * keeps the cards still to come, and the answered cards keep the AC-12-11 mix.
 */
function continueBatch(x: ComposeContext, k: Composer, queue: Pick[]): Pick[] {
  const { input } = x;
  const inBatch = input.inBatch ?? [];
  const conceptOf = (id: string): string | undefined => input.catalog.get(id)?.concept_id;
  let replacementsLeft: number = K.ONBOARDING_REPLACEMENTS_MAX;
  for (const b of inBatch) {
    const concept = conceptOf(b.version_id);
    // Only the answers so far are blocked, so a replacement never depends on a later answer (a re-call draws the
    // same replacement again).
    if (concept !== undefined) k.block(concept);
    const at = queue.findIndex((q) => q.c.row.concept_id === concept);
    const answered = at >= 0 ? queue.splice(at, 1)[0] : null;
    if (input.kind !== "onboarding" || b.answer !== "no_impression" || replacementsLeft === 0) continue;
    replacementsLeft -= 1;
    const prevRow = input.catalog.get(b.version_id) ?? null;
    // The first point of the queue where `row` keeps the order rule (step 6), or -1.
    const fitAt = (row: StackRow): number => {
      for (let i = 0; i <= queue.length; i += 1) {
        const before = i === 0 ? prevRow : queue[i - 1].c.row;
        const after = i < queue.length ? queue[i].c.row : null;
        if ((!before || canFollow(before, row, true)) && (!after || canFollow(row, after, true))) return i;
      }
      return -1;
    };
    const slot = answered?.slot ?? "coverage";
    const wasHome = answered ? k.isHome(answered.c.row) : false;
    // A replacement that fits the order rule first; only when none fits, the best one at the end (short pool).
    const rep = k.replacement(slot, wasHome, (c) => fitAt(c.row) >= 0);
    if (!rep) continue;
    const pos = fitAt(rep.c.row);
    queue.splice(pos >= 0 ? pos : queue.length, 0, rep);
  }
  return queue;
}

// ---- One replacement for a stored onboarding batch ----

/**
 * The replacement card for a No impression in a stored onboarding batch (AC-01-24, AC-12-11): one dish drawn by the
 * onboarding composer from the same filtered and gated pool (so it passes `isEligible`), never a concept already in
 * `batch`, with the batch's cards counted toward HOME_CARD_MAX; a non-home card is replaced by a non-home card
 * (NONHOME_COVERAGE_MIN). The caller appends it and keeps the ONBOARDING_REPLACEMENTS_MAX count (the stored batch is
 * the record of how many were drawn). Null when nothing is left, or for a later batch (no replacements, AC-03-30).
 */
export function drawReplacement(input: BuildBatchInput, batch: readonly string[], replaced: string): StackCard | null {
  if (input.kind !== "onboarding") return null;
  const p = withVersionChoices(
    replay(createProfile({ home_countries: input.homes }), input.events.map((e) => e.event), input.catalog),
    input.versionChoices,
  );
  const facts = readEvents(input);
  const pool = buildPool(input, p, facts, rng(input.seed));
  const k = new Composer({ input, p, pool, facts });
  for (const id of batch) {
    const row = input.catalog.get(id);
    if (row) k.account(row);
  }
  const was = input.catalog.get(replaced);
  const rep = k.replacement("coverage", was ? k.isHome(was) : false, () => true);
  return rep ? { version_id: rep.c.row.version_id, slot: rep.slot } : null;
}

// ---- Entry point ----

/**
 * The rest of an onboarding stack or a later batch (AC-12-10, AC-12-11). In onboarding a No impression draws a
 * replacement (at most ONBOARDING_REPLACEMENTS_MAX); in a later batch it counts as one of the SWIPE_BATCH_SIZE cards.
 * A re-call with more `inBatch` answers continues the same batch (continueBatch): the cards still to come stay.
 */
export function buildBatch(input: BuildBatchInput): CardStack {
  const inBatch = input.inBatch ?? [];
  const p = withVersionChoices(
    replay(createProfile({ home_countries: input.homes }), input.events.map((e) => e.event), input.catalog),
    input.versionChoices,
  );
  const facts = readEvents(input);
  const pool = buildPool(input, p, facts, rng(input.seed));
  const x: ComposeContext = { input, p, pool, facts };

  const noImpressions = inBatch.filter((b) => b.answer === "no_impression").length;
  const total =
    input.kind === "onboarding"
      ? K.ONBOARDING_CARDS + Math.min(noImpressions, K.ONBOARDING_REPLACEMENTS_MAX)
      : K.SWIPE_BATCH_SIZE;
  const remaining = Math.max(0, total - inBatch.length);

  const composer = input.kind === "onboarding" ? composeOnboarding(x, K.ONBOARDING_CARDS) : composeBatch(x);
  const queue = continueBatch(x, composer, arrange(composer.picks, true));
  // Answers on cards that were not in this batch's queue leave it longer than the batch has room for: the rest is
  // its tail. A short pool keeps every card it has.
  const tail = queue.slice(Math.max(0, queue.length - remaining));
  const shown = new Set(inBatch.flatMap((b) => input.catalog.get(b.version_id)?.concept_id ?? []));
  const lastAnswered = inBatch.length > 0 ? (input.catalog.get(inBatch[inBatch.length - 1].version_id) ?? null) : null;
  // Answers taken from the middle of the queue (not the card shown next) can leave two of a family or country side
  // by side; then the rest is ordered again (step 6), when that order keeps the rule.
  let normal = tail;
  if (!keepsOrder(tail, lastAnswered)) {
    const again = arrange(tail, true, lastAnswered);
    if (keepsOrder(again, lastAnswered)) normal = again;
  }
  const picks = (inStapleMode(answerSequence(input)) ? stapleModeCards(x, queue, remaining, shown, lastAnswered) : null) ?? normal;

  const fresh = (c: Candidate): boolean => !shown.has(c.row.concept_id);
  return {
    cards: picks.slice(0, remaining).map((k) => ({ version_id: k.c.row.version_id, slot: k.slot })),
    // No dish passes the filters apart from the cards already answered in this batch (AC-03-20).
    outOfCards: !pool.main.some(fresh) && !pool.surprise.some(fresh),
  };
}
