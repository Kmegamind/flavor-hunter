import "server-only";

import type { Segment } from "../../engine/today/rank-today";
import { CARD_TAGS } from "../../features/my-taste/model";
import { identityShareText } from "../../features/my-taste/share";
import { CONTEXT_TAGS, type ContextTag } from "../../engine/today/tags";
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
 *   POST /api/eat-this        `{ dishId, source, idempotencyKey? }`  log a meal; source is today / recipe / swipe /
 *                             want_to_try; idempotencyKey is the tap's random uuid (issue 193)
 *   POST /api/eat-this/undo   `{ mealLogId }`       the toast's Undo (AC-06-03)
 *   GET  /api/eat-this?since= the user's meals since the start of their local day (the button stays "Eating this"
 *                             for the rest of the day, AC-02-23; issue #70)
 *
 * The dish must be eligible for the user on the `eat_this` surface (getEligibleDishes, AC-07-17): a dish the user's
 * rules exclude, or that is not in the catalog, is refused and nothing is written.
 *
 * Events (written through logEvent; a lost event never fails the meal): `eat_this` (02 Analytics, with the Today
 * card's context when tapped on Today) and `stamp_created` on every Eat this, `eat_this_undone` and `stamp_removed`
 * on every Undo, `level_up` when the stamped places reach the next level. A new stamp also turns on the My Taste tab
 * badge (AC-06-05, issue #70); a failed badge write never fails the meal either.
 *
 * Idempotency (issue 193; AC-02-23, AC-02-24, AC-06-04: one tap = one meal and at most one stamp): the client sends
 * a fresh random key with each tap and reuses it when it retries that tap. A unique index on (user_id,
 * idempotency_key) makes a repeat insert write nothing; the store then returns the stored row, and the answer is
 * built from it as for the first request (same meal log id, same stamp toast data while no other meal of the user
 * came in between). A repeat writes no event and no badge: those belong to the first request.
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
  /** Whether the user has applied at least one Swipe batch (`eat_this.after_first_batch`). */
  afterFirstBatch(userId: string): Promise<boolean>;
  /** Turn on the My Taste tab badge (AC-06-05). */
  setMyTasteBadge(userId: string): Promise<void>;
  /**
   * The identity card's tags (the first CARD_TAGS visible taste-profile tags, AC-05-01), read only on a level-up for
   * the level toast's Share text (AC-06-15, AC-05-04). Absent or failing: the text names no tag.
   */
  identityTags?(userId: string): Promise<readonly string[]>;
  /**
   * The user's Want to eat row of an eaten version (AC-02-23, AC-02-24): Eat this on Today ends its live row with
   * `removal_reason` `move` (AC-11-58), and the Undo of that meal puts the row back. Absent: lists are left alone.
   */
  wantToEat?: WantToEatLink;
}

export interface WantToEatLink {
  /** Ends the version's live Want to eat row, if any, as a `move` at the meal's time. */
  takeOff(userId: string, versionId: string, meal: { mealLogId: string; eatenAt: string }): Promise<void>;
  /** Puts back the Want to eat row that meal took off, when no other row of the version is live. */
  restore(userId: string, versionId: string, mealLogId: string): Promise<void>;
}

/** Where on Today the dish was eaten from, for the `eat_this` event (02 Analytics). */
export interface EatThisTodayContext {
  readonly segment: Segment;
  readonly slot: number;
  readonly isHomePick: boolean;
  readonly tag: ContextTag | null;
  /** Whether the pick came from a swap; null when the card does not know. */
  readonly swapped: boolean | null;
  /** Whole seconds between opening Today and tapping Eat this; null when unknown. */
  readonly secondsSinceTodayOpen: number | null;
}

/** One live meal of today (GET /api/eat-this). */
export interface TodaysMeal {
  readonly mealLogId: string;
  readonly dishId: string;
  readonly eatenAt: string;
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
  /**
   * The new level when this meal reached it (AC-06-15), else null. `shareText` is what the level toast's Share sends:
   * the identity-card text of AC-05-04 (tags and level only, AC-09-10); set when the deps can read the identity tags
   * (POST /api/eat-this always can), so callers without them (Passport-only reads, tests) get the level alone.
   */
  readonly levelUp: { readonly level: number; readonly name: string; readonly shareText?: string } | null;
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

async function afterFirstBatchOrNull(deps: EatThisDeps, userId: string): Promise<boolean | null> {
  try {
    return await deps.afterFirstBatch(userId);
  } catch {
    return null;
  }
}

/** The identity card's tags for the level-up share text; none when they cannot be read (the meal still counts). */
async function identityTagsOrNone(deps: EatThisDeps, userId: string): Promise<readonly string[]> {
  if (!deps.identityTags) return [];
  try {
    // Read only on a level-up; a failure leaves the tag part out of the text.
    return await deps.identityTags(userId);
  } catch (err) {
    console.error("the identity tags could not be read", err instanceof Error ? err.name : "unknown");
    return [];
  }
}

/** Log one meal of `dishId` (AC-06-01) and report what it changed in the Passport. */
export async function eatThis(
  deps: EatThisDeps,
  userId: string,
  input: { dishId: string; source: MealSource; today?: EatThisTodayContext | null; idempotencyKey?: string | null },
): Promise<Outcome<EatThisResult, "not_eligible">> {
  const eligible = await deps.eligibleDish(userId, input.dishId);
  if (!eligible) return { ok: false, error: "not_eligible" };

  const log = await deps.mealLogs.insert(userId, eligible.dishId, input.source, input.idempotencyKey ?? null);
  // A repeated key answers with the first request's meal, even if the retry named another dish.
  const dish: { dishId: string } & DishPlace =
    log.dishId === eligible.dishId
      ? eligible
      : {
          dishId: log.dishId,
          ...((await deps.dishPlaces([log.dishId])).get(log.dishId) ?? { countryCode: null, region: "" }),
        };
  const [records, places] = await Promise.all([stampRecords(deps, userId), deps.places()]);
  const after = summarizePassport(records, places);
  const before = summarizePassport(withoutOneMeal(records, dish.dishId), places);

  const place = countedPlace({ placeCode: dish.countryCode }, places);
  const count = after.stamps.find((s) => s.dishId === dish.dishId)?.count ?? 1;
  const firstForPlace =
    place !== null && !before.groups.some((g) => g.kind === "place" && g.place.iso2 === place.iso2);
  const newLevel = { level: after.level.level, name: after.level.name };
  const levelUp =
    after.level.level <= before.level.level
      ? null
      : deps.identityTags
        ? {
            ...newLevel,
            shareText: identityShareText({
              tags: (await identityTagsOrNone(deps, userId)).slice(0, CARD_TAGS),
              level: newLevel,
            }),
          }
        : newLevel;
  const result: EatThisResult = {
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
  };
  if (log.replayed) return { ok: true, result };

  // AC-02-23: Eat this on Today takes the dish off Want to eat; a failed list write never fails the meal.
  if (input.source === "today" && deps.wantToEat) {
    try {
      await deps.wantToEat.takeOff(userId, dish.dishId, { mealLogId: log.id, eatenAt: log.eatenAt });
    } catch (err) {
      console.error("taking the dish off Want to eat failed", err instanceof Error ? err.message : "unknown");
    }
  }

  const today = input.today ?? null;
  await emit(deps, userId, "eat_this", {
    dish_id: dish.dishId,
    source: input.source,
    segment: today?.segment ?? null,
    slot: today?.slot ?? null,
    is_home_pick: today?.isHomePick ?? null,
    tag: today?.tag ?? null,
    swapped: today?.swapped ?? null,
    seconds_since_today_open: today?.secondsSinceTodayOpen ?? null,
    after_first_batch: await afterFirstBatchOrNull(deps, userId),
  });
  await emit(deps, userId, "stamp_created", {
    dish_id: dish.dishId,
    place_code: place?.iso2 ?? null,
    first_for_place: firstForPlace,
    count_after: count,
    source: input.source,
  });
  if (levelUp) await emit(deps, userId, "level_up", { level: levelUp.level });
  if (count === 1) {
    try {
      await deps.setMyTasteBadge(userId);
    } catch (err) {
      console.error("setting the My Taste badge failed", err instanceof Error ? err.name : "unknown");
    }
  }

  return { ok: true, result };
}

/** Undo one Eat this (AC-06-03): its meal no longer counts toward the stamp, places or level. */
export async function undoEatThis(
  deps: EatThisDeps,
  userId: string,
  mealLogId: string,
): Promise<Outcome<UndoEatThisResult, "not_found">> {
  const undone = await deps.mealLogs.undo(userId, mealLogId);
  if (!undone) return { ok: false, error: "not_found" };
  // AC-02-24: a Want to eat row this meal took off is live again.
  if (deps.wantToEat) {
    try {
      await deps.wantToEat.restore(userId, undone.dishId, mealLogId);
    } catch (err) {
      console.error("putting the dish back on Want to eat failed", err instanceof Error ? err.message : "unknown");
    }
  }
  const passport = await getPassport(deps, userId);
  await emit(deps, userId, "eat_this_undone", { dish_id: undone.dishId });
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

/** The user's meals since `since` (the start of their local day), undone ones left out (AC-02-23). */
export async function todaysMeals(deps: EatThisDeps, userId: string, since: Date): Promise<TodaysMeal[]> {
  const logs = await deps.mealLogs.since(userId, since.toISOString());
  return logs.map((l) => ({ mealLogId: l.id, dishId: l.dishId, eatenAt: l.eatenAt }));
}

// ------------------------------------------------------------------ route handlers

// Same shapes as the dish ids and uuids elsewhere (src/server/favourites/favourites.ts).
const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,99}$/;
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
const SOURCE_SET: ReadonlySet<string> = new Set(MEAL_SOURCES);
const TAG_SET: ReadonlySet<string> = new Set(CONTEXT_TAGS);
/** Today shows at most 3 + 3 picks. */
const MAX_SLOT = 6;
/** A day, in seconds: a longer time since opening Today is not one visit. */
const MAX_SECONDS = 24 * 60 * 60;

/** The `today` field of POST /api/eat-this: undefined when absent, null when malformed. */
function parseTodayContext(value: unknown): EatThisTodayContext | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const { segment, slot, isHomePick, tag = null, swapped = null, secondsSinceTodayOpen = null } = v;
  if (segment !== "cook" && segment !== "eat") return null;
  if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > MAX_SLOT) return null;
  if (typeof isHomePick !== "boolean") return null;
  if (tag !== null && (typeof tag !== "string" || !TAG_SET.has(tag))) return null;
  if (swapped !== null && typeof swapped !== "boolean") return null;
  if (
    secondsSinceTodayOpen !== null &&
    (typeof secondsSinceTodayOpen !== "number" || !Number.isFinite(secondsSinceTodayOpen) || secondsSinceTodayOpen < 0)
  ) {
    return null;
  }
  return {
    segment,
    slot,
    isHomePick,
    tag: tag as ContextTag | null,
    swapped: swapped as boolean | null,
    secondsSinceTodayOpen:
      secondsSinceTodayOpen === null ? null : Math.min(MAX_SECONDS, Math.round(secondsSinceTodayOpen as number)),
  };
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

function unavailable(err: unknown): Response {
  // Server log only; the client never sees internals. The client shows "Couldn't save. Try again." (AC-02-25).
  console.error("eat this request failed", err instanceof Error ? err.message : err);
  return json({ error: "eat_this_unavailable" }, 503);
}

/** POST /api/eat-this with `{ dishId, source, today?, idempotencyKey? }`. */
export async function eatThisResponse(request: Request, deps: EatThisDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  const dishId = body?.dishId;
  const source = body?.source;
  const today = parseTodayContext(body?.today);
  const idempotencyKey = body?.idempotencyKey ?? null;
  if (
    (idempotencyKey !== null && (typeof idempotencyKey !== "string" || !UUID.test(idempotencyKey))) ||

    typeof dishId !== "string" ||
    !DISH_ID.test(dishId) ||
    typeof source !== "string" ||
    !SOURCE_SET.has(source) ||
    today === null
  ) {
    return json({ error: "bad_request" }, 400);
  }
  try {
    const outcome = await eatThis(deps, userId, {
      dishId,
      source: source as MealSource,
      today,
      idempotencyKey: idempotencyKey as string | null,
    });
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

/** GET /api/eat-this?since=<ISO 8601 start of the local day>. */
export async function todaysMealsResponse(request: Request, deps: EatThisDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const raw = new URL(request.url).searchParams.get("since");
  const since = raw ? new Date(raw) : null;
  if (!since || Number.isNaN(since.getTime())) return json({ error: "bad_request" }, 400);
  try {
    return json({ meals: await todaysMeals(deps, userId, since) });
  } catch (err) {
    return unavailable(err);
  }
}
