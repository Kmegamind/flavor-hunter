import "server-only";

/**
 * Catalog dish search (AC-08-07, AC-01-10): the catalog-first half of dish lookup. Pure functions over an
 * in-memory index; catalog.ts loads the index from the `dishes` and `dish_aliases` tables.
 *
 * Tiers, strongest first, follow the pipeline matcher (pipeline/src/flavor_pipeline/match/tiers.py, AC-11-06):
 *   exact       the typed text's key equals the dish's name key (case, spacing, accents, punctuation ignored)
 *   alias       it equals one of the dish's other names: bracket-stripped, '/' parts, name + variant label, or an
 *               alias from `dish_aliases` (Wikidata labels and native names, WorldCuisines names)
 *   fuzzy_high  fuzzy score >= 90 against a name or alias AND country agreement: the dish's country is one of the
 *               user's homes (Greater China as one, North and South Korea as one); never for Vietnamese dishes
 *   partial     type-ahead only: a name or alias starts with the typed text, from its start or a later word
 * exact, alias and fuzzy_high are confident matches; when none is found the caller offers the LLM lookup (08).
 * A fuzzy match without country agreement (the pipeline's fuzzy_review) is never returned.
 *
 * Search is an input surface: the user names food they already eat. Results are not recommendations, so they are
 * not filtered by dietary rules (a favourite that breaks a rule is kept as a taste signal, AC-01-16; it is never
 * recommended back, 07).
 */
import { fuzzyScore, key, norm, stripParens, variantsOf } from "./text";

export const MIN_QUERY_LENGTH = 2;
export const MAX_DISH_RESULTS = 5;
const FUZZ_HIGH = 90;
/** Fuzzy matching needs this many letters on both sides, as in the pipeline. */
const FUZZY_MIN_KEY = 4;
const COUNTRY_GROUP: Readonly<Record<string, string>> = { HK: "CN", MO: "CN", TW: "CN", KP: "KR" };
const NO_FUZZY_HIGH: ReadonlySet<string> = new Set(["VN"]);

export type DishTier = "exact" | "alias" | "fuzzy_high" | "partial";
const TIER_RANK: Record<DishTier, number> = { exact: 1, alias: 2, fuzzy_high: 3, partial: 4 };
export const CONFIDENT_TIERS: ReadonlySet<DishTier> = new Set(["exact", "alias", "fuzzy_high"]);

/** The `dishes` columns the search reads. */
export interface DishRow {
  dish_id: string;
  canonical_name: string;
  variant_label: string | null;
  country_code: string | null;
}

/** The `dish_aliases` columns the search reads. Alias text is a search key only; it is never returned. */
export interface DishAliasRow {
  dish_id: string;
  alias: string;
}

interface IndexedDish {
  readonly row: DishRow;
  readonly order: number;
  readonly nameKey: string;
  readonly altKeys: ReadonlySet<string>;
  /** Normalised strings for fuzzy scoring (names and aliases with >= 4 letters). */
  readonly fuzzyStrings: readonly string[];
  /** Normalised names and aliases for type-ahead. */
  readonly prefixStrings: readonly string[];
}

export interface DishIndex {
  readonly dishes: readonly IndexedDish[];
  readonly byId: ReadonlyMap<string, DishRow>;
}

export interface DishHit {
  dishId: string;
  tier: DishTier;
}

export interface DishSearchResult {
  results: DishHit[];
  /** True when at least one result is exact, alias or fuzzy_high: no LLM lookup is needed (AC-08-07). */
  confident: boolean;
}

function canon(code: string | null | undefined): string | null {
  return code ? (COUNTRY_GROUP[code] ?? code) : null;
}

/** Build the search index once per catalog load. Dishes keep the order given (the loader sorts by dish id). */
export function buildDishIndex(dishes: readonly DishRow[], aliases: readonly DishAliasRow[]): DishIndex {
  const aliasesOf = new Map<string, string[]>();
  for (const a of aliases) {
    const list = aliasesOf.get(a.dish_id) ?? [];
    list.push(a.alias);
    aliasesOf.set(a.dish_id, list);
  }
  const indexed = dishes.map((row, order): IndexedDish => {
    const alt = variantsOf(row.canonical_name);
    if (row.variant_label) for (const v of variantsOf(`${row.canonical_name} ${row.variant_label}`)) alt.add(v);
    const own = aliasesOf.get(row.dish_id) ?? [];
    const altKeys = new Set([...alt].map(key));
    for (const a of own) {
      const k = key(a);
      if (k.length > 0) altKeys.add(k);
    }
    const names = [norm(row.canonical_name), norm(stripParens(row.canonical_name))];
    const fuzzyStrings = new Set([...names, ...own.map(norm)].filter((s) => s.replaceAll(" ", "").length >= FUZZY_MIN_KEY));
    const prefixStrings = new Set([...names, ...own.map(norm)].filter(Boolean));
    return {
      row,
      order,
      nameKey: key(row.canonical_name),
      altKeys,
      fuzzyStrings: [...fuzzyStrings],
      prefixStrings: [...prefixStrings],
    };
  });
  return { dishes: indexed, byId: new Map(dishes.map((d) => [d.dish_id, d])) };
}

function startsWithText(s: string, q: string): boolean {
  return s.startsWith(q) || s.includes(` ${q}`) || s.replaceAll(" ", "").startsWith(q.replaceAll(" ", ""));
}

/**
 * Search the catalog for typed text. `homes` are the user's home places (ISO 3166-1 alpha-2): the countries a fuzzy
 * match must agree with. Up to MAX_DISH_RESULTS hits, strongest tier first; within a tier, dishes from the user's
 * homes first, then the higher fuzzy score, then the shorter name.
 */
export function searchDishes(index: DishIndex, text: string, { homes }: { homes: readonly string[] }): DishSearchResult {
  const q = norm(text);
  const qKey = q.replaceAll(" ", "");
  if (qKey.length < MIN_QUERY_LENGTH) return { results: [], confident: false };
  const qKeys = new Set([qKey, ...[...variantsOf(text)].map(key)]);
  const homeGroups = new Set(homes.map(canon));

  const hits: { d: IndexedDish; tier: DishTier; score: number; home: boolean }[] = [];
  for (const d of index.dishes) {
    const country = canon(d.row.country_code);
    const home = country !== null && homeGroups.has(country);
    let tier: DishTier | null = null;
    let score = 100;
    if (d.nameKey === qKey) tier = "exact";
    else if ([...qKeys].some((k) => d.altKeys.has(k))) tier = "alias";
    else {
      const fuzzyAllowed =
        home && qKey.length >= FUZZY_MIN_KEY && !NO_FUZZY_HIGH.has(d.row.country_code ?? "");
      if (fuzzyAllowed) {
        score = Math.max(0, ...d.fuzzyStrings.map((s) => fuzzyScore(q, s)));
        if (score >= FUZZ_HIGH) tier = "fuzzy_high";
      }
      if (tier === null && d.prefixStrings.some((s) => startsWithText(s, q))) {
        tier = "partial";
        score = 0;
      }
    }
    if (tier) hits.push({ d, tier, score, home });
  }

  hits.sort(
    (a, b) =>
      TIER_RANK[a.tier] - TIER_RANK[b.tier] ||
      Number(b.home) - Number(a.home) ||
      b.score - a.score ||
      a.d.row.canonical_name.length - b.d.row.canonical_name.length ||
      a.d.order - b.d.order,
  );
  const results = hits.slice(0, MAX_DISH_RESULTS).map((h) => ({ dishId: h.d.row.dish_id, tier: h.tier }));
  return { results, confident: results.some((r) => CONFIDENT_TIERS.has(r.tier)) };
}
