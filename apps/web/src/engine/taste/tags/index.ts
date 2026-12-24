// Taste-profile tags (issue 245): which tags show on My Taste, in what order, with which example dishes
// (AC-12-19), and hiding a tag (AC-12-20). Pure and deterministic; the dietary floor (07) is passed in as
// `isEligible`, as in filterCandidate. Every number comes from ../../config/taste-constants.
import { SLOT_NAMES, TASTE_CONSTANTS as K, type SlotName } from "../../config/taste-constants";
import { isAromaFamily } from "../aroma";
import { slotStats, type SlotStats } from "../score";
import type { HiddenSlotValue, TasteCatalog, TasteDish, TasteProfile } from "../types";
import {
  CHINESE_COUNTRIES,
  MAIN_LABELS,
  TAG_RULES,
  mainTagRule,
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
  /** Number of positive (Crave or Would order) dishes that match the tag. */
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

function answeredDishes(p: TasteProfile, catalog: TasteCatalog): Answered[] {
  const out: Answered[] = [];
  Object.entries(p.answers).forEach(([id, value], order) => {
    const dish = catalog.get(id);
    const kind = kindOf(value);
    if (dish && kind) out.push({ dish, kind, order });
  });
  return out;
}

// ---- rule matching ----

function sourceStrength(d: TasteDish, family: string): number {
  return d.flavour_sources?.[family] ?? 0;
}

function matches(rule: TagRule, d: TasteDish): boolean {
  for (const [s, v] of Object.entries(rule.match) as [SlotName, string][]) if (d.slots[s] !== v) return false;
  for (const [s, vs] of Object.entries(rule.match_any ?? {}) as [SlotName, readonly string[]][]) {
    if (!vs.includes(d.slots[s])) return false;
  }
  for (const [s, vs] of Object.entries(rule.match_not ?? {}) as [SlotName, readonly string[]][]) {
    if (vs.includes(d.slots[s])) return false;
  }
  if (rule.source && sourceStrength(d, rule.source.family) < rule.source.min) return false;
  return true;
}

/** The slots that define a rule (AC-12-19): its `match` and `match_any` slots, and aroma for an aroma source. */
function definingSlots(rule: TagRule): SlotName[] {
  const slots = new Set<SlotName>([
    ...(Object.keys(rule.match) as SlotName[]),
    ...(Object.keys(rule.match_any ?? {}) as SlotName[]),
  ]);
  if (rule.source && isAromaFamily(rule.source.family)) slots.add("aroma");
  return SLOT_NAMES.filter((s) => slots.has(s));
}

/** The slot values that define a rule, the ones hiding it drops (AC-12-20). */
function definingValues(rule: TagRule): HiddenSlotValue[] {
  const out: HiddenSlotValue[] = [];
  const seen = new Set<string>();
  const add = (slot: SlotName, value: string) => {
    const key = JSON.stringify([slot, value]);
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ slot, value });
    }
  };
  for (const [s, v] of Object.entries(rule.match) as [SlotName, string][]) add(s, v);
  for (const [s, vs] of Object.entries(rule.match_any ?? {}) as [SlotName, readonly string[]][]) for (const v of vs) add(s, v);
  if (rule.source && isAromaFamily(rule.source.family)) add("aroma", rule.source.family);
  return out;
}

/** Default: "most specific" = more defining conditions (`match` + `match_any` slots, plus a source condition). */
function specificity(rule: TagRule): number {
  return Object.keys(rule.match).length + Object.keys(rule.match_any ?? {}).length + (rule.source ? 1 : 0);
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
 * A tag's C (AC-12-19): the mean of C[s, v] over its defining slots. A slot with several allowed values reads each
 * evidence dish's own value and averages them (one value gives C[s, v] itself). A rule with no defining slot (a
 * source that is not an aroma family) falls back to the C over its matching answered dishes.
 */
function tagC(rule: TagRule, evidence: readonly Answered[], matching: readonly Answered[], stats: SlotStats, p: TasteProfile): number {
  const slots = definingSlots(rule);
  if (slots.length === 0) return setC(matching, p);
  let sum = 0;
  for (const s of slots) {
    let cell = 0;
    for (const a of evidence) cell += stats[s][a.dish.slots[s]] ?? 0;
    sum += cell / evidence.length;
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

/** Default: the main shared by the most evidence dishes (ties alphabetical), if it reaches TAG_MAIN_PREFIX_MIN. */
function prefixMain(evidence: readonly Answered[]): string | undefined {
  const counts = new Map<string, number>();
  for (const a of evidence) counts.set(a.dish.slots.main, (counts.get(a.dish.slots.main) ?? 0) + 1);
  let best: string | undefined;
  for (const [m, n] of [...counts].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) {
    if (!MAIN_LABELS[m] || n < K.TAG_MAIN_PREFIX_MIN) continue;
    if (best === undefined || n > (counts.get(best) ?? 0)) best = m;
  }
  return best;
}

function nameOf(c: Candidate, examples: readonly Answered[]): string {
  const { rule } = c;
  const allChinese = examples.every((a) => CHINESE_COUNTRIES.includes(a.dish.country));
  const base = rule.name_if_all_chinese && allChinese ? rule.name_if_all_chinese : rule.name;
  if (rule.group === "F") return base;
  const main = prefixMain(c.evidence);
  return main ? withMainPrefix(MAIN_LABELS[main], base) : base;
}

/**
 * The tags to show for a profile (AC-12-19), best first, at most TAG_MAX_SHOWN. A new profile gets none (the UI then
 * lists the starting dishes, AC-05-28). Hidden tags never show (AC-12-20).
 */
export function tagsFor(p: TasteProfile, catalog: TasteCatalog, opts: TagsOptions): Tag[] {
  const answered = answeredDishes(p, catalog);
  if (answered.length === 0) return [];
  const stats = slotStats(p, catalog);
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
      name: nameOf(c, examples),
      examples: examples.map((a) => a.dish.version_id),
      n_evidence: c.evidence.length,
    });
  }
  return shown;
}

/**
 * Hides a tag ("Not right", AC-12-20): stores it with its defining slot values, whose C then drops by V_NO once in
 * slotStats. Hiding a tag that is already hidden changes nothing. Pure: returns a new profile.
 */
export function hideTag(p: TasteProfile, rule: TagRule): TasteProfile {
  if (p.hidden_tags.some((h) => h.tag_id === rule.tag_id)) return p;
  return { ...p, hidden_tags: [...p.hidden_tags, { tag_id: rule.tag_id, values: definingValues(rule) }] };
}

/** The Undo of hideTag (PRD rule 4): the tag and its V_NO drop are gone. Pure: returns a new profile. */
export function unhideTag(p: TasteProfile, tag_id: string): TasteProfile {
  return { ...p, hidden_tags: p.hidden_tags.filter((h) => h.tag_id !== tag_id) };
}
