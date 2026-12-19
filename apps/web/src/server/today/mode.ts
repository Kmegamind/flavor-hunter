import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logEvent, type EventStore } from "../events/log-event";
import { TODAY_MODES, type TodayMode } from "./sessions";

/**
 * The remembered Cook at home / Eat out choice (issue #68, docs/features/02-today.md AC-02-09).
 *
 *   PUT /api/today/mode  `{ mode: "cook" | "eat_out" }`
 *
 * A user who never tapped a segment has `profiles.today_mode` null and starts on the default by day and time
 * (src/features/today-mode/default-mode.ts). Once they tap one, the choice is stored here and the Today page passes
 * it to the screen on every later visit. Each stored tap logs `mode_switched` with `to` (feature 02 analytics).
 */

/** Where the choice lives: `public.profiles.today_mode` (Supabase in the app, an in-memory fake in unit tests). */
export interface TodayModeStore {
  read(userId: string): Promise<TodayMode | null>;
  write(userId: string, mode: TodayMode): Promise<void>;
}

export interface TodayModeDeps {
  sessionUserId(): Promise<string | null>;
  readonly store: TodayModeStore;
  readonly events: EventStore;
  warn?: (message: string) => void;
}

const MODES: ReadonlySet<string> = new Set(TODAY_MODES);

const isMode = (value: unknown): value is TodayMode => typeof value === "string" && MODES.has(value);

/** The mode in a request body, or null when the body is not `{ mode }` with a known mode. */
export function parseTodayModeRequest(body: unknown): TodayMode | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { mode } = body as Record<string, unknown>;
  return isMode(mode) ? mode : null;
}

/** The user's remembered mode, or null (never chose, or the read failed: the default applies). Never throws. */
export async function readStoredTodayMode(
  store: TodayModeStore,
  userId: string,
  warn: (message: string) => void = (m) => console.error(m),
): Promise<TodayMode | null> {
  try {
    const mode = await store.read(userId);
    return isMode(mode) ? mode : null;
  } catch (err) {
    warn(`reading the Today mode failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** PUT /api/today/mode. 401 signed out, 400 bad body, 503 when the choice cannot be stored (no internals). */
export async function todayModeResponse(request: Request, deps: TodayModeDeps): Promise<Response> {
  const userId = await deps.sessionUserId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const mode = parseTodayModeRequest(body);
  if (!mode) return json({ error: "bad_request" }, 400);

  try {
    await deps.store.write(userId, mode);
  } catch (err) {
    console.error("storing the Today mode failed", err instanceof Error ? err.message : err);
    return json({ error: "mode_unavailable" }, 503);
  }
  try {
    await logEvent(deps.events, { userId, eventName: "mode_switched", props: { to: mode } });
  } catch (err) {
    // A lost event never undoes the user's choice.
    const warn = deps.warn ?? ((m: string) => console.warn(m));
    warn(`mode_switched not logged: ${err instanceof Error ? err.message : String(err)}`);
  }
  return json({ mode });
}

/** TodayModeStore on a client acting as the signed-in user: row level security limits it to their own profile. */
export function supabaseTodayModeStore(client: SupabaseClient): TodayModeStore {
  return {
    async read(userId) {
      const { data, error } = await client.from("profiles").select("today_mode").eq("user_id", userId).maybeSingle();
      if (error) throw new Error(error.message);
      return (data?.today_mode as TodayMode | null | undefined) ?? null;
    },
    async write(userId, mode) {
      const { data, error } = await client
        .from("profiles")
        .update({ today_mode: mode })
        .eq("user_id", userId)
        .select("user_id");
      if (error) throw new Error(error.message);
      if (!data || data.length !== 1) throw new Error("no profile row to update");
    },
  };
}
