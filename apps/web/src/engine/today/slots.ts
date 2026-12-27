// Today's six slots on the taste model (issue 244). Spec: docs/features/12-taste-model.md AC-12-12 (filters shared
// with Swipe), AC-12-13 (score), AC-12-15 (bitter gate), AC-12-16 (slots), AC-12-17 (cook / eat split), AC-12-18
// (reason), AC-12-23 (family), AC-12-24 (version shown), AC-12-27 (home slot); docs/features/02-today.md AC-02-04,
// AC-02-05, AC-02-11 to AC-02-13, AC-02-18, AC-02-19, AC-02-40.
//
// Pure and deterministic: no I/O, no clock (the caller passes `now`), randomness only from `seed` (the last
// tie-break). Every model constant comes from ../config/taste-constants. The dietary floor is the shared eligibility
// function (07) passed in as `isEligible`; every candidate of every slot passes it through filterCandidate. The old
// ./rank-today module is untouched; the server switches over in issue 266.
//
// Defaults while the spec is silent (.agent-handoff/244/tests.md, accepted by the coordinator):
//   1. slots fill in the order home, familiar, best match, explore; a later slot skips a concept or family an
//      earlier one took; a slot left empty (no home dish, no familiar dish, too few explore dishes) is filled by the
//      next best match;
//   2. "highest-ranked" in the cook split is the slot ranking below (score);
//   3. at Peckish, snacks and small plates rank above every main within a slot;
//   4. the rest clock counts exact 24-hour days back from `now`; an answer, favourite, list move, Eat this or
//      cooked on any version of the concept resets it.
import { SLOT_NAMES, TASTE_CONSTANTS as K, type SlotName } from "../config/taste-constants";
import {
  aromaOf,
  CHINA_REGION,
  createProfile,
  filterCandidate,
  pEaten,
  replay,
  withVersionChoices,
  scoreDish,
  similarity,
  type PopularityRow,
  type TasteDish,
  type TasteEvent,
  type TasteProfile,
} from "../taste";
import { STILL_LEARNING } from "../templates/why-this";
import type { MealRole } from "../types";
import { NO_HOME_DISH_NOTE, type Hunger } from "./rank-today";

export type HomeTier = "everyday" | "well_known" | "regional" | "rare";

/** What Today reads from one catalog version row (structural: any row with these fields works). */
export interface TodayRow extends TasteDish, PopularityRow {
  readonly meal_eligible: boolean;
  /** Catalog meal role (AC-02-05). */
  readonly meal_role: MealRole;
  /** The delivered common version (AC-11-44): kept as data, not read for the shown version (AC-11-53). */
  readonly is_common_version: boolean;
  /** The version the concept shows without a version_choice (AC-12-24, AC-11-53). */
  readonly shown_common_version: boolean;
  /** `china_tier`: chooses the China home slot pool only (AC-12-27); null outside the China region. */
  readonly home_tier: HomeTier | null;
  /** Cuisine region (the home fallback of AC-12-27 / AC-02-11). */
  readonly region: string | null;
  readonly make_time_min: number;
  /** Shared English name (the template reason, AC-12-18). */
  readonly name: string;
}

export interface TodayHomeInput {
  readonly country: string;
  readonly cuisine_region: string | null;
}

export interface BuildTodayInput {
  readonly hunger: Hunger;
  readonly seed: string;
  /** ISO time; FAMILIAR_REST_DAYS counts back from it. */
  readonly now: string;
  /** The user's homes; empty when the user skipped home. */
  readonly homes: readonly TodayHomeInput[];
  /** Stored events, oldest first; the profile is their replay (AC-12-08). */
  readonly events: readonly { readonly at: string; readonly event: TasteEvent }[];
  /** The full catalog (twins of excluded dishes are looked up here, AC-12-05). */
  readonly catalog: ReadonlyMap<string, TodayRow>;
  /** The shared server-side eligibility function (07). */
  readonly isEligible: (row: TodayRow) => boolean;
  /**
   * The user's stored version choices, concept id -> version id (`user_version_choices`, AC-11-54, AC-12-24); they
   * override the replayed profile's version_choice. The caller passes only choices whose version passes the rules.
   */
  readonly versionChoices?: Readonly<Record<string, string>>;
}

export type SlotKind = "home" | "familiar" | "best_match" | "explore";
export type TodaySegment = "cook" | "eat";

export interface TodayReason {
  readonly text: string;
  readonly loved_version_id: string | null;
  readonly shared_slot: SlotName | null;
}

export interface TodaySlotPick {
  readonly version_id: string;
  readonly slot_kind: SlotKind;
  readonly segment: TodaySegment;
  /** A Taste of home dish (AC-02-11): carries the tag. */
  readonly is_home_pick: boolean;
  readonly reason: TodayReason;
}

export type TodayHomeStatus = "no_home" | "guaranteed" | "no_eligible_home_dish";

export interface TodaySlots {
  readonly cook: readonly TodaySlotPick[];
  readonly eat: readonly TodaySlotPick[];
  readonly home: { readonly status: TodayHomeStatus; readonly note: string | null };
}

// ---- Units and fixed lists (not model constants: not in the feature 12 table, they tune nothing) ----

const DAY_MS = 86_400_000;
/** Six dishes on Today (AC-12-16, AC-02-04). */
const TODAY_PICKS = 6;
const COOK_PLACES = 3;
const BEST_MATCH_PICKS = 2;
const EXPLORE_PICKS = 2;
/** China tiers, highest first (AC-12-27). */
const CHINA_TIERS: readonly HomeTier[] = ["everyday", "well_known", "regional", "rare"];
/** Roles never on Today (AC-02-05). */
const NEVER_ROLES: ReadonlySet<MealRole> = new Set<MealRole>(["side", "dessert", "seasonal"]);
/** Roles Peckish takes, and the ones it prefers (AC-02-05). */
const PECKISH_ROLES: ReadonlySet<MealRole> = new Set<MealRole>(["main", "snack", "small plate"]);
const PECKISH_PREFERRED: ReadonlySet<MealRole> = new Set<MealRole>(["snack", "small plate"]);
/** Slot values that name no shared feature (a reason never says "none, like your ..."). */
const EMPTY_SLOT_VALUES: ReadonlySet<string> = new Set(["none", "varies"]);

const TIME_LIMIT: Readonly<Record<Hunger, number>> = {
  peckish: K.COOK_TIME_LIMIT_PECKISH_MIN,
  hungry: K.COOK_TIME_LIMIT_HUNGRY_MIN,
  starving: K.COOK_TIME_LIMIT_STARVING_MIN,
};

// ---- Seeded randomness (last tie-break only) ----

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

// ---- Candidates ----

interface Candidate {
  readonly row: TodayRow;
  readonly score: number;
  readonly p: number;
  /** Peckish: a snack or small plate (ranks above every main within a slot). */
  readonly preferred: boolean;
  /** Seeded position; the last tie-break. */
  readonly order: number;
}

const byId = (a: TodayRow, b: TodayRow): number => (a.version_id < b.version_id ? -1 : a.version_id > b.version_id ? 1 : 0);

/**
 * The version a concept shows (AC-12-24): the user's version_choice when it is a row of the concept, else the
 * concept's shown_common_version row (AC-11-53), never a row picked by the delivered is_common_version.
 */
export function shownVersions(catalog: ReadonlyMap<string, TodayRow>, p: TasteProfile): TodayRow[] {
  const byConcept = new Map<string, TodayRow>();
  for (const row of [...catalog.values()].sort(byId)) {
    const choice = p.version_choice[row.concept_id];
    const chosen =
      choice !== undefined && catalog.get(choice)?.concept_id === row.concept_id
        ? row.version_id === choice
        : row.shown_common_version;
    if (chosen && !byConcept.has(row.concept_id)) byConcept.set(row.concept_id, row);
  }
  return [...byConcept.values()];
}

/** AC-02-05: Hungry / Starving take meal-eligible dishes; Peckish takes main, snack or small plate; never a side, dessert or seasonal dish. */
function roleAllowed(row: TodayRow, hunger: Hunger): boolean {
  if (NEVER_ROLES.has(row.meal_role)) return false;
  return hunger === "peckish" ? PECKISH_ROLES.has(row.meal_role) : row.meal_eligible;
}

type FilterInput = Pick<BuildTodayInput, "hunger" | "catalog" | "isEligible">;

/**
 * The rows Today may show, in version id order: the version shown (AC-12-24), the hunger level's roles (AC-02-05),
 * then the shared filters (AC-12-12, AC-12-15). Shared by the six picks and the swaps (issue 286).
 */
function shownAndKept(input: FilterInput, p: TasteProfile): TodayRow[] {
  const { catalog } = input;
  const ctx = {
    catalog,
    // Every row filterCandidate sees comes from input.catalog, so it is a TodayRow.
    isEligible: (d: TasteDish) => input.isEligible(d as TodayRow),
    surface: "today" as const,
  };
  // Dietary floor (07, via isEligible), avoid ingredients, ceilings, excluded and their twins, bitter gate
  // (AC-12-12, AC-12-15).
  return shownVersions(catalog, p).filter((row) => roleAllowed(row, input.hunger) && filterCandidate(row, p, ctx).keep);
}

function candidates(input: BuildTodayInput, p: TasteProfile): Candidate[] {
  const rand = rng(input.seed);
  return shownAndKept(input, p).map((row) => ({
    row,
    score: scoreDish(row, p, input.catalog).score,
    p: pEaten(row, p),
    preferred: input.hunger === "peckish" && PECKISH_PREFERRED.has(row.meal_role),
    order: rand(),
  }));
}

/** What the swaps read: the same inputs as buildToday, without the seed (a swap has no random tie-break). */
export type SwapScoresInput = Omit<BuildTodayInput, "seed" | "now">;

/**
 * The dishes a Today swap may offer, with their score (issue 286; AC-02-20, AC-12-12, AC-12-13, AC-12-15,
 * AC-12-16, AC-12-24): the profile replayed from the same events as buildToday, the same version, role and shared
 * filters (including the shared eligibility function passed as `isEligible`), P(eaten) >= P_FLOOR, and the same
 * score. A dish absent from the map
 * is never a swap.
 */
export function swapScores(input: SwapScoresInput): Map<string, number> {
  const p = replay(
    createProfile({ home_countries: input.homes.map((h) => h.country) }),
    input.events.map((e) => e.event),
    input.catalog,
  );
  return new Map(
    shownAndKept(input, p)
      .filter((row) => clearsFloor(pEaten(row, p)))
      .map((row) => [row.version_id, scoreDish(row, p, input.catalog).score]),
  );
}

/**
 * A dish's family (AC-12-23) as buildToday reads it (`TodayRow.family`), for the swaps' "no family twice" rule
 * (issue 286, Q4): undefined for a dish the catalog lacks.
 */
export function familyLookup(catalog: ReadonlyMap<string, TodayRow>): (versionId: string) => string | undefined {
  return (versionId) => catalog.get(versionId)?.family;
}

/** P(eaten) at or above P_FLOOR (AC-12-16): best match, explore and every swap (issue 286, Q4). */
function clearsFloor(p: number): boolean {
  return p >= K.P_FLOOR;
}

/** The Cook at home time limit of a hunger level (AC-12-17, AC-02-40), for swaps on a Cook at home card. */
export function cookTimeLimit(hunger: Hunger): number {
  return TIME_LIMIT[hunger];
}

type Key = (c: Candidate) => number;

/** Slot order: Peckish preference, then the slot's own keys (higher first), then the seeded order. */
function compare(a: Candidate, b: Candidate, keys: readonly Key[]): number {
  if (a.preferred !== b.preferred) return a.preferred ? -1 : 1;
  for (const k of keys) {
    const d = k(b) - k(a);
    if (d !== 0) return d;
  }
  return a.order - b.order;
}

function rank(xs: readonly Candidate[], ...keys: Key[]): Candidate[] {
  return [...xs].sort((a, b) => compare(a, b, keys));
}

const byScore = (c: Candidate): number => c.score;
const byP = (c: Candidate): number => c.p;
const byScorePlusP = (c: Candidate): number => c.score + c.p;

// ---- What the stored events say ----

/** Concept -> time (ms) of its latest answer, favourite, list move, Eat this or cooked (the rest clock, AC-12-16). */
function lastTouched(input: BuildTodayInput): Map<string, number> {
  const out = new Map<string, number>();
  for (const { at, event } of input.events) {
    if (event.kind === "saved") continue;
    const concept = input.catalog.get(event.version_id)?.concept_id;
    if (concept === undefined) continue;
    out.set(concept, Math.max(out.get(concept) ?? -Infinity, Date.parse(at)));
  }
  return out;
}

// ---- Homes (AC-12-27, AC-02-11) ----

interface HomeRule {
  readonly china: boolean;
  /** Country, or (under the region fallback) cuisine region, the home's dishes come from. */
  readonly country: string;
  readonly region: string | null;
}

function homeRules(input: BuildTodayInput): HomeRule[] {
  const concepts = new Map<string, Set<string>>();
  for (const row of input.catalog.values()) {
    const set = concepts.get(row.country) ?? new Set<string>();
    set.add(row.concept_id);
    concepts.set(row.country, set);
  }
  return input.homes.map((h) => {
    const china = CHINA_REGION.has(h.country);
    const few = (concepts.get(h.country)?.size ?? 0) < K.HOME_REGION_FALLBACK_MIN;
    return { china, country: h.country, region: !china && few ? h.cuisine_region : null };
  });
}

/** True when the row is a Taste of home dish for this home (AC-02-11, AC-12-09). */
function fromHome(row: TodayRow, h: HomeRule): boolean {
  if (h.china) return CHINA_REGION.has(row.country);
  if (row.country === h.country) return true;
  return h.region !== null && row.region === h.region;
}

/** The home slot pool across every home (AC-12-27). */
function homePool(pool: readonly Candidate[], rules: readonly HomeRule[]): Candidate[] {
  const out = new Set<Candidate>();
  for (const h of rules) {
    const mine = pool.filter((c) => fromHome(c.row, h));
    if (h.china) {
      // The highest china_tier that still has an eligible dish; no P(eaten) floor.
      for (const tier of CHINA_TIERS) {
        const inTier = mine.filter((c) => c.row.home_tier === tier);
        if (inTier.length === 0) continue;
        for (const c of inTier) out.add(c);
        break;
      }
    } else {
      // AC-12-27 / AC-02-11: dishes at or above P_FAMILIAR_MIN; if none reach it, any eligible dish from that home.
      const familiar = mine.filter((c) => c.p >= K.P_FAMILIAR_MIN);
      for (const c of familiar.length > 0 ? familiar : mine) out.add(c);
    }
  }
  return [...out];
}

// ---- Template reason (AC-12-18, AC-02-18, AC-02-19) ----

const words = (v: string): string => v.replace(/_/g, " ");
const capital = (s: string): string => (s.length > 0 ? s[0].toUpperCase() + s.slice(1) : s);

/** The shared feature in dish words, for each slot. */
function slotPhrase(slot: SlotName, value: string): string {
  const [first, second] = value.split("|");
  switch (slot) {
    case "pattern_carrier":
      return `${words(first)} ${words(second ?? "")}`.trim();
    case "main_plain":
      return words(first);
    case "pattern":
      return `${words(value)} flavors`;
    case "aroma":
      return `${value.split("+").map(words).join(" and ")} notes`;
    default:
      return words(value);
  }
}

function placeReason(row: TodayRow, stillLearning: boolean): TodayReason {
  const dish = capital(words(row.slots.carrier));
  const text = row.region ? `${dish} from ${row.region}.` : `${dish}.`;
  return { text: stillLearning ? `${text} ${STILL_LEARNING}` : text, loved_version_id: null, shared_slot: null };
}

/**
 * Built from the slot the pick shares with its nearest loved dish (the anchor with the highest weight x sim).
 * Only a loved dish that passes the user's eligibility (07: dietary rules, unknown composition, heat setting) may be
 * named; a blocked one is hidden here too (PRD §6.2, AC-12-18). None left -> the new-user wording.
 */
function reasonFor(
  row: TodayRow,
  p: TasteProfile,
  catalog: ReadonlyMap<string, TodayRow>,
  isEligible: (row: TodayRow) => boolean,
): TodayReason {
  const allowed = p.anchors.flatMap((a) => {
    const d = catalog.get(a.version_id);
    return d && isEligible(d) ? [{ a, d }] : [];
  });
  let anchor: TodayRow | null = null;
  let best = -Infinity;
  for (const { a, d } of allowed) {
    if (a.version_id === row.version_id) continue;
    const v = a.weight * similarity(row, d);
    if (v > best) {
      best = v;
      anchor = d;
    }
  }
  if (!anchor) return placeReason(row, allowed.length === 0);
  const loved = anchor;
  const slot = SLOT_NAMES.filter((s) => row.slots[s] === loved.slots[s] && !EMPTY_SLOT_VALUES.has(row.slots[s])).sort(
    (a, b) => K.SLOT_WEIGHTS[b] - K.SLOT_WEIGHTS[a],
  )[0];
  if (slot === undefined) return placeReason(row, false);
  return {
    text: `${capital(slotPhrase(slot, row.slots[slot]))}, like your ${loved.name}.`,
    loved_version_id: loved.version_id,
    shared_slot: slot,
  };
}

// ---- Entry point ----

interface Chosen {
  readonly c: Candidate;
  readonly kind: SlotKind;
}

/**
 * Today's six picks (AC-12-16, AC-12-27): 1 home (a third best match when the user skipped home), 1 familiar,
 * 2 best match, 2 explore, no concept or family twice; then split into Cook at home and Eat out by the hunger
 * level's time limit (AC-12-17, AC-02-40).
 */
export function buildToday(input: BuildTodayInput): TodaySlots {
  const { catalog } = input;
  const p = withVersionChoices(
    replay(
      createProfile({ home_countries: input.homes.map((h) => h.country) }),
      input.events.map((e) => e.event),
      catalog,
    ),
    input.versionChoices,
  );
  const pool = candidates(input, p);
  const nowMs = Date.parse(input.now);
  const touched = lastTouched(input);
  const restMs = K.FAMILIAR_REST_DAYS * DAY_MS;

  // Answered = a live Crave, Would order or Wouldn't order on any version of the concept (AC-12-25).
  const answeredRows = Object.keys(p.answers).flatMap((id) => catalog.get(id) ?? []);
  const answered = new Set(answeredRows.map((d) => d.concept_id));
  const liked = new Set(
    answeredRows.filter((d) => p.answers[d.version_id] === K.V_CRAVE || p.answers[d.version_id] === K.V_LIKE).map((d) => d.concept_id),
  );
  const answeredPatterns = new Set(answeredRows.map((d) => d.slots.pattern));
  const mainAroma = (d: TasteDish): string | undefined => aromaOf(d.flavour_sources ?? {})[0];
  const answeredAromas = new Set(answeredRows.flatMap((d) => mainAroma(d) ?? []));

  const chosen: Chosen[] = [];
  const concepts = new Set<string>();
  const families = new Set<string>();
  const free = (c: Candidate): boolean => !concepts.has(c.row.concept_id) && !families.has(c.row.family);
  const take = (ranked: readonly Candidate[], kind: SlotKind, n: number): number => {
    let got = 0;
    for (const c of ranked) {
      if (got >= n) break;
      if (!free(c)) continue;
      chosen.push({ c, kind });
      concepts.add(c.row.concept_id);
      families.add(c.row.family);
      got += 1;
    }
    return got;
  };

  // Home (AC-12-27): the highest score among every home's candidates.
  const rules = homeRules(input);
  const homeGot = rules.length > 0 ? take(rank(homePool(pool, rules), byScore), "home", 1) : 0;

  // Familiar (AC-12-16): the user's own Liked dish rested FAMILIAR_REST_DAYS, else a dish from another country.
  const rested = (c: Candidate): boolean => nowMs - (touched.get(c.row.concept_id) ?? -Infinity) >= restMs;
  const likedRested = pool.filter((c) => liked.has(c.row.concept_id) && rested(c));
  const familiarGot = take(rank(likedRested, byScore), "familiar", 1);
  if (familiarGot === 0) {
    const otherCountry = (c: Candidate): boolean => !rules.some((h) => (h.china ? CHINA_REGION.has(c.row.country) : c.row.country === h.country));
    const fallback = pool.filter((c) => otherCountry(c) && !answered.has(c.row.concept_id) && c.p >= K.P_FAMILIAR_MIN);
    take(rank(fallback, byScorePlusP), "familiar", 1);
  }

  // Best match: highest score, not answered, P(eaten) >= P_FLOOR; a skipped or empty home slot becomes one more.
  const bestPool = rank(
    pool.filter((c) => !answered.has(c.row.concept_id) && clearsFloor(c.p)),
    byScore,
  );
  take(bestPool, "best_match", BEST_MATCH_PICKS + (homeGot === 0 ? 1 : 0));

  // Explore: a pattern or main aroma not yet among the answered dishes, P(eaten) >= P_FLOOR; by score, P breaks ties.
  const isNew = (c: Candidate): boolean => {
    const aroma = mainAroma(c.row);
    return !answeredPatterns.has(c.row.slots.pattern) || (aroma !== undefined && !answeredAromas.has(aroma));
  };
  take(
    rank(
      pool.filter((c) => isNew(c) && clearsFloor(c.p)),
      byScore,
      byP,
    ),
    "explore",
    EXPLORE_PICKS,
  );

  // Default 1: a slot left short (no familiar dish, too few explore dishes) is filled by the next best match.
  if (chosen.length < TODAY_PICKS) take(bestPool, "best_match", TODAY_PICKS - chosen.length);

  return split(input, chosen, p, rules, homeGot > 0);
}

/** AC-12-17: the home pick cooks when it can; then the highest-ranked cookable picks, up to 3; the rest eat out. */
function split(input: BuildTodayInput, chosen: readonly Chosen[], p: TasteProfile, rules: readonly HomeRule[], homeFound: boolean): TodaySlots {
  const limit = TIME_LIMIT[input.hunger];
  const cookable = (x: Chosen): boolean => x.c.row.make_time_min <= limit;
  const ordered = [...chosen].sort((a, b) => {
    if (a.kind === "home" || b.kind === "home") return a.kind === "home" ? -1 : 1;
    return compare(a.c, b.c, [byScore]);
  });
  const cook: TodaySlotPick[] = [];
  const eat: TodaySlotPick[] = [];
  for (const x of ordered) {
    const segment: TodaySegment = cook.length < COOK_PLACES && cookable(x) ? "cook" : "eat";
    const pick: TodaySlotPick = {
      version_id: x.c.row.version_id,
      slot_kind: x.kind,
      segment,
      is_home_pick: x.kind === "home" || rules.some((h) => fromHome(x.c.row, h)),
      reason: reasonFor(x.c.row, p, input.catalog, input.isEligible),
    };
    (segment === "cook" ? cook : eat).push(pick);
  }
  const status: TodayHomeStatus = rules.length === 0 ? "no_home" : homeFound ? "guaranteed" : "no_eligible_home_dish";
  return { cook, eat, home: { status, note: status === "no_eligible_home_dish" ? NO_HOME_DISH_NOTE : null } };
}
