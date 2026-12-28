import "server-only";

import { tileHueFromRow } from "../catalog/snapshot";
import { buildDishIndex, type DishAliasRow, type DishIndex, type DishRow, type DishSearchNameRow } from "./dishes";

/**
 * Reading catalog tables (issue #27, read-only for signed-in users) for search: `dishes`, `dish_aliases` and
 * `dish_search_names` (issue 176). The catalog is the same for every user and changes only when the pipeline
 * loads a new one, so each server process keeps one copy for a few minutes instead of reading ~2,000 dishes per
 * keystroke.
 */

/** The Data API returns at most 1000 rows per select; read in pages of this size. */
export const PAGE_SIZE = 1000;
/** How long one process reuses a catalog read. A pipeline load shows up within this time. */
export const CATALOG_TTL_MS = 10 * 60 * 1000;

type Page = { data: unknown[] | null; error: { message: string; code?: string } | null };

/** A failed catalog read, with the Data API's (or Postgres's) error code. */
class CatalogReadError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
  }
}

/** Error codes for a table that does not exist: PostgREST's schema cache miss, Postgres's undefined_table. */
const MISSING_TABLE = new Set(["PGRST205", "42P01"]);

interface OrderedQuery {
  order(column: string): OrderedQuery;
  range(from: number, to: number): PromiseLike<Page>;
}

/** The slice of the Supabase client readAll uses (a signed-in user's server client in the app). */
export interface CatalogReader {
  from(table: string): { select(columns: string): { order(column: string): OrderedQuery } };
}

/** Every row of a table, ordered by `orderBy` (the primary key, so pages neither skip nor repeat rows). */
export async function readAll<T>(
  client: CatalogReader,
  table: string,
  columns: string,
  orderBy: readonly [string, ...string[]],
): Promise<T[]> {
  const [first, ...rest] = orderBy;
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let query = client.from(table).select(columns).order(first);
    for (const column of rest) query = query.order(column);
    const { data, error } = await query.range(from, from + PAGE_SIZE - 1);
    if (error) throw new CatalogReadError(`reading ${table} failed: ${error.message}`, error.code);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE_SIZE) return out;
  }
}

/**
 * readAll for a catalog table that a newer migration adds (`dish_search_names`, issue 175): until that migration
 * reaches a database, the table reads as empty instead of failing the whole search. Any other error still fails.
 */
export async function readOptional<T>(
  client: CatalogReader,
  table: string,
  columns: string,
  orderBy: readonly [string, ...string[]],
): Promise<T[]> {
  try {
    return await readAll<T>(client, table, columns, orderBy);
  } catch (err) {
    if (!(err instanceof CatalogReadError) || !MISSING_TABLE.has(err.code ?? "")) throw err;
    console.warn(`catalog table ${table} is missing; searching without it`);
    return [];
  }
}

/**
 * Wrap `load` so concurrent and later calls share one result for `ttlMs`. A failed load is forgotten at once, so
 * the next call tries again.
 */
export function cached<T>(load: () => Promise<T>, ttlMs: number, now: () => number = Date.now): () => Promise<T> {
  let entry: { at: number; value: Promise<T> } | null = null;
  return () => {
    if (entry && now() - entry.at <= ttlMs) return entry.value;
    const value = load();
    const mine = { at: now(), value };
    entry = mine;
    value.catch(() => {
      if (entry === mine) entry = null;
    });
    return value;
  };
}

/**
 * The only dish source search shows. A `relabel_pending` dish (issue 258, AC-11-49) is new after the relabel load
 * and its composition is not reviewed yet: it is hidden from every user, so neither it nor its aliases or search
 * names enter the index.
 */
const SEARCHABLE_SOURCE = "catalog";

let reader: CatalogReader | null = null;
const loadDishIndex = cached(async () => {
  const client = reader!;
  const [allDishes, allAliases, allSearchNames] = await Promise.all([
    readAll<DishRow & { source: string }>(
      client,
      "dishes",
      // region_tile_hue: the suggestion row's tile hue (AC-11-41, migration 20261226235000_region_tile_hue.sql)
      "dish_id, canonical_name, variant_label, country_code, region_tile_hue, source",
      ["dish_id"],
    ),
    readAll<DishAliasRow>(client, "dish_aliases", "dish_id, alias", ["dish_id", "alias_norm"]),
    // source + native_rank: which native name a romanised match shows (AC-08-27; migrate before the app deploy)
    readOptional<DishSearchNameRow>(
      client,
      "dish_search_names",
      "dish_id, name, lang, kind, source, native_rank",
      ["dish_id", "name_norm"],
    ),
  ]);
  const dishes = allDishes
    .filter((d) => d.source === SEARCHABLE_SOURCE)
    .map(({ dish_id, canonical_name, variant_label, country_code, region_tile_hue }) => ({
      dish_id,
      canonical_name,
      variant_label,
      country_code,
      region_tile_hue: tileHueFromRow(region_tile_hue),
    }));
  const kept = new Set(dishes.map((d) => d.dish_id));
  const aliases = allAliases.filter((a) => kept.has(a.dish_id));
  const searchNames = allSearchNames.filter((n) => kept.has(n.dish_id));
  return buildDishIndex(dishes, aliases, searchNames);
}, CATALOG_TTL_MS);

/**
 * The dish search index, read with `client` when no fresh copy is cached. Any signed-in user's client will do: the
 * catalog tables have one select policy, the same for every signed-in user.
 */
export function getDishIndex(client: CatalogReader): Promise<DishIndex> {
  reader = client;
  return loadDishIndex();
}
