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
}

/** The part of the server's EatThisResult the button uses. */
export interface EatThisResponse {
  readonly mealLogId: string;
  readonly dishId: string;
  readonly newStamp: boolean;
  readonly firstStamp: boolean;
  readonly firstForPlace: boolean;
  readonly place: { readonly iso2: string; readonly displayName: string; readonly flag: string | null } | null;
  readonly levelUp: { readonly level: number; readonly name: string } | null;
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
