// Taste-profile tags (issue 245): which tags show on My Taste, in what order, with which example dishes
// (AC-12-19), and hiding a tag (AC-12-20). Pure and deterministic; the dietary floor (07) is passed in as
// `isEligible`, as in filterCandidate. Every number comes from ../../config/taste-constants.
import { SLOT_NAMES, TASTE_CONSTANTS as K, type SlotName } from "../../config/taste-constants";
import { isAromaFamily, slotValues } from "../aroma";
import { conceptAnswers, matchesCondition } from "../match";
import { slotStats, type SlotStats } from "../score";
import type { HiddenSlotValue, HiddenTag, TasteCatalog, TasteDish, TasteProfile } from "../types";
import {
  CHINESE_COUNTRIES,
  MAIN_LABELS,
  TAG_RULES,
  mainTagRule,
  prefixedNameWords,
  withMainPrefix,
  type TagRule,
} from "./rules";

export {
  CHINESE_COUNTRIES,
  MAIN_LABELS,
  TAG_RULES,
  mainTagId,
  mainTagRule,
  patternCarrier,
  withMainPrefix,
  type SourceCondition,
  type TagGroup,
  type TagRule,
} from "./rules";

/** A shown tag (05 Data): its id, its name, the example dish ids (version ids) and how many dishes back it. */
export interface Tag {
  readonly tag_id: string;
  readonly name: string;
  readonly examples: readonly string[];
  /** Number of positive (Crave or Would order) dishes that match the tag, counted per concept (AC-12-25). */
  readonly n_evidence: number;
}

export interface TagsOptions {
  /** The shared server-side eligibility function (07): a refused dish is never an example. */
  readonly isEligible: (dish: TasteDish) => boolean;
  /** The tag rules; default TAG_RULES. The standalone main tags are added automatically either way. */
  readonly rules?: readonly TagRule[];
}

/** Parents per AC-12-19: hidden when a shown child tag covers all their evidence. */
const PARENT_GROUPS: ReadonlySet<TagRule["group"]> = new Set(["C", "D", "E"]);

type Kind = "crave" | "like" | "no";

interface Answered {
  readonly dish: TasteDish;
  readonly kind: Kind;
  /** Position in the live answers, oldest 0 (AC-12-08: replay keeps the live-answer order). */
  readonly order: number;
}

interface Candidate {
  readonly rule: TagRule;
  /** Crave and Would order dishes matching the rule. */
  readonly evidence: readonly Answered[];
  readonly weight: number;
  readonly newestCrave: number;
  readonly specificity: number;
}

// ---- answers ----

function kindOf(value: number): Kind | null {
  if (value === K.V_CRAVE) return "crave";
  if (value === K.V_LIKE) return "like";
  if (value === K.V_NO) return "no";
  return null;
}

/** The answered dishes, one per concept (AC-12-19 counts dishes; AC-12-25), the newest answer of each counting. */
function answeredDishes(p: TasteProfile, catalog: TasteCatalog): Answered[] {
  return conceptAnswers(p, catalog).flatMap(({ dish, value, order }) => {
    const kind = kindOf(value);
    return kind ? [{ dish, kind, order }] : [];
  });
}

/** The profile with only the counted version of each concept answered, so the tags' C also counts per concept. */
function perConcept(p: TasteProfile, answered: readonly Answered[]): TasteProfile {
  const answers: Record<string, number> = {};
  for (const a of answered) answers[a.dish.version_id] = p.answers[a.dish.version_id];
  return { ...p, answers };
}

// ---- rule matching ----

const matches = (rule: TagRule, d: TasteDish): boolean => matchesCondition(rule, d);

/** The slots that define a rule (AC-12-19): its `match` and `match_any` slots, and aroma for an aroma source. */
function definingSlots(rule: TagRule): SlotName[] {
  const slots = new Set<SlotName>([
    ...(Object.keys(rule.match) as SlotName[]),
    ...(Object.keys(rule.match_any ?? {}) as SlotName[]),
  ]);
  if (rule.source && isAromaFamily(rule.source.family)) slots.add("aroma");
  return SLOT_NAMES.filter((s) => slots.has(s));
}

/**
 * What hiding a rule stores (AC-12-20): its single-valued defining slot values, which always drop, and, for a slot
 * with several allowed values (`match_any`), the rule's condition, so slotStats drops only the values its own
 * evidence dishes have, worked out from the answers whenever the profile is read (coordinator default 2026-12-24).
 */
function hiddenEntry(rule: TagRule): HiddenTag {
  const values: HiddenSlotValue[] = (Object.entries(rule.match) as [SlotName, string][]).map(([slot, value]) => ({ slot, value }));
  if (rule.source && isAromaFamily(rule.source.family) && !values.some((v) => v.slot === "aroma")) {
    values.push({ slot: "aroma", value: rule.source.family });
  }
  const slots = SLOT_NAMES.filter((s) => (rule.match_any ?? {})[s] !== undefined);
  if (slots.length === 0) return { tag_id: rule.tag_id, values };
  const condition = {
    match: rule.match,
    ...(rule.match_any ? { match_any: rule.match_any } : {}),
    ...(rule.match_not ? { match_not: rule.match_not } : {}),
    ...(rule.source ? { source: rule.source } : {}),
  };
  return { tag_id: rule.tag_id, values, by_evidence: { slots, condition } };
}

/**
 * "Most specific" (Appendix A naming rule 8) = more conditions: each `match` and `match_any` slot is one, the
 * combined pattern x carrier slot is two, a source condition is one.
 */
function specificity(rule: TagRule): number {
  const slots = [...Object.keys(rule.match), ...Object.keys(rule.match_any ?? {})];
  return slots.reduce((n, s) => n + (s === "pattern_carrier" ? 2 : 1), 0) + (rule.source ? 1 : 0);
}

// ---- parent and child ----

const SOURCE_KEY = "source:";

/**
 * Every condition a rule implies, as key -> allowed values: its slots, the pattern and carrier inside a
 * pattern x carrier value, the main inside a main x plain value, and its source.
 */
function impliedConditions(rule: TagRule): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const put = (key: string, values: readonly string[]) => {
    const cur = out.get(key);
    out.set(key, cur ? new Set(values.filter((v) => cur.has(v))) : new Set(values));
  };
  const slotSets: [SlotName, readonly string[]][] = [
    ...(Object.entries(rule.match) as [SlotName, string][]).map(([s, v]): [SlotName, readonly string[]] => [s, [v]]),
    ...(Object.entries(rule.match_any ?? {}) as [SlotName, readonly string[]][]),
  ];
  for (const [s, vs] of slotSets) {
    put(s, vs);
    if (s === "pattern_carrier") {
      put("pattern", vs.map((v) => v.split("|")[0]));
      put("carrier", vs.map((v) => v.split("|")[1]));
    } else if (s === "main_plain") {
      put("main", vs.map((v) => v.split("|")[0]));
    }
  }
  if (rule.source) put(`${SOURCE_KEY}${rule.source.family}`, [rule.source.family]);
  return out;
}

/** Default: a child carries every condition of its parent (same or narrower values) plus at least one more. */
function isChildOf(child: TagRule, parent: TagRule): boolean {
  if (child.tag_id === parent.tag_id) return false;
  const c = impliedConditions(child);
  const p = impliedConditions(parent);
  if (c.size <= p.size) return false;
  for (const [key, pv] of p) {
    const cv = c.get(key);
    if (!cv || [...cv].some((v) => !pv.has(v))) return false;
  }
  return true;
}

// ---- C, share, rank ----

/** C over a set of answered dishes: sum of answer values / (count + SHRINK_K) (AC-12-13). */
function setC(dishes: readonly Answered[], p: TasteProfile): number {
  const total = dishes.reduce((s, a) => s + p.answers[a.dish.version_id], 0);
  return total / (dishes.length + K.SHRINK_K);
}

/**
 * A tag's C (AC-12-19): the mean of C[s, v] over its defining slots. A slot with several allowed values is the mean
 * over the distinct values its evidence dishes have (one value gives C[s, v] itself). On the aroma slot an aroma-source
 * rule reads its own source's cell, C[aroma, <source>] (AC-12-13, AC-12-19). A rule with no defining slot (a source
 * that is not an aroma family) falls back to the C over its matching answered dishes.
 */
function tagC(rule: TagRule, evidence: readonly Answered[], matching: readonly Answered[], stats: SlotStats, p: TasteProfile): number {
  const slots = definingSlots(rule);
  if (slots.length === 0) return setC(matching, p);
  let sum = 0;
  for (const s of slots) {
    const values =
      s === "aroma" && rule.source && isAromaFamily(rule.source.family)
        ? [rule.source.family]
        : [...new Set(evidence.flatMap((a) => slotValues(a.dish, s)))];
    if (values.length === 0) continue;
    sum += values.reduce((t, v) => t + (stats[s][v] ?? 0), 0) / values.length;
  }
  return sum / slots.length;
}

function distinct(values: readonly string[]): number {
  return new Set(values).size;
}

/** A flavour-source tag (group E) spans TAG_SOURCE_SPAN_MIN patterns or carriers over its evidence (AC-12-19). */
function spansEnough(evidence: readonly Answered[]): boolean {
  return (
    distinct(evidence.map((a) => a.dish.slots.pattern)) >= K.TAG_SOURCE_SPAN_MIN ||
    distinct(evidence.map((a) => a.dish.slots.carrier)) >= K.TAG_SOURCE_SPAN_MIN
  );
}

/** The standalone main tag needs TAG_MAIN_CRAVE_MIN Craves over TAG_MAIN_PATTERNS_MIN patterns (AC-12-19). */
function mainTagAllowed(evidence: readonly Answered[]): boolean {
  const craves = evidence.filter((a) => a.kind === "crave");
  return craves.length >= K.TAG_MAIN_CRAVE_MIN && distinct(craves.map((a) => a.dish.slots.pattern)) >= K.TAG_MAIN_PATTERNS_MIN;
}

/** Example candidates: Craves newest first, then Would orders newest first (AC-12-19, Crave first). */
function exampleOrder(evidence: readonly Answered[]): Answered[] {
  const rank = (a: Answered) => (a.kind === "crave" ? 0 : 1);
  return [...evidence].sort((x, y) => rank(x) - rank(y) || y.order - x.order);
}

/** Default: Tags rank by evidence weight, then the newest Crave, then the most specific, then tag_id. */
function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    b.weight - a.weight ||
    b.newestCrave - a.newestCrave ||
    b.specificity - a.specificity ||
    (a.rule.tag_id < b.rule.tag_id ? -1 : a.rule.tag_id > b.rule.tag_id ? 1 : 0)
  );
}

function candidateOf(
  rule: TagRule,
  answered: readonly Answered[],
  stats: SlotStats,
  p: TasteProfile,
  isEligible: TagsOptions["isEligible"],
): Candidate | null {
  const matching = answered.filter((a) => matches(rule, a.dish));
  const evidence = matching.filter((a) => a.kind !== "no");
  const negatives = matching.length - evidence.length;
  if (evidence.length < K.TAG_MIN_EVIDENCE) return null;
  if (evidence.length < K.TAG_POS_SHARE * (evidence.length + negatives)) return null;
  if (rule.group === "E" && !spansEnough(evidence)) return null;
  if (rule.group === "F" && !mainTagAllowed(evidence)) return null;
  if (!(tagC(rule, evidence, matching, stats, p) > 0)) return null;
  // Default: a tag with fewer than TAG_EXAMPLES_MIN showable examples is hidden (AC-12-19 says "no showable example").
  const showable = new Set(evidence.filter((a) => isEligible(a.dish)).map((a) => a.dish.concept_id));
  if (showable.size < K.TAG_EXAMPLES_MIN) return null;
  let weight = 0;
  let newestCrave = -1;
  for (const a of evidence) {
    if (a.kind === "crave") {
      weight += K.TAG_EVIDENCE_CRAVE;
      newestCrave = Math.max(newestCrave, a.order);
    } else {
      weight += K.TAG_EVIDENCE_LIKE;
    }
  }
  return { rule, evidence, weight, newestCrave, specificity: specificity(rule) };
}

/** The standalone main tags to consider: one per labelled main among the answered dishes. */
function mainRules(answered: readonly Answered[]): TagRule[] {
  const mains = [...new Set(answered.map((a) => a.dish.slots.main))].sort();
  return mains.flatMap((m) => {
    const r = mainTagRule(m);
    return r ? [r] : [];
  });
}

/**
 * Default: the main shared by the most evidence dishes the user can eat (ties alphabetical), if it reaches
 * TAG_MAIN_PREFIX_MIN. A dish the dietary rules refuse still counts as evidence but never names a tag (AC-12-19,
 * owner answer 11): a refused main must not appear in a name.
 */
function prefixMain(evidence: readonly Answered[], isEligible: TagsOptions["isEligible"]): string | undefined {
  const counts = new Map<string, number>();
  for (const a of evidence) {
    if (isEligible(a.dish)) counts.set(a.dish.slots.main, (counts.get(a.dish.slots.main) ?? 0) + 1);
  }
  let best: string | undefined;
  for (const [m, n] of [...counts].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) {
    if (!MAIN_LABELS[m] || n < K.TAG_MAIN_PREFIX_MIN) continue;
    if (best === undefined || n > (counts.get(best) ?? 0)) best = m;
  }
  return best;
}

/** The shown name: built only from the examples and the eligible evidence, never from a refused dish. */
function nameOf(c: Candidate, examples: readonly Answered[], isEligible: TagsOptions["isEligible"]): string {
  const { rule } = c;
  const allChinese = examples.every((a) => CHINESE_COUNTRIES.includes(a.dish.country));
  const base = rule.name_if_all_chinese && allChinese ? rule.name_if_all_chinese : rule.name;
  if (rule.group === "F" || rule.no_main_prefix) return base;
  const main = prefixMain(c.evidence, isEligible);
  if (!main) return base;
  // Naming rule 5: still over the cap with the prefix, so drop it and show the base name (same examples).
  if (prefixedNameWords(MAIN_LABELS[main], base) > K.TAG_NAME_MAX_WORDS_WITH_MAIN) return base;
  return withMainPrefix(MAIN_LABELS[main], base);
}

/**
 * The tags to show for a profile (AC-12-19), best first, at most TAG_MAX_SHOWN. A new profile gets none (the UI then
 * lists the starting dishes, AC-05-28). Hidden tags never show (AC-12-20).
 */
export function tagsFor(p: TasteProfile, catalog: TasteCatalog, opts: TagsOptions): Tag[] {
  const answered = answeredDishes(p, catalog);
  if (answered.length === 0) return [];
  // Coordinator default 2026-12-24: the tags' C counts per concept too, like the evidence.
  const stats = slotStats(perConcept(p, answered), catalog);
  const hidden = new Set(p.hidden_tags.map((h) => h.tag_id));
  const rules = [...(opts.rules ?? TAG_RULES), ...mainRules(answered)].filter((r) => !hidden.has(r.tag_id));

  const candidates = rules.flatMap((r) => {
    const c = candidateOf(r, answered, stats, p, opts.isEligible);
    return c ? [c] : [];
  });

  // A parent (groups C, D, E) is hidden when a qualifying child covers all its evidence.
  const kept = candidates.filter((parent) => {
    if (!PARENT_GROUPS.has(parent.rule.group)) return true;
    const ids = parent.evidence.map((a) => a.dish.version_id);
    return !candidates.some((child) => {
      if (!isChildOf(child.rule, parent.rule)) return false;
      const childIds = new Set(child.evidence.map((a) => a.dish.version_id));
      return ids.every((id) => childIds.has(id));
    });
  });

  // Default: examples are given in rank order, so a higher-ranked tag takes a dish first under the
  // TAG_EXAMPLE_MAX_TAGS cap; a tag left with fewer than TAG_EXAMPLES_MIN examples is hidden.
  const uses = new Map<string, number>();
  const shown: Tag[] = [];
  for (const c of kept.sort(compareCandidates)) {
    if (shown.length >= K.TAG_MAX_SHOWN) break;
    const examples: Answered[] = [];
    const concepts = new Set<string>();
    for (const a of exampleOrder(c.evidence)) {
      if (examples.length >= K.TAG_EXAMPLES_MAX) break;
      const id = a.dish.version_id;
      if (concepts.has(a.dish.concept_id) || (uses.get(id) ?? 0) >= K.TAG_EXAMPLE_MAX_TAGS) continue;
      if (!opts.isEligible(a.dish)) continue;
      concepts.add(a.dish.concept_id);
      examples.push(a);
    }
    if (examples.length < K.TAG_EXAMPLES_MIN) continue;
    for (const a of examples) uses.set(a.dish.version_id, (uses.get(a.dish.version_id) ?? 0) + 1);
    shown.push({
      tag_id: c.rule.tag_id,
      name: nameOf(c, examples, opts.isEligible),
      examples: examples.map((a) => a.dish.version_id),
      n_evidence: c.evidence.length,
    });
  }
  return shown;
}

/**
 * Hides a tag ("Not right", AC-12-20): stores it with its defining slot values, whose C then drops by V_NO once in
 * slotStats. On a slot where the tag allows several values only its evidence dishes' values drop; slotStats works
 * them out from the answers when the profile is read, so `catalog` is accepted for callers but not needed here.
 * A source tag with no slot behind it stores no value: it is only hidden. Hiding a tag that is already hidden
 * changes nothing. Pure: returns a new profile.
 */
export function hideTag(p: TasteProfile, rule: TagRule, catalog?: TasteCatalog): TasteProfile {
  void catalog;
  if (p.hidden_tags.some((h) => h.tag_id === rule.tag_id)) return p;
  return { ...p, hidden_tags: [...p.hidden_tags, hiddenEntry(rule)] };
}

/** The Undo of hideTag (PRD rule 4): the tag and its V_NO drop are gone. Pure: returns a new profile. */
export function unhideTag(p: TasteProfile, tag_id: string): TasteProfile {
  return { ...p, hidden_tags: p.hidden_tags.filter((h) => h.tag_id !== tag_id) };
}
