import "server-only";

import { FLAVOUR_DIMENSIONS, type FlavourDimension, type FlavourGrammar, type GrammarIngredient } from "../../../engine/types";
import type { PlaceIndex } from "../../places/places";
import type { CustomDish, CustomDishInput } from "../../repos/onboarding";
import { searchDishes, type DishIndex, MIN_QUERY_LENGTH } from "../../search/dishes";
import type { DishSearchItem } from "../../search/handlers";
import { norm } from "../../search/text";
import type { PromptContext } from "../prompt";
import type { AiCallLogEntry, AiRequest, AiResult } from "../run";
import type { OutputSchema } from "../schema";

/**
 * AI dish lookup for onboarding favourites (issue #53; feature 08: AC-08-07, AC-08-08, AC-08-09; 07: AC-07-20).
 *
 *   typed text → catalog search (exact / alias / fuzzy with country agreement) → confident? return the catalog dishes,
 *   no LLM call (AC-08-07) → otherwise one `lookup` AI call → one of:
 *     found      the dish is stored as the user's own custom dish (`custom_dishes`, source `llm_lookup`): the
 *                17-dimension estimate and the ingredients by tier, and no dietary status at all, so all 13 are
 *                `unknown`. It is a taste signal only and never recommended (AC-07-20, see ./custom-dish.ts).
 *     choice     up to 4 candidates for "Which one?"; the screen sends the picked one back as `pick`.
 *     not_found  the text is not a dish, or the model does not know it.
 *     error      the call failed (time limit, invalid output, ...); the screen shows "Try again later".
 *
 * The model never decides anything about safety: its output has no dietary fields (the schema refuses them).
 */

export const MAX_LOOKUP_TEXT = 100;
export const MAX_CANDIDATES = 4;
/** The model may list a few more; the extra ones are dropped rather than failing the call. */
const MAX_MODEL_CANDIDATES = 10;
const MAX_INGREDIENTS_PER_TIER = 12;

// ---------------------------------------------------------------------------------------------------------------
// Model output

export type LlmIngredient = {
  ingredient: string;
  prominence: number;
  drives: FlavourDimension[];
  optional: boolean;
};

export type LlmDish = {
  name: string;
  native_name: string | null;
  native_language: string | null;
  country_code: string | null;
  description: string;
  ingredients: { base: LlmIngredient[]; body: LlmIngredient[]; accent: LlmIngredient[] };
  flavour: Record<FlavourDimension, number>;
};

export type LlmCandidate = {
  name: string;
  native_name: string | null;
  country_code: string | null;
  description: string;
};

export type LookupOutput = {
  status: "found" | "ambiguous" | "not_found";
  dish: LlmDish | null;
  candidates: LlmCandidate[];
};

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
const nullableText = (maxLength: number) => ({ ...text(maxLength), nullable: true });
const COUNTRY = { type: "string", pattern: "^[A-Z]{2}$", nullable: true };
const LANGUAGE = { type: "string", pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$", nullable: true };

const INGREDIENT = {
  type: "object",
  properties: {
    ingredient: text(60),
    prominence: { type: "number", minimum: 0, maximum: 1 },
    drives: { type: "array", items: { type: "string", enum: [...FLAVOUR_DIMENSIONS] }, maxItems: 4 },
    optional: { type: "boolean" },
  },
  required: ["ingredient", "prominence", "drives", "optional"],
  additionalProperties: false,
};
const tier = (minItems: number) => ({ type: "array", items: INGREDIENT, minItems, maxItems: MAX_INGREDIENTS_PER_TIER });

/** JSON Schema the model's answer must match (AC-08-05). Built from FLAVOUR_DIMENSIONS, hence the cast. */
export const LOOKUP_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["found", "ambiguous", "not_found"] },
    dish: {
      type: "object",
      nullable: true,
      properties: {
        name: text(120),
        native_name: nullableText(120),
        native_language: LANGUAGE,
        country_code: COUNTRY,
        description: text(200),
        ingredients: {
          type: "object",
          properties: { base: tier(0), body: tier(1), accent: tier(0) },
          required: ["base", "body", "accent"],
          additionalProperties: false,
        },
        flavour: {
          type: "object",
          properties: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, { type: "number", minimum: 0, maximum: 1 }])),
          required: [...FLAVOUR_DIMENSIONS],
          additionalProperties: false,
        },
      },
      required: ["name", "native_name", "native_language", "country_code", "description", "ingredients", "flavour"],
      additionalProperties: false,
    },
    candidates: {
      type: "array",
      maxItems: MAX_MODEL_CANDIDATES,
      items: {
        type: "object",
        properties: {
          name: text(120),
          native_name: nullableText(120),
          country_code: COUNTRY,
          description: text(200),
        },
        required: ["name", "native_name", "country_code", "description"],
        additionalProperties: false,
      },
    },
  },
  required: ["status", "dish", "candidates"],
  additionalProperties: false,
} as unknown as OutputSchema<LookupOutput>;

/** Fixed task instructions (prompt version 1). The user message carries only the typed text and home places. */
export const LOOKUP_INSTRUCTIONS = `You identify a dish someone typed as one of their favourite foods.
The user message has "favourites": the typed text, and "homePlaces": ISO 3166-1 alpha-2 codes of the places the person calls home (a hint for which dish they mean).
If it has "dishes", the person already chose that dish from a list: identify exactly that dish.
Answer with status:
- "found" when you are sure which single dish it is. Fill "dish" and leave "candidates" empty.
- "ambiguous" when the text could mean different dishes. List up to 4 of the most likely in "candidates" and set "dish" to null.
- "not_found" when the text is not a dish or you do not know it. Set "dish" to null and leave "candidates" empty.
For "dish": "name" is the common English name; "native_name" is the name in the dish's own language and script with "native_language" as a BCP 47 tag (both null if the English name is the native name); "country_code" is the ISO 3166-1 alpha-2 code of the place the dish comes from (null if it has no single place); "description" is one neutral, plain sentence about what the dish is.
"ingredients" lists the usual ingredients by tier: "base" (sauce, broth, cooking fat, seasoning base), "body" (the main components), "accent" (garnish, finishing touches). For each: "prominence" 0-1 (how much it shapes the dish), "drives" (up to 4 of the flavour dimensions below that it mainly drives), and "optional" true when the dish is commonly made without it.
"flavour" estimates the typical dish on each of these 17 dimensions from 0 (none) to 1 (very strong): ${FLAVOUR_DIMENSIONS.join(", ")}. serving_temp is 0 for cold and 1 for very hot.
Each candidate has "name", "native_name", "country_code" and a one-sentence "description".
Never include dietary or allergen claims. Describe every food culture with respect; never call food exotic, strange or weird.`;

// ---------------------------------------------------------------------------------------------------------------
// Request handling

export interface LookupDeps {
  /** The signed-in user's id, or null. */
  userId(): Promise<string | null>;
  /** The user's home places (ISO 3166-1 alpha-2), for catalog country agreement and as a prompt hint. */
  homes(userId: string): Promise<string[]>;
  dishIndex(): Promise<DishIndex>;
  places(): Promise<PlaceIndex>;
  /** One AI call (runAiCall in the app, a mock in tests). */
  ai(request: AiRequest<LookupOutput>): Promise<AiResult<LookupOutput>>;
  /** Stores a custom dish for this user only (repos/onboarding createCustomDish). */
  saveCustomDish(userId: string, input: CustomDishInput): Promise<CustomDish>;
  /** Writes one product event (logEvent). */
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

/** `favourite_added.lookup_outcome` values from feature 01's event table. */
type LookupOutcome = "found" | "choice" | "not_found" | "error";

type Pick = { name: string; countryCode: string | null };
type LookupInput = { text: string; pick: Pick | null };

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const COUNTRY_CODE = /^[A-Z]{2}$/;

function isLongEnough(value: string): boolean {
  return norm(value).replaceAll(" ", "").length >= MIN_QUERY_LENGTH;
}

async function readInput(request: Request): Promise<LookupInput | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const { text: raw, pick } = body as { text?: unknown; pick?: unknown };
  if (typeof raw !== "string") return null;
  const typed = raw.trim();
  if (typed.length > MAX_LOOKUP_TEXT || !isLongEnough(typed)) return null;
  if (pick === undefined || pick === null) return { text: typed, pick: null };
  if (typeof pick !== "object") return null;
  const { name, countryCode } = pick as { name?: unknown; countryCode?: unknown };
  if (typeof name !== "string" || name.trim().length > MAX_LOOKUP_TEXT || !isLongEnough(name)) return null;
  if (countryCode !== undefined && countryCode !== null) {
    if (typeof countryCode !== "string" || !COUNTRY_CODE.test(countryCode)) return null;
  }
  return { text: typed, pick: { name: name.trim(), countryCode: (countryCode as string | null | undefined) ?? null } };
}

async function catalogMatches(deps: LookupDeps, query: string, homes: string[]): Promise<DishSearchItem[]> {
  const [index, places] = await Promise.all([deps.dishIndex(), deps.places()]);
  const { results, confident } = searchDishes(index, query, { homes });
  if (!confident) return [];
  return results
    .filter((r) => r.tier !== "partial")
    .map(({ dishId, tier }) => {
      const dish = index.byId.get(dishId)!;
      const place = dish.country_code ? places.byCode.get(dish.country_code) : undefined;
      return {
        dishId,
        name: dish.canonical_name,
        variantLabel: dish.variant_label,
        place: place ? { iso2: place.iso2, displayName: place.display_name, flag: place.flag_emoji } : null,
        tier,
        // the suggestion row's tile hue (AC-11-41); absent without one
        ...(dish.region_tile_hue != null ? { regionTileHue: dish.region_tile_hue } : {}),
      };
    });
}

function toGrammarIngredient(i: LlmIngredient): GrammarIngredient {
  const out = { ingredient: norm(i.ingredient), prominence: i.prominence, drives: [...new Set(i.drives)] };
  return i.optional ? { ...out, optional: true } : out;
}

/** The model's dish as a custom dish record. No dietary field exists here: all 13 statuses stay `unknown`. */
export function toCustomDishInput(dish: LlmDish): CustomDishInput {
  const name = dish.name.trim();
  const nativeName = dish.native_name?.trim() || null;
  const keepNative = nativeName !== null && norm(nativeName) !== norm(name);
  const flavourGrammar: FlavourGrammar = {
    base: dish.ingredients.base.map(toGrammarIngredient),
    body: dish.ingredients.body.map(toGrammarIngredient),
    accent: dish.ingredients.accent.map(toGrammarIngredient),
  };
  return {
    name,
    nativeName: keepNative ? nativeName : null,
    nativeLanguage: keepNative ? dish.native_language : null,
    countryCode: dish.country_code,
    description: dish.description.trim(),
    flavourGrammar,
    flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, dish.flavour[d]])) as CustomDishInput["flavour"],
  };
}

const NOT_FOUND: LookupOutput = { status: "not_found", dish: null, candidates: [] };

/** POST /api/lookup with `{ text, pick? }`. */
export async function lookupResponse(request: Request, deps: LookupDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const input = await readInput(request);
  if (!input) return json({ error: "bad_request" }, 400);

  const finish = async (outcome: LookupOutcome, body: Record<string, unknown>): Promise<Response> => {
    try {
      await deps.logEvent(userId, "favourite_added", { source: "lookup", lookup_outcome: outcome });
    } catch (err) {
      console.error("favourite_added event failed", err instanceof Error ? err.name : "unknown");
    }
    return json({ outcome, ...body });
  };

  let homes: string[];
  try {
    homes = await deps.homes(userId);
    // Catalog first (AC-08-07): for a picked candidate, its own name is searched.
    const results = await catalogMatches(deps, input.pick?.name ?? input.text, homes);
    if (results.length > 0) return json({ outcome: "catalog", results });
  } catch (err) {
    console.error("lookup catalog search failed", err instanceof Error ? err.message : err);
    return json({ error: "lookup_unavailable" }, 503);
  }

  const context: PromptContext = { favourites: [input.text], homePlaces: homes };
  if (input.pick) context.dishes = [{ name: input.pick.name, countryCode: input.pick.countryCode }];
  const result = await deps.ai({
    kind: "lookup",
    instructions: LOOKUP_INSTRUCTIONS,
    context,
    schema: LOOKUP_SCHEMA,
    fallback: NOT_FOUND,
    // Shared across users (AC-08-06): the answer depends on the normalised text, the picked candidate and the
    // home-place hint, never on who asked. The key holds no user id.
    cache: {
      key: {
        text: norm(input.text),
        pick: input.pick ? { name: norm(input.pick.name), countryCode: input.pick.countryCode } : null,
        homes: [...new Set(homes)].sort(),
      },
    },
  });
  if (result.outcome === "unauthenticated") return json({ error: "unauthorized" }, 401);
  if (!result.ok) return finish("error", {});

  const answer = result.data;
  if (answer.status === "not_found") return finish("not_found", {});
  if (answer.status === "ambiguous") {
    // A picked candidate must resolve to one dish; asking "Which one?" again would never end.
    if (input.pick) return finish("not_found", {});
    if (answer.candidates.length === 0) return finish("error", {});
    const candidates = answer.candidates.slice(0, MAX_CANDIDATES).map((c) => ({
      name: c.name.trim(),
      nativeName: c.native_name?.trim() || null,
      countryCode: c.country_code,
      description: c.description.trim(),
    }));
    return finish("choice", { candidates });
  }
  if (!answer.dish) return finish("error", {});

  let stored: CustomDish;
  try {
    stored = await deps.saveCustomDish(userId, toCustomDishInput(answer.dish));
  } catch (err) {
    console.error("saving the looked-up dish failed", err instanceof Error ? err.name : "unknown");
    return finish("error", {});
  }
  return finish("found", {
    customDish: {
      id: stored.id,
      name: stored.name,
      nativeName: stored.nativeName ?? null,
      nativeLanguage: stored.nativeLanguage ?? null,
      countryCode: stored.countryCode ?? null,
      description: stored.description ?? null,
      source: stored.source,
    },
  });
}

/**
 * Wraps the `ai_calls` row writer so every call also writes the `ai_call` product event (feature 08 analytics),
 * after the row. A failing event never fails the call.
 */
export function withAiCallEvent(
  writeRow: (entry: AiCallLogEntry) => Promise<void>,
  logEvent: LookupDeps["logEvent"],
): (entry: AiCallLogEntry) => Promise<void> {
  return async (entry) => {
    await writeRow(entry);
    try {
      await logEvent(entry.userId, "ai_call", {
        ...entry.eventProps,
        kind: entry.kind,
        latency_ms: entry.latencyMs,
        outcome: entry.outcome,
        cached: entry.cached,
      });
    } catch {
      console.error(`ai_call event failed (kind=${entry.kind})`);
    }
  };
}
