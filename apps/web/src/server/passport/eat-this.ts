import "server-only";

import type { PlaceIndex } from "../places/places";
import type { PlaceHit } from "../search/places";
import { MEAL_SOURCES, type MealLogStore, type MealSource } from "./meal-logs";
import {
  countedPlace,
  summarizePassport,
  withoutOneMeal,
  type LevelStatus,
  type PassportSummary,
  type StampRecord,
} from "./passport";

/**
 * Eat this on the server (issue #69, docs/features/06-passport.md): write or undo a meal log and say what it did to
 * the user's Passport. Eat this is the only way to log a meal and the only source of stamps (PRD rule 6.5,
 * AC-06-01): saving, viewing a recipe, swiping or sharing never call this. Feedback never touches meal logs, so a
 * "It was fine" or "Not for me" answer never removes a stamp (AC-06-06).
 *
 *   POST /api/eat-this        `{ dishId, source }`  log a meal; source is today / recipe / swipe / want_to_try
 *   POST /api/eat-this/undo   `{ mealLogId }`       the toast's Undo (AC-06-03)
 *
 * The dish must be eligible for the user on the `eat_this` surface (getEligibleDishes, AC-07-17): a dish the user's
 * rules exclude, or that is not in the catalog, is refused and nothing is written.
 *
 * Events (written through logEvent; a lost event never fails the meal): `stamp_created` on every Eat this,
 * `stamp_removed` on every Undo, `level_up` when the stamped places reach the next level.
 * Dependencies are passed in, so this is tested without a database (eat-this.test.ts).
 */

/** The place facts of a catalog dish. */
export interface DishPlace {
  readonly countryCode: string | null;
  readonly region: string;
}

export interface EatThisDeps {
  /** The verified signed-in user's id, or null. */
  userId(): Promise<string | null>;
  /** The dish when it is eligible for this user on the `eat_this` surface; null otherwise (or unknown). */
  eligibleDish(userId: string, dishId: string): Promise<({ dishId: string } & DishPlace) | null>;
  /** Place facts of these catalog dishes; ids no longer in the catalog are left out. */
  dishPlaces(dishIds: readonly string[]): Promise<ReadonlyMap<string, DishPlace>>;
  places(): Promise<PlaceIndex>;
  mealLogs: MealLogStore;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

export interface EatThisResult {
  readonly mealLogId: string;
  readonly dishId: string;
  /** The meal time (ISO 8601). */
  readonly eatenAt: string;
  /** Meals of this dish after this one ("x{n}" badge). */
  readonly count: number;
  /** True when this dish had no stamp before (AC-06-02). */
  readonly newStamp: boolean;
  /** True for the user's first stamp ever (the toast then names the dish, AC-06-04). */
  readonly firstStamp: boolean;
  /** True when this is the first stamp from a counted place (AC-06-04). */
  readonly firstForPlace: boolean;
  /** The counted place of the dish, or null (unknown country, AC-06-11). */
  readonly place: PlaceHit | null;
  readonly level: LevelStatus;
  /** The new level when this meal reached it (AC-06-15), else null. */
  readonly levelUp: { readonly level: number; readonly name: string } | null;
  readonly passport: PassportSummary;
}

export interface UndoEatThisResult {
  readonly mealLogId: string;
  readonly dishId: string;
  /** Meals of this dish left; 0 means the stamp is gone. */
  readonly count: number;
  readonly passport: PassportSummary;
}

export type Outcome<T, E extends string> = { ok: true; result: T } | { ok: false; error: E };

async function stampRecords(deps: EatThisDeps, userId: string): Promise<StampRecord[]> {
  // Stamps are history (meals already eaten), so they are not re-filtered by the current dietary rules.
  const rows = await deps.mealLogs.stamps(userId);
  const facts = rows.length ? await deps.dishPlaces(rows.map((r) => r.dishId)) : new Map<string, DishPlace>();
  return rows
    .map((r) => {
      const f = facts.get(r.dishId);
      return { ...r, placeCode: f?.countryCode ?? null, region: f?.region ?? null };
    })
    .sort((a, b) => b.lastEatenAt.localeCompare(a.lastEatenAt) || a.dishId.localeCompare(b.dishId));
}

/** The user's Passport: stamps (most recent first), groups by place, places counted and the level. */
export async function getPassport(deps: EatThisDeps, userId: string): Promise<PassportSummary> {
  const [records, places] = await Promise.all([stampRecords(deps, userId), deps.places()]);
  return summarizePassport(records, places);
}

async function emit(deps: EatThisDeps, userId: string, eventName: string, props: Record<string, unknown>) {
  try {
    await deps.logEvent(userId, eventName, props);
  } catch (err) {
    console.error(`${eventName} event failed`, err instanceof Error ? err.name : "unknown");
  }
}

/** Log one meal of `dishId` (AC-06-01) and report what it changed in the Passport. */
export async function eatThis(
  deps: EatThisDeps,
  userId: string,
  input: { dishId: string; source: MealSource },
): Promise<Outcome<EatThisResult, "not_eligible">> {
  const dish = await deps.eligibleDish(userId, input.dishId);
  if (!dish) return { ok: false, error: "not_eligible" };

  const log = await deps.mealLogs.insert(userId, dish.dishId, input.source);
  const [records, places] = await Promise.all([stampRecords(deps, userId), deps.places()]);
  const after = summarizePassport(records, places);
  const before = summarizePassport(withoutOneMeal(records, dish.dishId), places);

  const place = countedPlace({ placeCode: dish.countryCode }, places);
  const count = after.stamps.find((s) => s.dishId === dish.dishId)?.count ?? 1;
  const firstForPlace =
    place !== null && !before.groups.some((g) => g.kind === "place" && g.place.iso2 === place.iso2);
  const levelUp = after.level.level > before.level.level ? { level: after.level.level, name: after.level.name } : null;

  await emit(deps, userId, "stamp_created", {
    dish_id: dish.dishId,
    place_code: place?.iso2 ?? null,
    first_for_place: firstForPlace,
    count_after: count,
    source: input.source,
  });
  if (levelUp) await emit(deps, userId, "level_up", { level: levelUp.level });

  return {
    ok: true,
    result: {
      mealLogId: log.id,
      dishId: dish.dishId,
      eatenAt: log.eatenAt,
      count,
      newStamp: count === 1,
      firstStamp: before.nDishes === 0,
      firstForPlace,
      place,
      level: after.level,
      levelUp,
      passport: after,
    },
  };
}

/** Undo one Eat this (AC-06-03): its meal no longer counts toward the stamp, places or level. */
export async function undoEatThis(
  deps: EatThisDeps,
  userId: string,
  mealLogId: string,
): Promise<Outcome<UndoEatThisResult, "not_found">> {
  const undone = await deps.mealLogs.undo(userId, mealLogId);
  if (!undone) return { ok: false, error: "not_found" };
  const passport = await getPassport(deps, userId);
  await emit(deps, userId, "stamp_removed", { dish_id: undone.dishId, reason: "undo" });
  return {
    ok: true,
    result: {
      mealLogId: undone.id,
      dishId: undone.dishId,
      count: passport.stamps.find((s) => s.dishId === undone.dishId)?.count ?? 0,
      passport,
    },
  };
}

// ------------------------------------------------------------------ route handlers

// Same shapes as the dish ids and uuids elsewhere (src/server/favourites/favourites.ts).
const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,99}$/;
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
const SOURCE_SET: ReadonlySet<string> = new Set(MEAL_SOURCES);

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

function unavailable(err: unknown): Response {
  // Server log only; the client never sees internals. The client shows "Couldn't save. Try again." (AC-02-25).
  console.error("eat this request failed", err instanceof Error ? err.message : err);
  return json({ error: "eat_this_unavailable" }, 503);
}

/** POST /api/eat-this with `{ dishId, source }`. */
export async function eatThisResponse(request: Request, deps: EatThisDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  const dishId = body?.dishId;
  const source = body?.source;
  if (typeof dishId !== "string" || !DISH_ID.test(dishId) || typeof source !== "string" || !SOURCE_SET.has(source)) {
    return json({ error: "bad_request" }, 400);
  }
  try {
    const outcome = await eatThis(deps, userId, { dishId, source: source as MealSource });
    return outcome.ok ? json({ result: outcome.result }) : json({ error: outcome.error }, 409);
  } catch (err) {
    return unavailable(err);
  }
}

/** POST /api/eat-this/undo with `{ mealLogId }`. */
export async function undoEatThisResponse(request: Request, deps: EatThisDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  const mealLogId = body?.mealLogId;
  if (typeof mealLogId !== "string" || !UUID.test(mealLogId)) return json({ error: "bad_request" }, 400);
  try {
    const outcome = await undoEatThis(deps, userId, mealLogId);
    return outcome.ok ? json({ result: outcome.result }) : json({ error: outcome.error }, 404);
  } catch (err) {
    return unavailable(err);
  }
}
