import "server-only";

import { parseAdjustments, type Adjustment } from "../../features/recipe/adjust/adjustments";

/**
 * The Recipe screen's own state (issue 101; docs/features/08-ai.md AC-08-18, AC-08-19), in `recipe_state`:
 * servings and ticked ingredients and steps, per user, dish and local day, so ticks persist for that dish for the day.
 *
 *   GET /api/recipe/state?dishId=&day=   -> { state: { servings, ticks, adjustments } | null }
 *   PUT /api/recipe/state  { dishId, day, servings, ticks, adjustments? }  -> { ok: true }
 *
 * `adjustments` are the applied recipe changes (issue 102, AC-08-17; src/features/recipe/adjust/adjustments.ts). A PUT
 * without them leaves the stored ones as they are.
 *
 * `day` is the user's local date (YYYY-MM-DD) from the browser; it must be within a day of the server's UTC date.
 * Tick keys are `i:<n>` (ingredient n) and `s:<n>` (step n). Nothing here shows a dish, so no eligibility is involved.
 */

export const MAX_DISH_ID = 100;
export const MAX_TICKS = 60;
export const MIN_SERVINGS = 1;
export const MAX_SERVINGS = 12;
const TICK = /^[is]:\d{1,2}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RecipeStateRow {
  readonly userId: string;
  readonly dishId: string;
  readonly day: string;
  readonly servings: number;
  readonly ticks: readonly string[];
  /** The applied recipe changes; undefined on write keeps the stored ones, on read means none. */
  readonly adjustments?: readonly Adjustment[];
}

export interface RecipeStateDeps {
  userId(): Promise<string | null>;
  now(): Date;
  read(userId: string, dishId: string, day: string): Promise<RecipeStateRow | null>;
  write(row: RecipeStateRow): Promise<void>;
}

/** True for a real calendar date within one day of `now` (UTC), which covers every time zone. */
export function isLocalDay(day: unknown, now: Date): day is string {
  if (typeof day !== "string") return false;
  const m = DAY.exec(day);
  if (!m) return false;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (date.toISOString().slice(0, 10) !== day) return false;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.abs(date.getTime() - today) <= DAY_MS;
}

const isDishId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_DISH_ID;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function recipeStateGet(request: Request, deps: RecipeStateDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const params = new URL(request.url).searchParams;
  const dishId = params.get("dishId");
  const day = params.get("day");
  if (!isDishId(dishId) || !isLocalDay(day, deps.now())) return json({ error: "bad_request" }, 400);
  try {
    const row = await deps.read(userId, dishId, day);
    const adjustments = parseAdjustments(row?.adjustments ?? []) ?? [];
    return json({ state: row ? { servings: row.servings, ticks: [...row.ticks], adjustments } : null });
  } catch (err) {
    console.error("recipe state read failed", err instanceof Error ? err.name : "unknown");
    return json({ error: "state_unavailable" }, 503);
  }
}

export async function recipeStatePut(request: Request, deps: RecipeStateDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    // an unreadable body is a bad request below
  }
  const { dishId, day, servings, ticks } = body;
  const adjustments = body.adjustments === undefined ? undefined : parseAdjustments(body.adjustments);
  const validTicks =
    Array.isArray(ticks) && ticks.length <= MAX_TICKS && ticks.every((t) => typeof t === "string" && TICK.test(t));
  const validServings =
    typeof servings === "number" && Number.isInteger(servings) && servings >= MIN_SERVINGS && servings <= MAX_SERVINGS;
  if (!isDishId(dishId) || !isLocalDay(day, deps.now()) || !validServings || !validTicks || adjustments === null) {
    return json({ error: "bad_request" }, 400);
  }
  try {
    const sortedTicks = [...new Set(ticks as string[])].sort();
    await deps.write({ userId, dishId, day, servings, ticks: sortedTicks, ...(adjustments ? { adjustments } : {}) });
    return json({ ok: true });
  } catch (err) {
    console.error("recipe state write failed", err instanceof Error ? err.name : "unknown");
    return json({ error: "state_unavailable" }, 503);
  }
}
