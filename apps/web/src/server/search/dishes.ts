import "server-only";

/**
 * Catalog dish search (AC-08-07, AC-01-10): the catalog-first half of dish lookup. Pure functions over an
 * in-memory index; catalog.ts loads the index from the `dishes`, `dish_aliases` and `dish_search_names` tables.
 * A dish is found by any of its names in any script (issue 176): English, native names, aliases and generated
 * variants (simplified and traditional Chinese, romanisations).
 *
 * Tiers, strongest first, follow the pipeline matcher (pipeline/src/flavor_pipeline/match/tiers.py, AC-11-06):
 *   exact       the typed text's key equals the dish's name key (case, spacing, accents, punctuation ignored)
 *   alias       it equals one of the dish's other names: bracket-stripped, '/' parts, name + variant label, an
 *               alias from `dish_aliases` (Wikidata labels and native names, WorldCuisines names), or a search
 *               name from `dish_search_names` in any script
 *   fuzzy_high  fuzzy score >= 90 against a Latin-script name or alias AND country agreement: the dish's country is
 *               one of the user's homes (Greater China as one, North and South Korea as one); never for Vietnamese
 *               dishes; never for other scripts (one character off in a Chinese name is another dish)
 *   partial     type-ahead only: a name starts with the typed text, from its start or a later word, spaces ignored
 *               from that point on (issue 173: 'hotpot' finds 'Chongqing hot pot'); scripts written without
 *               spaces match by prefix (two Chinese characters suggest the dish)
 * exact, alias and fuzzy_high are confident matches; when none is found the caller offers the LLM lookup (08).
 * A fuzzy match without country agreement (the pipeline's fuzzy_review) is never returned.
 *
 * Search is an input surface: the user names food they already eat. Results are not recommendations, so they are
 * not filtered by dietary rules (a favourite that breaks a rule is kept as a taste signal, AC-01-16; it is never
 * recommended back, 07).
 */
import { chooseCatalogNative } from "../catalog/native-name";
import { fuzzyScore, isLatin, key, norm, startsAtWord, stripParens, variantsOf } from "./text";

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
  /** The tile hue of the dish's region (AC-11-41); not a search key. Absent or null without one. */
  region_tile_hue?: number | null;
}

/** The `dish_aliases` columns the search reads. Alias text is a search key only; it is never returned. */
export interface DishAliasRow {
  dish_id: string;
  alias: string;
}

/**
 * The `dish_search_names` columns the search reads (issue 175: one row per name of a dish, in any script; `name`
 * as written, `lang` a BCP 47 tag). The index normalises `name` itself, with the same `norm` as the pipeline.
 */
export interface DishSearchNameRow {
  dish_id: string;
  name: string;
  lang: string | null;
  kind: "english" | "native" | "alias" | "variant";
  /** Where the name comes from (`catalog`, `wikidata`, ...): the fallback order without `native_rank` (AC-08-27). */
  source?: string | null;
  /** The published display order of native names (1 = show this one, AC-11-63); null on other kinds. */
  native_rank?: number | null;
}

/** A dish's native name, shown next to the English name when the typed text matched a native name or variant. */
export interface NativeName {
  name: string;
  lang: string | null;
}

/** A normalised name, and the native name to show when the typed text matches it (null: show none). */
interface IndexedName {
  readonly text: string;
  readonly native: NativeName | null;
}

interface IndexedDish {
  readonly row: DishRow;
  readonly order: number;
  readonly nameKey: string;
  /** Keys of the dish's other names, each with the native name to show on a match. */
  readonly altKeys: ReadonlyMap<string, NativeName | null>;
  /** Normalised Latin-script strings for fuzzy scoring (names and aliases with >= 4 letters). */
  readonly fuzzyStrings: readonly string[];
  /** Normalised names in every script for type-ahead, the dish's own name first. */
  readonly prefixNames: readonly IndexedName[];
}

export interface DishIndex {
  readonly dishes: readonly IndexedDish[];
  readonly byId: ReadonlyMap<string, DishRow>;
}

export interface DishHit {
  dishId: string;
  tier: DishTier;
  /** Present only when the typed text matched a native name or a variant of one. */
  native?: NativeName;
}

export interface DishSearchResult {
  results: DishHit[];
  /** True when at least one result is exact, alias or fuzzy_high: no LLM lookup is needed (AC-08-07). */
  confident: boolean;
}

function canon(code: string | null | undefined): string | null {
  return code ? (COUNTRY_GROUP[code] ?? code) : null;
}

function groupByDish<T extends { dish_id: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.dish_id) ?? [];
    list.push(r);
    out.set(r.dish_id, list);
  }
  return out;
}

/**
 * The native name a search name shows: a native name shows itself, a variant in another script (simplified
 * Chinese) shows itself, a romanised variant (pinyin) shows the dish's chosen native name (AC-08-27); others none.
 */
function shownNative(n: DishSearchNameRow, firstNative: NativeName | null): NativeName | null {
  if (n.kind === "native") return { name: n.name, lang: n.lang };
  if (n.kind !== "variant") return null;
  return isLatin(norm(n.name)) ? firstNative : { name: n.name, lang: n.lang };
}

/**
 * Build the search index once per catalog load. Dishes keep the order given (the loader sorts by dish id). Aliases
 * and search names of dishes that are not in `dishes` are ignored.
 */
export function buildDishIndex(
  dishes: readonly DishRow[],
  aliases: readonly DishAliasRow[],
  searchNames: readonly DishSearchNameRow[] = [],
): DishIndex {
  const aliasesOf = groupByDish(aliases);
  const namesOf = groupByDish(searchNames);
  const indexed = dishes.map((row, order): IndexedDish => {
    const nameKey = key(row.canonical_name);
    const alt = variantsOf(row.canonical_name);
    if (row.variant_label) for (const v of variantsOf(`${row.canonical_name} ${row.variant_label}`)) alt.add(v);
    const altKeys = new Map<string, NativeName | null>([...alt].map((v) => [key(v), null]));
    // one key, several names: a native name to show wins over none
    const addAlt = (k: string, native: NativeName | null) => {
      if (k.length > 0 && (!altKeys.has(k) || (altKeys.get(k) === null && native !== null))) altKeys.set(k, native);
    };

    const ownNames = [norm(row.canonical_name), norm(stripParens(row.canonical_name))];
    const names: IndexedName[] = ownNames.map((text) => ({ text, native: null }));
    for (const a of aliasesOf.get(row.dish_id) ?? []) {
      addAlt(key(a.alias), null);
      names.push({ text: norm(a.alias), native: null });
    }
    const searchNamesOfDish = namesOf.get(row.dish_id) ?? [];
    // AC-08-27: the same native name the card shows (lowest native_rank, shared chooser), never the row order
    const first = chooseCatalogNative(
      row.canonical_name,
      searchNamesOfDish.filter((n) => n.kind === "native").map((n) => ({ ...n, nativeRank: n.native_rank })),
    );
    const firstNative = first ? { name: first.name, lang: first.lang } : null;
    for (const n of searchNamesOfDish) {
      const text = norm(n.name);
      const k = text.replaceAll(" ", "");
      // a native name spelled like the English one adds nothing to show
      const native = k === nameKey ? null : shownNative(n, firstNative);
      addAlt(k, native);
      names.push({ text, native });
    }

    const seen = new Set<string>();
    const prefixNames = names.filter((n) => n.text !== "" && !seen.has(n.text) && Boolean(seen.add(n.text)));
    const fuzzyStrings = prefixNames
      .map((n) => n.text)
      .filter((s) => isLatin(s) && s.replaceAll(" ", "").length >= FUZZY_MIN_KEY);
    return { row, order, nameKey, altKeys, fuzzyStrings, prefixNames };
  });
  return { dishes: indexed, byId: new Map(dishes.map((d) => [d.dish_id, d])) };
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
  const qKeys = [...new Set([qKey, ...[...variantsOf(text)].map(key)])];
  const qLatin = isLatin(q);
  const homeGroups = new Set(homes.map(canon));

  const hits: { d: IndexedDish; tier: DishTier; score: number; home: boolean; native: NativeName | null }[] = [];
  for (const d of index.dishes) {
    const country = canon(d.row.country_code);
    const home = country !== null && homeGroups.has(country);
    let tier: DishTier | null = null;
    let score = 100;
    let native: NativeName | null = null;
    const altKey = qKeys.find((k) => d.altKeys.has(k));
    if (d.nameKey === qKey) tier = "exact";
    else if (altKey !== undefined) {
      tier = "alias";
      native = d.altKeys.get(altKey) ?? null;
    } else {
      const fuzzyAllowed =
        home && qLatin && qKey.length >= FUZZY_MIN_KEY && !NO_FUZZY_HIGH.has(d.row.country_code ?? "");
      if (fuzzyAllowed) {
        score = Math.max(0, ...d.fuzzyStrings.map((s) => fuzzyScore(q, s)));
        if (score >= FUZZ_HIGH) tier = "fuzzy_high";
      }
      const prefix = tier === null ? d.prefixNames.find((n) => startsAtWord(n.text, q)) : undefined;
      if (prefix) {
        tier = "partial";
        score = 0;
        native = prefix.native;
      }
    }
    if (tier) hits.push({ d, tier, score, home, native });
  }

  hits.sort(
    (a, b) =>
      TIER_RANK[a.tier] - TIER_RANK[b.tier] ||
      Number(b.home) - Number(a.home) ||
      b.score - a.score ||
      a.d.row.canonical_name.length - b.d.row.canonical_name.length ||
      a.d.order - b.d.order,
  );
  const results = hits.slice(0, MAX_DISH_RESULTS).map(({ d, tier, native }): DishHit => {
    const hit: DishHit = { dishId: d.row.dish_id, tier };
    if (native) hit.native = native;
    return hit;
  });
  return { results, confident: results.some((r) => CONFIDENT_TIERS.has(r.tier)) };
}
