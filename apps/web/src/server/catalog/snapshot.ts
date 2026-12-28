import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { parseEngineConfig, type EngineConfig } from "../../engine/profile/config";
import type { MealGroup, RegionPriorRow } from "../../engine/profile/types";
import {
  DIETARY_RULES,
  DIETARY_STATUSES,
  FLAVOUR_DIMENSIONS,
  MEAL_ROLES,
  ORIGIN_KINDS,
  type DietaryStatus,
  type DishOrigin,
  type DishTaste,
  type OriginKind,
  type DietaryStatuses,
  type Dish,
  type FlavourDimension,
  type FlavourGrammar,
  type FlavourVector,
  type GrammarIngredient,
  type MealRole,
} from "../../engine/types";
import { createAdminClient } from "../supabase/admin";

/**
 * The server's catalog snapshot (issue #49): the catalog tables (supabase/migrations/20261218140000_app_catalog_tables
 * .sql) and the active `engine_config` row, read once per engine_version into the engine's types and kept in memory
 * per server instance. This is the only place recommendation reads the catalog.
 *
 * Every request asks the database for the active engine_version (one small row); the full catalog is read again only
 * when that version changes. A pipeline load that changes dishes without a new engine_version is picked up when the
 * server instance restarts.
 *
 * Dietary safety: a rule with no `dish_dietary` row, or with a status this code does not know, becomes `unknown`,
 * which the eligibility function never treats as compatible (docs/features/07-dietary-safety.md).
 */

/** The shared, read-only catalog the engine runs on. Never mutate it: every request in this instance shares it. */
export interface CatalogSnapshot {
  /** The active engine_config version; stored with every pick and profile snapshot. */
  readonly engineVersion: string;
  readonly engineConfig: EngineConfig;
  /** Every catalog dish, ordered by dish_id. Eligibility still has to filter them per user. */
  readonly dishes: readonly Dish[];
  readonly dishById: ReadonlyMap<string, Dish>;
  /** Region prior rows that have a mean (rows without one fall back to the neutral prior in the profile). */
  readonly regionPriors: readonly RegionPriorRow[];
  /** Milliseconds the source took to read and build this snapshot. */
  readonly loadMs: number;
}

/** A `dishes` row with its embedded `dish_dietary` rows, as the Data API returns it. */
export interface DishRow {
  readonly dish_id: string;
  readonly concept_id: string;
  readonly source: string;
  readonly batch: string | null;
  readonly canonical_name: string;
  readonly variant_label: string | null;
  /** One line on what sets this version apart (AC-11-44); null when none was delivered. */
  readonly version_note: string | null;
  readonly region: string;
  readonly subregion: string | null;
  readonly country_code: string | null;
  readonly meal_role: string;
  readonly is_gated: boolean;
  readonly is_eligible_after_consensus: boolean;
  readonly rating_source: string;
  readonly label_version: string;
  readonly hidden_ingredient_risks: string | null;
  readonly flavour_grammar: unknown;
  readonly numbing_level: number | null;
  readonly make_time_min: number | null;
  readonly home_make_difficulty: number | null;
  readonly eat_out_us: number | null;
  /** AC-11-41 (migration 20261226235000_region_tile_hue.sql); absent on a row read before that column. */
  readonly region_tile_hue?: number | null;
  /** AC-11-63 (issue 365 migration); absent on a row read before that column, which maps to false. */
  readonly native_name_none?: boolean | null;
  readonly dish_dietary: readonly { readonly rule: string; readonly status: string }[];
  readonly [dimension: string]: unknown;
}

export interface RegionPriorDbRow {
  readonly region: string;
  readonly meal_group: string;
  readonly dimension: string;
  readonly prior_mean: number | null;
  readonly prior_sd: number | null;
}

/** Everything one snapshot is built from. */
export interface CatalogRows {
  readonly engineConfig: { readonly version: string; readonly config: unknown };
  readonly dishes: readonly DishRow[];
  readonly regionPriors: readonly RegionPriorDbRow[];
}

/** Where the cache reads from: the database in the app, a fake in unit tests. */
export interface CatalogSource {
  /** The version of the active engine_config row. */
  activeEngineVersion(): Promise<string>;
  /** Read the whole catalog and the active configuration. */
  load(): Promise<CatalogSnapshot>;
}

export class CatalogSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogSnapshotError";
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Row mapping (pure)

const STATUS_SET: ReadonlySet<string> = new Set(DIETARY_STATUSES);
const MEAL_ROLE_SET: ReadonlySet<string> = new Set(MEAL_ROLES);
const DIMENSION_SET: ReadonlySet<string> = new Set(FLAVOUR_DIMENSIONS);
const GRAMMAR_TIERS = ["base", "body", "accent"] as const;

function bad(dishId: string, what: string): never {
  throw new CatalogSnapshotError(`catalog dish ${dishId}: ${what}`);
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function unit(dishId: string, column: string, x: unknown): number {
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 1) bad(dishId, `${column} must be a number in 0-1`);
  return x;
}

function smallInt<T extends number>(dishId: string, column: string, x: unknown, min: number, max: number): T | null {
  if (x === null || x === undefined) return null;
  if (typeof x !== "number" || !Number.isInteger(x) || x < min || x > max) {
    bad(dishId, `${column} must be an integer in ${min}-${max} or null`);
  }
  return x as T;
}

function grammarItem(dishId: string, raw: unknown): GrammarIngredient {
  if (!isRecord(raw) || typeof raw.ingredient !== "string") bad(dishId, "flavour_grammar item without an ingredient");
  const prominence = typeof raw.prominence === "number" && Number.isFinite(raw.prominence) ? raw.prominence : 0;
  const drives = Array.isArray(raw.drives)
    ? (raw.drives.filter((d) => typeof d === "string" && DIMENSION_SET.has(d)) as FlavourDimension[])
    : [];
  // Same rule as the dish_ingredients mart: only an explicit `true` makes an ingredient optional.
  return { ingredient: raw.ingredient, prominence, drives, optional: raw.optional === true };
}

function grammarFromJson(dishId: string, raw: unknown): FlavourGrammar {
  if (!isRecord(raw)) bad(dishId, "flavour_grammar must be an object");
  const tier = (name: (typeof GRAMMAR_TIERS)[number]) => {
    const items = raw[name];
    return Array.isArray(items) ? items.map((i) => grammarItem(dishId, i)) : [];
  };
  return { base: tier("base"), body: tier("body"), accent: tier("accent") };
}

const ORIGIN_KIND_SET: ReadonlySet<string> = new Set(ORIGIN_KINDS);
const ORIGIN_COLUMNS = ["origin_kind", "inspired_by", "origin_story", "origin_blurb"] as const;

const text = (x: unknown): string | null => (typeof x === "string" && x.trim() !== "" ? x.trim() : null);

/**
 * The origin labels (owner decision 2026-12-20, option B), or undefined when the row has none of the origin columns.
 * Display only, so an unknown kind or a malformed code is dropped rather than failing the catalog.
 */
function originFromRow(row: DishRow): DishOrigin | undefined {
  if (!ORIGIN_COLUMNS.some((c) => c in row)) return undefined;
  const kind = row.origin_kind;
  const codes = Array.isArray(row.inspired_by) ? row.inspired_by : [];
  return {
    kind: typeof kind === "string" && ORIGIN_KIND_SET.has(kind) ? (kind as OriginKind) : null,
    inspiredBy: codes.flatMap((c) => (typeof c === "string" && c.trim() !== "" ? [c.trim().toUpperCase()] : [])),
    story: text(row.origin_story),
    blurb: text(row.origin_blurb),
  };
}

const CHINA_TIERS: ReadonlySet<string> = new Set(["everyday", "well_known", "regional", "rare"]);
const nonEmpty = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
const finite01 = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1;

/**
 * The taste-model fields (12) of a row, or undefined when any of them is missing or malformed: the dish then has no
 * taste row and is hidden on Swipe and Today (issue 266, owner answer 3: null layer-3 fields hide the dish). Other
 * surfaces are unaffected. `meal_eligible` arrives with issue 281.
 */
function tasteFromRow(row: DishRow): DishTaste | undefined {
  const r = row as Record<string, unknown>;
  const text = ["pattern", "carrier", "crisp_element", "main_ingredient", "main_seasoned", "eat_format"] as const;
  if (!text.every((c) => nonEmpty(r[c]))) return undefined;
  if (typeof r.meal_eligible !== "boolean" || typeof r.is_common_version !== "boolean") return undefined;
  // Issue 284 (AC-11-53): the shown common version; a present non-boolean hides the dish. A row shape without the
  // column at all (written before migration 20261225400000) leaves it absent (DishTaste.shownCommonVersion).
  const shown = r.shown_common_version;
  if (shown !== undefined && typeof shown !== "boolean") return undefined;
  const sources = r.flavour_sources;
  if (!isRecord(sources) || !Object.values(sources).every(finite01)) return undefined;
  if (!finite01(r.pop_global)) return undefined;
  const popHomeCn = r.pop_home_cn ?? null;
  if (popHomeCn !== null && !finite01(popHomeCn)) return undefined;
  const tier = r.china_tier ?? null;
  if (tier !== null && !(typeof tier === "string" && CHINA_TIERS.has(tier))) return undefined;
  const numbing = r.numbing ?? row.numbing_level ?? 0;
  if (typeof numbing !== "number" || !Number.isInteger(numbing) || numbing < 0 || numbing > 2) return undefined;
  return Object.freeze({
    mealEligible: r.meal_eligible,
    isCommonVersion: r.is_common_version,
    ...(shown === undefined ? {} : { shownCommonVersion: shown }),
    pattern: r.pattern as string,
    carrier: r.carrier as string,
    crispElement: r.crisp_element as string,
    mainIngredient: r.main_ingredient as string,
    mainSeasoned: r.main_seasoned as string,
    eatFormat: r.eat_format as string,
    numbing,
    flavourSources: Object.freeze({ ...(sources as Record<string, number>) }),
    popGlobal: r.pop_global,
    popHomeCn: popHomeCn as number | null,
    chinaTier: tier as DishTaste["chinaTier"],
  });
}

function dietaryFromRows(rows: DishRow["dish_dietary"] | null | undefined): DietaryStatuses {
  const found = new Map<string, string>();
  for (const r of rows ?? []) found.set(r.rule, r.status);
  // Missing or unrecognised -> unknown: hidden from anyone with the rule, never compatible.
  return Object.fromEntries(
    DIETARY_RULES.map((rule) => {
      const s = found.get(rule);
      return [rule, s !== undefined && STATUS_SET.has(s) ? (s as DietaryStatus) : "unknown"];
    }),
  ) as DietaryStatuses;
}

/** One `dishes` row (with its `dish_dietary` rows) as the engine's Dish. Throws on a row the engine cannot use. */
export function dishFromRow(row: DishRow): Dish {
  const id = row.dish_id;
  if (row.source !== "catalog") bad(id, `source must be catalog, got ${row.source}`);
  if (!MEAL_ROLE_SET.has(row.meal_role)) bad(id, `unknown meal_role ${row.meal_role}`);
  const flavour = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, unit(id, d, row[d])])) as FlavourVector;
  const origin = originFromRow(row);
  const taste = tasteFromRow(row);
  return {
    ...(origin ? { origin } : {}),
    ...(taste ? { taste } : {}),
    dishId: id,
    conceptId: row.concept_id,
    source: "catalog",
    batch: row.batch,
    canonicalName: row.canonical_name,
    variantLabel: row.variant_label,
    // AC-11-44: a missing column or a blank note is no note, so no card draws an empty line.
    versionNote: text(row.version_note),
    region: row.region,
    subregion: row.subregion,
    countryCode: row.country_code,
    mealRole: row.meal_role as MealRole,
    isGated: row.is_gated,
    isEligibleAfterConsensus: row.is_eligible_after_consensus,
    ratingSource: row.rating_source,
    labelVersion: row.label_version,
    flavour,
    dietary: dietaryFromRows(row.dish_dietary),
    hiddenIngredientRisks: row.hidden_ingredient_risks,
    flavourGrammar: grammarFromJson(id, row.flavour_grammar),
    numbingLevel: smallInt<0 | 1 | 2>(id, "numbing_level", row.numbing_level, 0, 2),
    makeTimeMin: smallInt<number>(id, "make_time_min", row.make_time_min, 1, 1440),
    homeMakeDifficulty: smallInt<0 | 1 | 2 | 3>(id, "home_make_difficulty", row.home_make_difficulty, 0, 3),
    eatOutUs: smallInt<1 | 2 | 3 | 4 | 5>(id, "eat_out_us", row.eat_out_us, 1, 5),
    // AC-11-41: absent only on a row shape read before the column (migration 20261226235000)
    ...("region_tile_hue" in row ? { regionTileHue: tileHueFromRow(row.region_tile_hue) } : {}),
    // AC-08-27: true only when the catalog says so; a missing column (catalog before issue 365) is false
    nativeNameNone: row.native_name_none === true,
  };
}

/**
 * `dishes.region_tile_hue` (AC-11-41): an integer 0-359, else null (the tile then hashes the place). Display only, so
 * a bad value never fails the snapshot (the column's check constraint keeps it in range anyway).
 */
export function tileHueFromRow(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 359 ? value : null;
}

function deepFreezeDish(dish: Dish): Dish {
  for (const tier of GRAMMAR_TIERS) {
    for (const item of dish.flavourGrammar[tier]) {
      Object.freeze(item.drives);
      Object.freeze(item);
    }
    Object.freeze(dish.flavourGrammar[tier]);
  }
  Object.freeze(dish.flavourGrammar);
  Object.freeze(dish.flavour);
  Object.freeze(dish.dietary);
  return Object.freeze(dish);
}

/**
 * A dish new after the relabel load (issue 258, AC-11-49): its composition is not reviewed yet, so it is hidden
 * from every user. Its rows are dropped here, before eligibility, Swipe or Today can see them; any other source
 * that is not `catalog` still fails the snapshot in dishFromRow.
 */
export const RELABEL_PENDING_SOURCE = "relabel_pending";

/**
 * The only `dishes.source` a user ever sees (AC-11-49). Server code that reads `public.dishes` by an id the client
 * sent, or by an id stored in the user's own rows, filters on it, so a `relabel_pending` dish is "not found" there too.
 */
export const SHOWN_DISH_SOURCE = "catalog";

/** Build a snapshot from rows already read. Throws on an invalid engine configuration or dish row. */
export function buildCatalogSnapshot(rows: CatalogRows, loadMs: number): CatalogSnapshot {
  const engineConfig = parseEngineConfig(rows.engineConfig.config);
  if (engineConfig.version !== rows.engineConfig.version) {
    throw new CatalogSnapshotError(
      `engine_config row ${rows.engineConfig.version} holds a config with version ${engineConfig.version}`,
    );
  }
  const shown = rows.dishes.filter((r) => r.source !== RELABEL_PENDING_SOURCE).map(dishFromRow);
  // Issue 300 (AC-02-14, AC-03-06): how many shown versions each concept has; relabel_pending rows never count.
  const versions = new Map<string, number>();
  for (const d of shown) versions.set(d.conceptId, (versions.get(d.conceptId) ?? 0) + 1);
  const dishes = Object.freeze(
    shown.map((d) => deepFreezeDish({ ...d, conceptVersionCount: versions.get(d.conceptId) ?? 1 })),
  );
  const dishById = new Map(dishes.map((d) => [d.dishId, d]));
  if (dishById.size !== dishes.length) throw new CatalogSnapshotError("catalog has a duplicate dish_id");
  const regionPriors = Object.freeze(
    rows.regionPriors
      .filter((r) => r.prior_mean !== null)
      .map(
        (r): RegionPriorRow =>
          Object.freeze({
            region: r.region,
            mealGroup: r.meal_group as MealGroup,
            dimension: r.dimension,
            priorMean: r.prior_mean as number,
            priorSd: r.prior_sd,
          }),
      ),
  );
  return Object.freeze({
    engineVersion: engineConfig.version,
    engineConfig,
    dishes,
    dishById,
    regionPriors,
    loadMs,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Cache

export interface CatalogCache {
  /** The snapshot for the active engine_version, loading it if the version changed or nothing is cached yet. */
  get(): Promise<CatalogSnapshot>;
  /** Forget the cached snapshot (tests; a manual refresh). */
  clear(): void;
}

export interface CatalogCacheOptions {
  /** Where load times go; defaults to console.info. */
  readonly log?: (message: string) => void;
}

/**
 * A per-engine_version cache over `source`. Concurrent callers share one load; a failed load is not cached, so the
 * next request tries again.
 */
export function createCatalogCache(source: CatalogSource, options: CatalogCacheOptions = {}): CatalogCache {
  const log = options.log ?? ((m: string) => console.info(m));
  let cached: CatalogSnapshot | null = null;
  let inflight: { version: string; promise: Promise<CatalogSnapshot> } | null = null;

  return {
    async get() {
      const version = await source.activeEngineVersion();
      if (cached?.engineVersion === version) return cached;
      if (inflight?.version === version) return inflight.promise;
      const started = performance.now();
      const promise = source
        .load()
        .then((snapshot) => {
          const ms = Math.round(performance.now() - started);
          log(
            `catalog snapshot loaded: engine_version=${snapshot.engineVersion} dishes=${snapshot.dishes.length} ` +
              `region_priors=${snapshot.regionPriors.length} in ${ms} ms`,
          );
          cached = snapshot;
          return snapshot;
        })
        .finally(() => {
          if (inflight === entry) inflight = null;
        });
      const entry = { version, promise };
      inflight = entry;
      return promise;
    },
    clear() {
      cached = null;
      inflight = null;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Supabase source

/** PostgREST returns at most this many rows per request (supabase/config.jsonc `api.max_rows`). */
const PAGE_SIZE = 1000;

const DISH_COLUMNS = [
  "dish_id",
  "concept_id",
  "source",
  "batch",
  "canonical_name",
  "variant_label",
  // issue 300 (AC-11-44): the version line on Today and Swipe cards
  "version_note",
  "region",
  "subregion",
  "country_code",
  "meal_role",
  "is_gated",
  "is_eligible_after_consensus",
  "rating_source",
  "label_version",
  ...FLAVOUR_DIMENSIONS,
  "hidden_ingredient_risks",
  "flavour_grammar",
  "numbing_level",
  "make_time_min",
  "home_make_difficulty",
  "eat_out_us",
  // dish origins, issue 210 (migration 20261220130000_dish_origins.sql)
  "origin_kind",
  "inspired_by",
  "origin_story",
  "origin_blurb",
  // the taste model (12): layer 3 (issue 258), popularity (issue 259), meal_eligible (issue 281); issue 266
  "is_common_version",
  // issue 284 (AC-11-53, migration 20261225400000_family_common_version.sql)
  "shown_common_version",
  "meal_eligible",
  "pattern",
  "carrier",
  "crisp_element",
  "main_ingredient",
  "main_seasoned",
  "eat_format",
  "numbing",
  "flavour_sources",
  "pop_global",
  "pop_home_cn",
  "china_tier",
  // issue 235 (AC-11-41, migration 20261226235000_region_tile_hue.sql): the tile hue, display only
  "region_tile_hue",
  // issue 365 (AC-08-27, AC-11-63): the catalog says the dish has no native name (migrate before the app deploy)
  "native_name_none",
  "dish_dietary(rule,status)",
].join(",");

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Every row of an ordered query, one page at a time. */
async function readAll<T>(what: string, page: (from: number, to: number) => Page<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new CatalogSnapshotError(`reading ${what} failed: ${error.message}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE_SIZE) return out;
  }
}

async function activeConfigRow(client: SupabaseClient, columns: string) {
  const { data, error } = await client.from("engine_config").select(columns).eq("is_active", true).maybeSingle();
  if (error) throw new CatalogSnapshotError(`reading engine_config failed: ${error.message}`);
  if (!data) throw new CatalogSnapshotError("no active engine_config row: the engine has no configuration to run on");
  return data as unknown as { version: string; config?: unknown };
}

/**
 * The catalog in Supabase. Catalog tables are readable by `authenticated` and `service_role`; the app passes the
 * admin client (no user data is read).
 */
export function supabaseCatalogSource(client: SupabaseClient): CatalogSource {
  return {
    async activeEngineVersion() {
      return (await activeConfigRow(client, "version")).version;
    },
    async load() {
      const started = performance.now();
      const [config, dishes, regionPriors] = await Promise.all([
        activeConfigRow(client, "version,config"),
        readAll<DishRow>("dishes", (from, to) =>
          client.from("dishes").select(DISH_COLUMNS).order("dish_id").range(from, to) as unknown as Page<DishRow>,
        ),
        readAll<RegionPriorDbRow>("region_priors", (from, to) =>
          client
            .from("region_priors")
            .select("region,meal_group,dimension,prior_mean,prior_sd")
            .order("region")
            .order("meal_group")
            .order("dimension")
            .range(from, to) as unknown as Page<RegionPriorDbRow>,
        ),
      ]);
      return buildCatalogSnapshot(
        { engineConfig: { version: config.version, config: config.config }, dishes, regionPriors },
        Math.round(performance.now() - started),
      );
    },
  };
}

let appCache: CatalogCache | null = null;

/** The app's catalog snapshot (admin client, one cache per server instance). Call inside a request. */
export function getCatalogSnapshot(): Promise<CatalogSnapshot> {
  appCache ??= createCatalogCache(supabaseCatalogSource(createAdminClient()));
  return appCache.get();
}
