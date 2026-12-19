import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Hunger, Segment } from "../../engine/today/rank-today";
import type { ContextTag } from "../../engine/today/tags";

/**
 * Today sessions (issue #63): THE one module that reads and writes `public.today_sessions`. Every stored Today pick
 * is read and written here, so later work on stored picks has one place to hook in.
 *
 * Row shape (supabase/migrations/20261218160000_user_activity_tables.sql): one row per time picks are shown, with
 * hunger, the selected segment (`mode`), `is_refresh`, and `picks` as [{"slot", "segment", "dish_id", "tag"}] where
 * tag is taste_of_home / loved / new_for_you or null. Slots 1-3 are Cook at home, 4-6 Eat out.
 */

export const TODAY_MODES = ["cook", "eat_out"] as const;
export type TodayMode = (typeof TODAY_MODES)[number];

/** The tag values documented on today_sessions.picks. */
export const STORED_TAGS = ["taste_of_home", "loved", "new_for_you"] as const;
export type StoredTag = (typeof STORED_TAGS)[number];

const TO_STORED: Readonly<Record<ContextTag, StoredTag>> = {
  taste_of_home: "taste_of_home",
  you_loved_this: "loved",
  new_for_you: "new_for_you",
};
const FROM_STORED: Readonly<Record<StoredTag, ContextTag>> = {
  taste_of_home: "taste_of_home",
  loved: "you_loved_this",
  new_for_you: "new_for_you",
};

export const toStoredTag = (tag: ContextTag | null): StoredTag | null => (tag === null ? null : TO_STORED[tag]);
export const fromStoredTag = (tag: StoredTag | null): ContextTag | null => (tag === null ? null : FROM_STORED[tag]);

export interface StoredPick {
  /** 1-6: 1-3 Cook at home, 4-6 Eat out. */
  readonly slot: number;
  readonly segment: Segment;
  readonly dishId: string;
  readonly tag: StoredTag | null;
}

export interface NewTodaySession {
  readonly hunger: Hunger;
  readonly mode: TodayMode;
  readonly isRefresh: boolean;
  readonly picks: readonly StoredPick[];
  /** When the picks were built (ISO 8601); the same instant the local day was worked out from. */
  readonly createdAt: string;
}

export interface TodaySession extends NewTodaySession {
  readonly id: string;
  readonly userId: string;
}

/** Where Today sessions live: Supabase in the app (below), memory in unit tests. */
export interface TodaySessionStore {
  /** The user's newest session created at or after `since`, or null. */
  latestSince(userId: string, since: Date): Promise<TodaySession | null>;
  insert(userId: string, session: NewTodaySession): Promise<TodaySession>;
}

const SEGMENTS: ReadonlySet<string> = new Set<Segment>(["cook", "eat"]);
const TAGS: ReadonlySet<string> = new Set(STORED_TAGS);

/** The JSON written to today_sessions.picks. */
export function toStoredPicks(picks: readonly StoredPick[]): { slot: number; segment: Segment; dish_id: string; tag: StoredTag | null }[] {
  return picks.map((p) => ({ slot: p.slot, segment: p.segment, dish_id: p.dishId, tag: p.tag }));
}

/**
 * today_sessions.picks as stored picks. An entry with a bad slot, segment or dish id is dropped rather than guessed;
 * an unknown tag reads as no tag.
 */
export function parseStoredPicks(value: unknown): StoredPick[] {
  if (!Array.isArray(value)) return [];
  const out: StoredPick[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { slot, segment, dish_id: dishId, tag } = entry as Record<string, unknown>;
    if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > 6) continue;
    if (typeof segment !== "string" || !SEGMENTS.has(segment)) continue;
    if (typeof dishId !== "string" || dishId.trim() === "") continue;
    out.push({
      slot,
      segment: segment as Segment,
      dishId,
      tag: typeof tag === "string" && TAGS.has(tag) ? (tag as StoredTag) : null,
    });
  }
  return out;
}

interface SessionRow {
  id: string;
  user_id: string;
  hunger: Hunger;
  mode: TodayMode;
  is_refresh: boolean;
  picks: unknown;
  created_at: string;
}

const COLUMNS = "id, user_id, hunger, mode, is_refresh, picks, created_at";

function fromRow(row: SessionRow): TodaySession {
  return {
    id: row.id,
    userId: row.user_id,
    hunger: row.hunger,
    mode: row.mode,
    isRefresh: row.is_refresh,
    picks: parseStoredPicks(row.picks),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * The store on a Supabase client acting as the signed-in user (createServerSupabaseClient): row level security limits
 * every read and write to the caller's own sessions.
 */
export function supabaseTodaySessionStore(client: SupabaseClient): TodaySessionStore {
  return {
    async latestSince(userId, since) {
      const { data, error } = await client
        .from("today_sessions")
        .select(COLUMNS)
        .eq("user_id", userId)
        .gte("created_at", since.toISOString())
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`reading today sessions failed: ${error.message}`);
      // Hook for #75: stored picks are re-checked against the user's current rules on every read, here, before any
      // caller sees them (a rule added since the picks were built must hide those picks too).
      return data ? fromRow(data as SessionRow) : null;
    },
    async insert(userId, session) {
      const { data, error } = await client
        .from("today_sessions")
        .insert({
          user_id: userId,
          hunger: session.hunger,
          mode: session.mode,
          is_refresh: session.isRefresh,
          picks: toStoredPicks(session.picks),
          created_at: session.createdAt,
        })
        .select(COLUMNS)
        .single();
      if (error) throw new Error(`saving the today session failed: ${error.message}`);
      return fromRow(data as SessionRow);
    },
  };
}
