import "server-only";

/**
 * Which catalog native name a dish shows (issue 365, docs/features/08-ai.md AC-08-27). One chooser for every
 * surface: the card's enrichment (`bestCatalogNative`, ../ai/enrich/enrich.ts) and a romanised search match
 * (../search/dishes.ts) pick the same row.
 *
 * The pipeline publishes the display order as `dish_search_names.native_rank` (1 = show this one; 11, AC-11-63), so
 * the app holds no country-to-language table. The chosen row is the one with the lowest rank whose name is not the
 * English name again. Rows without a rank (a catalog published before the issue 365 migration) come after ranked rows,
 * ordered by source (`CATALOG_NATIVE_SOURCES`), then language tag, then name, both by code point: the choice never
 * depends on database row order.
 */
import { key } from "../search/text";

/** Catalog native-name sources in the fallback order used when rows carry no `native_rank` (AC-08-27). */
export const CATALOG_NATIVE_SOURCES = ["catalog", "wikidata", "worldcuisines", "llm_draft"] as const;
export type CatalogNativeSource = (typeof CATALOG_NATIVE_SOURCES)[number];

export interface NativeNameCandidate {
  readonly name: string;
  readonly lang: string | null;
  readonly source?: string | null;
  readonly nativeRank?: number | null;
}

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function sourceIndex(source: string | null | undefined): number {
  const i = (CATALOG_NATIVE_SOURCES as readonly (string | null | undefined)[]).indexOf(source);
  return i === -1 ? CATALOG_NATIVE_SOURCES.length : i;
}

function hasRank(n: NativeNameCandidate): n is NativeNameCandidate & { nativeRank: number } {
  return typeof n.nativeRank === "number" && Number.isFinite(n.nativeRank);
}

/** The published display order: ranked rows by rank, then unranked rows by source, language tag and name. */
export function compareNativeNames(a: NativeNameCandidate, b: NativeNameCandidate): number {
  const ra = hasRank(a);
  const rb = hasRank(b);
  if (ra && rb && a.nativeRank !== b.nativeRank) return a.nativeRank - b.nativeRank;
  if (ra !== rb) return ra ? -1 : 1;
  return (
    sourceIndex(a.source) - sourceIndex(b.source) ||
    byCodePoint(a.lang ?? "\uffff", b.lang ?? "\uffff") ||
    byCodePoint(a.name, b.name)
  );
}

/**
 * The native name a dish shows: the first in the published order that is not blank and not spelled like the
 * English name (same search key). `requireLang` drops rows without a language tag (the card needs one). Null when
 * none is left.
 */
export function chooseCatalogNative<T extends NativeNameCandidate>(
  englishName: string,
  names: readonly T[] | undefined,
  options: { readonly requireLang?: boolean } = {},
): T | null {
  const englishKey = key(englishName);
  const usable = (names ?? []).filter(
    (n) => n.name.trim() !== "" && (!options.requireLang || Boolean(n.lang)) && key(n.name) !== englishKey,
  );
  return usable.slice().sort(compareNativeNames)[0] ?? null;
}
