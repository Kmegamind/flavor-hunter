import "server-only";

import type { Dish } from "../../../engine/types";
import { versionGivesDescription, versionLine } from "../../../features/dish-card/version";
import { placeName, type PlaceIndex } from "../../places/places";
import { chooseCatalogNative, type CatalogNativeSource } from "../../catalog/native-name";
import { cacheKeyHash, cacheRef, type AiCacheStore, type CacheRef } from "../cache";
import { AI_CACHE_TTL_MS, AI_MODEL_ID, type AiOutcome } from "../config";
import type { DishFacts } from "../prompt";
import type { AiRequest, AiResult } from "../run";
import type { OutputSchema } from "../schema";
import { checkNativeName, descriptionCheck, type DescriptionVerdict } from "./validate";

/**
 * AI enrichment of Swipe cards: native-script names and a one-line neutral description (issue #98;
 * docs/features/08-ai.md AC-08-21 to AC-08-23, AC-08-06; 03-swipe.md AC-03-22).
 *
 *   POST /api/enrich  `{ dishIds }` (1-10, the Swipe batch)  ->  `{ enrichment: [{ dishId, nativeName, description }] }`
 *
 * The Swipe screen shows catalog text at once and asks for the batch's enrichment when the batch is shown; the
 * answer updates the cards in place (no loader). Only dishes getEligibleDishes(userId, "swipe") hands out are
 * enriched (AC-07-17).
 *
 * Native names: a catalog native name (`dish_search_names`, kind `native`; Wikidata first, then the other catalog
 * sources) always wins; the model is asked for one only when the catalog has none (AC-08-21). Descriptions: the
 * catalog has no description text (cards show "A main dish from ..."), so every dish asks for one. Every answer is
 * checked (./validate.ts, AC-08-22); a failing part is dropped and the card keeps its catalog text. A version whose
 * note reads as a sentence already has its description (AC-03-06, chooseCardText): it is left out of the model call
 * when the catalog has its native name; otherwise it is sent for its native name only, its facts marked
 * `needsDescription: false`, and any description that comes back is dropped unjudged. The instructions stay unchanged
 * (they are part of every dish's cache key); the extra fact changes only these dishes' keys.
 *
 * One call per batch (AC-08-23): the dishes not in the shared cache go to the model together. Results are cached per
 * dish in the shared `ai_cache` (kind `enrich`, no user id, 90 days; AC-08-06), so the next user's batch with the
 * same dish costs nothing. Generated text is marked `source: "generated"` in the answer, and lives only in
 * `ai_cache` rows of kind `enrich`, so it can be removed by deleting those rows.
 */

export const MAX_ENRICH_DISHES = 10;
const MAX_DISH_ID = 100;
const MAX_PROMPT_INGREDIENTS = 6;

// Catalog native-name sources in the fallback order without `native_rank` (AC-08-27; the chooser is shared with search).
export { CATALOG_NATIVE_SOURCES, type CatalogNativeSource } from "../../catalog/native-name";

export interface CatalogNativeName {
  readonly name: string;
  readonly lang: string | null;
  readonly source: CatalogNativeSource;
  /** `dish_search_names.native_rank` (1 = show this one, AC-11-63); null or absent on rows published before issue 365. */
  readonly nativeRank?: number | null;
}

export type EnrichItem = { ref: string; native_name: string | null; lang: string | null; description: string };
export type EnrichOutput = { dishes: EnrichItem[] };

/**
 * JSON Schema the model's answer must match (AC-08-05). Cast as in ../lookup/lookup.ts: Ajv's schema type does not
 * model required nullable fields; enrich.test.ts checks the shape.
 */
export const ENRICH_SCHEMA = {
  type: "object",
  properties: {
    dishes: {
      type: "array",
      maxItems: MAX_ENRICH_DISHES,
      items: {
        type: "object",
        properties: {
          ref: { type: "string", maxLength: 8 },
          native_name: { type: "string", maxLength: 120, nullable: true },
          lang: { type: "string", maxLength: 40, nullable: true },
          description: { type: "string", maxLength: 400 },
        },
        required: ["ref", "native_name", "lang", "description"],
        additionalProperties: false,
      },
    },
  },
  required: ["dishes"],
  additionalProperties: false,
} as unknown as OutputSchema<EnrichOutput>;

/** Fixed task instructions (prompt version 1). The user message carries only the dish facts listed in it. */
export const ENRICH_INSTRUCTIONS = `You write short catalog text for dishes in a food app, like a careful food writer.
The user message has "dishes". Answer every dish with its "ref".
"description": one neutral line, 1 or 2 sentences and at most 30 words, that says what the dish is: its main ingredients and how it is made or served. Use only the facts given ("name", "place", "region", "course", "ingredients"); do not invent history or health claims. Do not speak to the reader and do not write "we" or "our".
"native_name" and "lang": only when "needsNativeName" is true, the dish's usual name in the main language of its place, written in that language's own script, with the BCP 47 tag of that name (for example th, ko, ja, zh-Hant). If the usual name is the English name itself, or you are not sure, or "needsNativeName" is false, give null for both.
Never mention scores, percentages, algorithms, AI, models, vectors or match rates.
Describe every food culture with respect: never call food exotic, strange, weird, bizarre, surprising or an acquired taste.`;

export interface EnrichDeps {
  /** The signed-in user's id, or null. */
  userId(): Promise<string | null>;
  /** The dishes getEligibleDishes(userId, "swipe") hands out, by id. */
  eligibleDishes(userId: string): Promise<ReadonlyMap<string, Dish>>;
  /** Catalog native names of these dishes (`dish_search_names`, kind `native`). */
  catalogNativeNames(dishIds: readonly string[]): Promise<ReadonlyMap<string, readonly CatalogNativeName[]>>;
  places(): Promise<PlaceIndex>;
  /** The shared AI cache (`ai_cache`), one row per dish. */
  cache: AiCacheStore;
  now(): Date;
  /**
   * One AI call (runAiCall in the app, a mock in tests); `judge` sets the logged outcome (ok / banned_term / invalid)
   * and the event's check counts; `unchecked` are the counts for a call whose reply is never judged (AC-08-29).
   */
  ai(
    request: AiRequest<EnrichOutput>,
    judge: (data: EnrichOutput) => EnrichJudgement,
    unchecked: EnrichCheckProps,
  ): Promise<AiResult<EnrichOutput>>;
  /** Logs one cached `ai_call` when every dish came from the cache (no call made). */
  logCacheHit(userId: string, model: string): Promise<void>;
}

export interface Enrichment {
  readonly dishId: string;
  /** The native name to show, from the catalog or generated, or null: the card shows none. */
  readonly nativeName: { readonly text: string; readonly lang: string; readonly source: CatalogNativeSource | "generated" } | null;
  /** A generated description that passed every check, or null: the card keeps its catalog text. */
  readonly description: { readonly text: string; readonly source: "generated" } | null;
}

/** A checked generated result for one dish, as cached. */
type Generated = { nativeName: { text: string; lang: string } | null; description: string };

interface Prepared {
  readonly dish: Dish;
  readonly ref: string;
  readonly facts: DishFacts;
  readonly catalogNative: Enrichment["nativeName"];
  readonly cacheRef: CacheRef;
  /** The version note is the card's description (AC-03-06): no AI description is shown for it. */
  readonly describedByVersion: boolean;
}

const englishName = (dish: Dish) => dish.canonicalName;

/**
 * The catalog native name the card shows (AC-08-27): the lowest `native_rank` that is not the English name again
 * (shared chooser, the same row a romanised search match shows). None for a dish marked `nativeNameNone`.
 */
function bestCatalogNative(dish: Dish, names: readonly CatalogNativeName[] | undefined): Enrichment["nativeName"] {
  if (dish.nativeNameNone === true) return null;
  const best = chooseCatalogNative(englishName(dish), names, { requireLang: true });
  return best ? { text: best.name.trim(), lang: best.lang!, source: best.source } : null;
}

function ingredients(dish: Dish): string[] {
  const g = dish.flavourGrammar;
  const names = [...g.base, ...g.body, ...g.accent].map((i) => i.ingredient.trim().toLowerCase()).filter(Boolean);
  return [...new Set(names)].slice(0, MAX_PROMPT_INGREDIENTS);
}

/**
 * Checks one generated item for a dish: the parts that pass, and the worst verdict (for the logged outcome). With
 * `needsDescription` false (AC-03-06) the description is not used: it is kept empty and not judged.
 */
function checkItem(
  item: Pick<EnrichItem, "native_name" | "lang" | "description">,
  dish: Dish,
  needsNativeName: boolean,
  needsDescription = true,
): { generated: Generated | null; verdict: DescriptionVerdict; codes: string[] } {
  const description = needsDescription ? item.description.trim().replace(/\s+/g, " ") : "";
  const { verdict, rule } = needsDescription ? descriptionCheck(item.description) : { verdict: "ok" as const, rule: null };
  const codes: string[] = [];
  let nativeName: Generated["nativeName"] = null;
  let nativeVerdict: DescriptionVerdict = "ok";
  if (needsNativeName && (item.native_name !== null || item.lang !== null)) {
    const check = checkNativeName({ name: item.native_name, lang: item.lang }, englishName(dish));
    if (check.ok) nativeName = { text: check.name, lang: check.lang };
    else {
      codes.push(`native_name.${check.why}`);
      // AC-08-29: an echoed English name has the same result as no native name, so it does not mark the call invalid
      if (check.why !== "same_as_english") nativeVerdict = "invalid";
    }
  }
  if (rule) codes.push(`description.${rule}`);
  const worst = verdict !== "ok" ? verdict : nativeVerdict;
  return { generated: verdict === "ok" ? { nativeName, description } : null, verdict: worst, codes };
}

/** Counts on an uncached enrich `ai_call` event (AC-08-29): fixed check codes and numbers, never model text or ids. */
export type EnrichCheckProps = { items: number; items_failed: number; failed_checks: Record<string, number> };
export type EnrichJudgement = { outcome: AiOutcome; eventProps: EnrichCheckProps };

/** Counted in `failed_checks` only, not in `items_failed` (AC-08-29). */
const NOT_A_FAILURE = "native_name.same_as_english";

const WORST: Record<DescriptionVerdict, number> = { ok: 0, invalid: 1, banned_term: 2 };

/** A cached row, checked again like a fresh answer (a row that no longer passes is a miss). */
function fromCache(output: unknown, p: Prepared): Generated | null {
  if (typeof output !== "object" || output === null) return null;
  const o = output as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const description = str(o.description);
  if (description === null) return null;
  return checkItem({ native_name: str(o.native_name), lang: str(o.lang), description }, p.dish, p.facts.needsNativeName === true, p.facts.needsDescription !== false).generated;
}

/** The enrichment of each eligible requested dish, in request order. */
export async function buildEnrichment(userId: string, dishIds: readonly string[], deps: EnrichDeps): Promise<Enrichment[]> {
  const eligible = await deps.eligibleDishes(userId);
  const dishes = [...new Set(dishIds)]
    .slice(0, MAX_ENRICH_DISHES)
    .map((id) => eligible.get(id))
    .filter((d): d is Dish => d !== undefined);
  if (dishes.length === 0) return [];

  const [places, native] = await Promise.all([deps.places(), deps.catalogNativeNames(dishes.map((d) => d.dishId))]);
  const prepared: Prepared[] = dishes.map((dish, i) => {
    const catalogNative = bestCatalogNative(dish, native.get(dish.dishId));
    const facts: DishFacts = {
      ref: String(i + 1),
      name: englishName(dish),
      place: placeName(places, dish.countryCode) ?? dish.region,
      region: dish.region,
      course: dish.mealRole,
      ingredients: ingredients(dish),
      // AC-08-27: a dish the catalog marks as having no native name is never asked for one (AC-08-21)
      needsNativeName: catalogNative === null && dish.nativeNameNone !== true,
    };
    // The version note is the card's description (AC-03-06): do not ask for one. Only set when false, so the cache
    // key of every other dish keeps its facts.
    const describedByVersion = versionGivesDescription(versionLine(dish));
    if (describedByVersion) facts.needsDescription = false;
    // Per dish, shared across users (AC-08-06). The ref is left out so the key does not depend on batch order.
    const keyFacts = { ...facts, ref: undefined };
    const keyHash = cacheKeyHash({ kind: "enrich", instructions: ENRICH_INSTRUCTIONS, key: { dishId: dish.dishId, facts: keyFacts } });
    return { dish, ref: String(i + 1), facts, catalogNative, cacheRef: cacheRef("enrich", userId, keyHash), describedByVersion };
  });
  // Dishes with nothing to ask the model for: the version note is the description and the catalog has the native name.
  const nothingToAsk = (p: Prepared) => p.describedByVersion && p.catalogNative !== null;

  const generated = new Map<string, Generated>();
  let cachedModel: string | null = null;
  for (const p of prepared) {
    if (nothingToAsk(p)) continue;
    try {
      const hit = await deps.cache.read(p.cacheRef, deps.now());
      const checked = hit ? fromCache(hit.output, p) : null;
      if (checked) {
        generated.set(p.ref, checked);
        cachedModel = hit!.model;
      }
    } catch {
      console.error("ai_cache: read failed (kind=enrich)");
    }
  }

  const missing = prepared.filter((p) => !generated.has(p.ref) && !nothingToAsk(p));
  const byRef = new Map(prepared.map((p) => [p.ref, p]));
  if (missing.length > 0) {
    const judge = (data: EnrichOutput): EnrichJudgement => {
      let worst: DescriptionVerdict = "ok";
      const answered = new Set<string>();
      const failedChecks: Record<string, number> = {};
      const count = (code: string) => {
        failedChecks[code] = (failedChecks[code] ?? 0) + 1;
      };
      let itemsFailed = 0;
      // AC-08-29: the counted answer for a sent dish is the one the card shows and caches: the first item for its ref
      // whose description passes, or else the first item. Items for refs not sent (outside the batch or served from
      // the cache) add no counts and do not set the outcome.
      const counted = new Map<string, ReturnType<typeof checkItem>>();
      for (const item of data.dishes) {
        const p = byRef.get(item.ref);
        if (!p || !missing.includes(p)) continue;
        const prev = counted.get(item.ref);
        if (prev && prev.generated !== null) continue;
        const check = checkItem(item, p.dish, p.facts.needsNativeName === true, p.facts.needsDescription !== false);
        if (!prev || check.generated !== null) counted.set(item.ref, check);
      }
      for (const [ref, { verdict, codes }] of counted) {
        answered.add(ref);
        if (WORST[verdict] > WORST[worst]) worst = verdict;
        codes.forEach(count);
        if (codes.some((c) => c !== NOT_A_FAILURE)) itemsFailed += 1;
      }
      for (const p of missing) {
        if (answered.has(p.ref)) continue;
        count("item.missing");
        itemsFailed += 1;
      }
      return { outcome: worst, eventProps: { items: missing.length, items_failed: itemsFailed, failed_checks: failedChecks } };
    };
    const result = await deps.ai(
      {
        kind: "enrich",
        instructions: ENRICH_INSTRUCTIONS,
        context: { dishes: missing.map((p) => p.facts) },
        schema: ENRICH_SCHEMA,
        fallback: { dishes: [] },
      },
      judge,
      { items: missing.length, items_failed: 0, failed_checks: {} },
    );
    if (result.ok) {
      for (const item of result.data.dishes) {
        const p = byRef.get(item.ref);
        if (!p || generated.has(item.ref) || !missing.includes(p)) continue;
        const { generated: checked } = checkItem(item, p.dish, p.facts.needsNativeName === true, p.facts.needsDescription !== false);
        if (!checked) continue;
        generated.set(p.ref, checked);
        try {
          const expiresAt = new Date(deps.now().getTime() + AI_CACHE_TTL_MS.enrich);
          const output = { native_name: checked.nativeName?.text ?? null, lang: checked.nativeName?.lang ?? null, description: checked.description };
          await deps.cache.write(p.cacheRef, { output, model: AI_MODEL_ID }, expiresAt);
        } catch {
          console.error("ai_cache: write failed (kind=enrich)");
        }
      }
    }
  } else if (cachedModel !== null) {
    try {
      await deps.logCacheHit(userId, cachedModel);
    } catch {
      console.error("ai_call cache-hit log failed (kind=enrich)");
    }
  }

  return prepared.map((p): Enrichment => {
    const g = generated.get(p.ref);
    // AC-08-27: a `nativeNameNone` dish shows no native name, not even one generated into an older cache row
    const generatedNative = g?.nativeName && p.dish.nativeNameNone !== true ? { ...g.nativeName, source: "generated" as const } : null;
    const nativeName = p.catalogNative ?? generatedNative;
    const description = g && !p.describedByVersion && g.description ? { text: g.description, source: "generated" as const } : null;
    return { dishId: p.dish.dishId, nativeName, description };
  });
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const isDishId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_DISH_ID;

/** POST /api/enrich. 401 signed out, 400 bad body, 503 when the user's data cannot be read (no internals). */
export async function enrichResponse(request: Request, deps: EnrichDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const dishIds = typeof body === "object" && body !== null ? (body as Record<string, unknown>).dishIds : undefined;
  if (!Array.isArray(dishIds) || dishIds.length === 0 || dishIds.length > MAX_ENRICH_DISHES || !dishIds.every(isDishId)) {
    return json({ error: "bad_request" }, 400);
  }
  try {
    return json({ enrichment: await buildEnrichment(userId, dishIds, deps) });
  } catch (err) {
    console.error("enrich failed", err instanceof Error ? err.name : "unknown");
    return json({ error: "enrich_unavailable" }, 503);
  }
}
