import type { ContextTag } from "../../engine/today/tags";

/**
 * Eat this from the browser (issue #70): POST /api/eat-this, POST /api/eat-this/undo and GET /api/eat-this?since=
 * (src/server/passport/eat-this.ts). Each call throws on a network failure or a non-2xx answer.
 */

export type EatThisSource = "today" | "recipe" | "swipe" | "want_to_try";

/** Where on Today the dish was eaten from (the `eat_this` event); the time since Today opened is added here. */
export interface TodayCardContext {
  readonly segment: "cook" | "eat";
  readonly slot: number;
  readonly isHomePick: boolean;
  readonly tag: ContextTag | null;
  readonly swapped: boolean | null;
}

export interface EatThisRequest {
  readonly dishId: string;
  readonly source: EatThisSource;
  readonly today?: TodayCardContext & { readonly secondsSinceTodayOpen: number };
  /** The tap's random key, reused when that tap is retried (issue 193); see newIdempotencyKey. */
  readonly idempotencyKey: string;
}

/**
 * A fresh random v4 uuid for one Eat this tap: random bits only, no user id, dish id or time inside (issue 193).
 * crypto.randomUUID needs a secure context, so the same uuid is built from getRandomValues where it is missing.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The part of the server's EatThisResult the button uses. */
export interface EatThisResponse {
  readonly mealLogId: string;
  readonly dishId: string;
  readonly newStamp: boolean;
  readonly firstStamp: boolean;
  readonly firstForPlace: boolean;
  readonly place: { readonly iso2: string; readonly displayName: string; readonly flag: string | null } | null;
  /** `shareText`: the identity-card text the level toast's Share sends (AC-06-15, AC-05-04); absent from an older server. */
  readonly levelUp: { readonly level: number; readonly name: string; readonly shareText?: string } | null;
}

export interface EatThisApi {
  eat(request: EatThisRequest): Promise<EatThisResponse>;
  undo(mealLogId: string): Promise<void>;
  /** The user's meals since `since` (not undone). */
  todaysMeals(since: Date): Promise<readonly { mealLogId: string; dishId: string }[]>;
}

async function call<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, { ...init, headers: { "content-type": "application/json" } });
  if (!response.ok) throw new Error(`${input} answered ${response.status}`);
  return (await response.json()) as T;
}

export const eatThisApi: EatThisApi = {
  async eat(request) {
    return (await call<{ result: EatThisResponse }>("/api/eat-this", { method: "POST", body: JSON.stringify(request) }))
      .result;
  },
  async undo(mealLogId) {
    await call("/api/eat-this/undo", { method: "POST", body: JSON.stringify({ mealLogId }) });
  },
  async todaysMeals(since) {
    return (await call<{ meals: { mealLogId: string; dishId: string }[] }>(
      `/api/eat-this?since=${encodeURIComponent(since.toISOString())}`,
    )).meals;
  },
};
