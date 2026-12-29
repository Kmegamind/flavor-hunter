import "server-only";

import {
  FLAVOR_WORDS,
  reasonFacts,
  reasonLink,
  templateReason,
  STILL_LEARNING,
  type ReasonFacts,
  type ReasonLink,
} from "../../../engine/templates/why-this";
import { FLAVOUR_DIMENSIONS, type Dish } from "../../../engine/types";
import { placeName, type PlaceIndex } from "../../places/places";
import type { TodayUserContext } from "../../today/picks";
import type { AiOutcome } from "../config";
import type { DishFacts } from "../prompt";
import type { AiCallLogEntry, AiRequest, AiResult } from "../run";
import type { OutputSchema } from "../schema";
import { validateReason, type ReasonVerdict } from "./validate";

/**
 * "Why this" reasons on the server (issue #83; docs/features/08-ai.md AC-08-10 to AC-08-14, 02-today.md AC-02-18,
 * AC-02-19).
 *
 *   POST /api/reasons         `{ dishIds }` (1-6)  -> `{ reasons: [{ dishId, template, ai }] }`
 *   POST /api/reasons/report  `{ dishId, text }`   -> stored in `reason_reports`, `reason_reported` logged
 *
 * One AI call per batch (AC-08-10): the card asks for all the picks on screen at once. Only dishes the eligibility
 * entry point hands out for this user get a reason (AC-07-17). Each generated reason is checked on its own
 * (./validate.ts); one that fails is dropped and that card keeps its template, while the others still show. A
 * reason the user reported for a dish is never sent again (AC-08-14). The AI call goes through runAiCall
 * (session, per-user cache, rate limit, time limit, schema, `ai_calls` row); its logged outcome is set to
 * `banned_term` or `invalid` when the checks here discard a reason (see runJudged).
 */

export const MAX_REASON_DISHES = 6;
/** Longest reported text accepted; a generated reason is far shorter (45 words). */
export const MAX_REPORT_TEXT = 1000;
const MAX_DISH_ID = 100;

export type ReasonsOutput = { reasons: { ref: string; text: string }[] };

/** JSON Schema the model's answer must match (AC-08-05). */
export const REASONS_SCHEMA: OutputSchema<ReasonsOutput> = {
  type: "object",
  properties: {
    reasons: {
      type: "array",
      maxItems: MAX_REASON_DISHES,
      items: {
        type: "object",
        properties: {
          ref: { type: "string", maxLength: 8 },
          text: { type: "string", maxLength: 600 },
        },
        required: ["ref", "text"],
        additionalProperties: false,
      },
    },
  },
  required: ["reasons"],
  additionalProperties: false,
};

/** Fixed task instructions (prompt version 1). The user message carries only the dish facts listed in it. */
export const REASONS_INSTRUCTIONS = `You write the short "Why this" line under a dish suggestion in a food app, in the voice of a warm food writer.
The user message has "dishes". For each dish write one reason and return it with the dish's "ref".
Each reason: 2 or 3 sentences and at most 45 words in total. Start with the food itself: its texture, technique or a key ingredient from "ingredients" (never start with "You", "We" or "Picked").
Use only the facts given for that dish: "name", "place", "ingredients", "texture", "flavors". Do not invent ingredients, places, history or health claims.
If "link" is given, link the dish to it in one natural sentence and use its "mention" text word for word.
If "link" is null, do not claim the person loves or likes anything; end with the sentence "${STILL_LEARNING}"
Never mention scores, percentages, numbers about the person, algorithms, AI, models, vectors or match rates.
Describe every food culture with respect: never call food exotic, strange, weird, bizarre, surprising or an acquired taste.`;

export interface ReportInput {
  readonly dishId: string;
  readonly text: string;
}

export interface ReasonsDeps {
  /** The signed-in user's id, or null. */
  userId(): Promise<string | null>;
  /** The dishes getEligibleDishes(userId, "today") hands out, by id. */
  eligibleDishes(userId: string): Promise<ReadonlyMap<string, Dish>>;
  /** Homes, favourites, profile and history (the Today user context). */
  userContext(userId: string): Promise<TodayUserContext>;
  places(): Promise<PlaceIndex>;
  /** The reasons this user reported (dish id and text), so they are never shown again. */
  reported(userId: string): Promise<readonly ReportInput[]>;
  /**
   * One AI call (runAiCall in the app, a mock in tests). `judge` turns the validated answer into the outcome the
   * `ai_calls` row records (ok / banned_term / invalid).
   */
  ai(request: AiRequest<ReasonsOutput>, judge: (data: ReasonsOutput) => AiOutcome): Promise<AiResult<ReasonsOutput>>;
  saveReport(userId: string, report: ReportInput): Promise<void>;
  /** Writes one product event (logEvent). */
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

export interface ReasonAnswer {
  readonly dishId: string;
  /** The template reason (AC-02-18); the card shows it until (or instead of) the AI reason. */
  readonly template: string;
  /** A generated reason that passed every check, or null: the template stays. */
  readonly ai: string | null;
}

/** Words of a flavor phrase that a reason naming that flavor will contain, reduced to a stem ("savory" -> "savor"). */
const FILLER = new Set(["a", "and", "deep", "edge", "flavors", "food", "fresh", "bright", "little", "warm"]);
function flavorStems(phrase: string): string[] {
  return phrase
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !FILLER.has(w))
    .map((w) => w.replace(/(ness|ed|es|s|y)$/, ""));
}

interface Prepared {
  readonly dish: Dish;
  readonly ref: string;
  readonly place: string;
  readonly facts: ReasonFacts;
  readonly template: string;
  /** What the prompt asks the reason to mention, and the spellings the check accepts. */
  readonly link: { readonly kind: ReasonLink["kind"]; readonly mention: string; readonly accept: string[] } | null;
}

function linkOf(link: ReasonLink | null, places: PlaceIndex): Prepared["link"] {
  if (!link) return null;
  if (link.kind === "home") {
    const name = placeName(places, link.countryCode);
    return { kind: "home", mention: name ?? "home", accept: name ? [name, "home"] : ["home"] };
  }
  if (link.kind === "flavor") return { kind: "flavor", mention: link.flavor, accept: [link.flavor, ...flavorStems(link.flavor)] };
  return { kind: link.kind, mention: link.dishName, accept: [link.dishName] };
}

/** The dish's own strong flavors, as words (no numbers reach the prompt). */
function dishFlavors(dish: Dish): string[] {
  return FLAVOUR_DIMENSIONS.filter((d) => FLAVOR_WORDS[d] && dish.flavour[d] >= 0.6).map((d) => FLAVOR_WORDS[d]!);
}

function ingredients(dish: Dish): string[] {
  const g = dish.flavourGrammar;
  return [...g.body, ...g.base, ...g.accent]
    .slice()
    .sort((a, b) => b.prominence - a.prominence)
    .slice(0, 5)
    .map((i) => i.ingredient.trim().toLowerCase())
    .filter(Boolean);
}

function promptDish(p: Prepared): DishFacts {
  return {
    ref: p.ref,
    name: p.dish.canonicalName,
    place: p.place,
    ingredients: ingredients(p.dish),
    texture: p.facts.texture,
    flavors: dishFlavors(p.dish),
    stillLearning: p.facts.stillLearning,
    link: p.link ? { kind: p.link.kind, mention: p.link.mention } : null,
  };
}

const WORST: Record<ReasonVerdict, number> = { ok: 0, invalid: 1, banned_term: 2 };

/** Check every generated reason; returns the verdict per ref. */
function verdicts(data: ReasonsOutput, byRef: ReadonlyMap<string, Prepared>): Map<string, { text: string; verdict: ReasonVerdict }> {
  const out = new Map<string, { text: string; verdict: ReasonVerdict }>();
  for (const r of data.reasons) {
    const p = byRef.get(r.ref);
    if (!p || out.has(r.ref)) continue;
    const text = r.text.trim().replace(/\s+/g, " ");
    out.set(r.ref, { text, verdict: validateReason(text, { link: p.link ? p.link.accept : null }) });
  }
  return out;
}

/** Template and checked AI reason for each eligible requested dish, in request order. */
export async function buildReasons(userId: string, dishIds: readonly string[], deps: ReasonsDeps): Promise<ReasonAnswer[]> {
  const eligible = await deps.eligibleDishes(userId);
  const dishes = [...new Set(dishIds)]
    .slice(0, MAX_REASON_DISHES)
    .map((id) => eligible.get(id))
    .filter((d): d is Dish => d !== undefined);
  if (dishes.length === 0) return [];

  const [context, places, reported] = await Promise.all([deps.userContext(userId), deps.places(), deps.reported(userId)]);
  const input = {
    profile: context.profile,
    history: context.history,
    favourites: context.favourites,
    afterFirstBatch: context.afterFirstBatch,
  };
  const prepared: Prepared[] = dishes.map((dish, i) => {
    const place = placeName(places, dish.countryCode) ?? dish.region;
    const facts = reasonFacts(dish, input);
    return {
      dish,
      ref: String(i + 1),
      place,
      facts,
      template: templateReason(facts, place),
      link: linkOf(reasonLink(dish, input), places),
    };
  });
  const byRef = new Map(prepared.map((p) => [p.ref, p]));
  const dishFacts = prepared.map(promptDish);

  const judge = (data: ReasonsOutput): AiOutcome => {
    let worst: ReasonVerdict = "ok";
    for (const { verdict } of verdicts(data, byRef).values()) if (WORST[verdict] > WORST[worst]) worst = verdict;
    return worst;
  };
  const result = await deps.ai(
    {
      kind: "reasons",
      instructions: REASONS_INSTRUCTIONS,
      context: { dishes: dishFacts },
      schema: REASONS_SCHEMA,
      fallback: { reasons: [] },
      // Per-user cache (AC-08-06): the same dishes with the same facts and links give the same answer. No user id.
      cache: { key: { dishes: prepared.map((p, i) => ({ dishId: p.dish.dishId, facts: dishFacts[i] })) } },
    },
    judge,
  );

  const hidden = new Set(reported.map((r) => `${r.dishId}\u0000${r.text.trim()}`));
  const checked = result.ok ? verdicts(result.data, byRef) : new Map<string, { text: string; verdict: ReasonVerdict }>();
  const answers = prepared.map((p): ReasonAnswer => {
    const c = checked.get(p.ref);
    const ai = c && c.verdict === "ok" && !hidden.has(`${p.dish.dishId}\u0000${c.text}`) ? c.text : null;
    return { dishId: p.dish.dishId, template: p.template, ai };
  });

  for (const a of answers) {
    try {
      await deps.logEvent(userId, "reason_shown", { dish_id: a.dishId, source: a.ai ? "ai" : "template" });
    } catch {
      console.error("reason_shown event failed");
    }
  }
  return answers;
}

/**
 * Runs one AI call with its `ai_calls` row held back until the answer is judged: the row is written once, with
 * `banned_term` or `invalid` instead of `ok` when the checks discard a reason (feature 08 analytics). A failing write
 * never fails the call. A judge may also return `ai_call` event props (AC-08-29); a call whose reply is not judged
 * carries `uncheckedEventProps` instead.
 */
export async function runJudged<T>(
  run: (log: (entry: AiCallLogEntry) => Promise<void>) => Promise<AiResult<T>>,
  write: (entry: AiCallLogEntry) => Promise<void>,
  judge: (data: T) => AiOutcome | { outcome: AiOutcome; eventProps: Readonly<Record<string, unknown>> },
  uncheckedEventProps?: Readonly<Record<string, unknown>>,
): Promise<AiResult<T>> {
  let held: AiCallLogEntry | null = null;
  const result = await run(async (entry) => {
    held = entry;
  });
  const entry = held as AiCallLogEntry | null;
  if (entry) {
    let final: AiCallLogEntry = entry;
    if (result.ok && entry.outcome === "ok") {
      const judged = judge(result.data);
      final = typeof judged === "string" ? { ...entry, outcome: judged } : { ...entry, outcome: judged.outcome, eventProps: judged.eventProps };
    } else if (uncheckedEventProps !== undefined) {
      final = { ...entry, eventProps: uncheckedEventProps };
    }
    try {
      await write(final);
    } catch {
      console.error(`ai_calls: could not write the log row (kind=${entry.kind})`);
    }
  }
  return result;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const isDishId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_DISH_ID;

/** POST /api/reasons. 401 signed out, 400 bad body, 503 when the user's data cannot be read (no internals). */
export async function reasonsResponse(request: Request, deps: ReasonsDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  const dishIds = body?.dishIds;
  if (!Array.isArray(dishIds) || dishIds.length === 0 || dishIds.length > MAX_REASON_DISHES || !dishIds.every(isDishId)) {
    return json({ error: "bad_request" }, 400);
  }
  try {
    return json({ reasons: await buildReasons(userId, dishIds, deps) });
  } catch (err) {
    console.error("reasons failed", err instanceof Error ? err.name : "unknown");
    return json({ error: "reasons_unavailable" }, 503);
  }
}

/** POST /api/reasons/report (AC-08-14). 401 signed out, 400 bad body, 503 when it cannot be stored. */
export async function reportResponse(request: Request, deps: ReasonsDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  const dishId = body?.dishId;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!isDishId(dishId) || text.length === 0 || text.length > MAX_REPORT_TEXT) return json({ error: "bad_request" }, 400);
  try {
    await deps.saveReport(userId, { dishId, text });
  } catch (err) {
    console.error("reason report failed", err instanceof Error ? err.name : "unknown");
    return json({ error: "report_unavailable" }, 503);
  }
  try {
    await deps.logEvent(userId, "reason_reported", { dish_id: dishId });
  } catch {
    console.error("reason_reported event failed");
  }
  return json({ ok: true });
}
