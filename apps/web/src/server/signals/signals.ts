import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  SIGNAL_KINDS,
  SIGNAL_SOURCES,
  type ProfileSignal,
  type SignalKind,
  type SignalSource,
} from "../../engine/profile/types";
import { FLAVOUR_DIMENSIONS, type FlavourDimension } from "../../engine/types";

/**
 * Taste signals (public.user_signals; 04-feedback.md "Engine"), shared by Today, Swipe, feedback and the My Taste
 * ledger. Signals are never edited or deleted by the app: undo sets `undone_at` (PRD rule 4), and the profile
 * replay and the ledger skip undone signals. "Not for me" is a `negative` signal (AC-07-13).
 *
 * Pass the signed-in user's server client (createServerSupabaseClient): row level security limits every call to
 * the caller's own rows, so a call with another user's id reads and changes nothing.
 */

/** What a surface records; the database sets id and created_at. */
export interface SignalInput {
  readonly kind: SignalKind;
  /** Catalog dish id (`dim_dish.dish_id`). */
  readonly dishId: string;
  /** Required for `too_much` / `too_little` (the reason chip's dimension); dropped for every other kind. */
  readonly dimension?: FlavourDimension;
  readonly source: SignalSource;
}

/** One row of public.user_signals as the Data API returns it. */
export interface SignalRow {
  id: string;
  kind: SignalKind;
  dish_id: string;
  dimension: FlavourDimension | null;
  source: SignalSource;
  created_at: string;
  undone_at: string | null;
}

export class SignalInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignalInputError";
  }
}

const COLUMNS = "id, kind, dish_id, dimension, source, created_at, undone_at";
/** Same shape check as the table's (supabase/migrations/20261218150000_user_onboarding_tables.sql). */
const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const SCOPED_KINDS: readonly SignalKind[] = ["too_much", "too_little"];

/** Check a signal and turn it into the row to insert. Throws SignalInputError on anything the table would refuse. */
export function toSignalRow(userId: string, input: SignalInput) {
  if (!(SIGNAL_KINDS as readonly string[]).includes(input.kind)) {
    throw new SignalInputError(`unknown signal kind: ${String(input.kind)}`);
  }
  if (!(SIGNAL_SOURCES as readonly string[]).includes(input.source)) {
    throw new SignalInputError(`unknown signal source: ${String(input.source)}`);
  }
  if (typeof input.dishId !== "string" || !DISH_ID.test(input.dishId)) {
    throw new SignalInputError(`not a dish id: ${JSON.stringify(input.dishId)}`);
  }
  const scoped = SCOPED_KINDS.includes(input.kind);
  if (scoped && !(FLAVOUR_DIMENSIONS as readonly string[]).includes(input.dimension ?? "")) {
    throw new SignalInputError(`${input.kind} needs one of the 17 flavour dimensions, got ${String(input.dimension)}`);
  }
  return {
    user_id: userId,
    kind: input.kind,
    dish_id: input.dishId,
    dimension: scoped ? input.dimension! : null,
    source: input.source,
  };
}

function iso(ts: string): string {
  return new Date(ts).toISOString();
}

/** A stored row as the engine's ProfileSignal (ISO 8601 UTC timestamps, millisecond precision). */
export function fromSignalRow(row: SignalRow): ProfileSignal {
  return {
    id: row.id,
    kind: row.kind,
    dishId: row.dish_id,
    ...(row.dimension ? { dimension: row.dimension } : {}),
    source: row.source,
    createdAt: iso(row.created_at),
    undoneAt: row.undone_at === null ? null : iso(row.undone_at),
  };
}

/** Record one signal. */
export async function recordSignal(
  client: SupabaseClient,
  userId: string,
  input: SignalInput,
): Promise<ProfileSignal> {
  const [signal] = await recordSignals(client, userId, [input]);
  return signal;
}

/** Record several signals in one request (a finished swipe batch, 03-swipe.md): all are stored or none. */
export async function recordSignals(
  client: SupabaseClient,
  userId: string,
  inputs: readonly SignalInput[],
): Promise<ProfileSignal[]> {
  if (inputs.length === 0) return [];
  const rows = inputs.map((input) => toSignalRow(userId, input));
  const { data, error } = await client.from("user_signals").insert(rows).select(COLUMNS);
  if (error) throw new Error(`recording ${rows.length} signal(s) failed: ${error.message}`);
  return (data as SignalRow[]).map(fromSignalRow);
}

/**
 * Undo a signal: sets `undone_at` to now (the database's clock: trigger `user_signals_stamp_undo` replaces the value
 * sent here, so a server clock that runs behind cannot put an undo before its signal). Returns the undone signal, or null when there is no standing signal with
 * that id for this user (already undone, someone else's, or unknown), so a double tap is harmless.
 */
export async function undoSignal(
  client: SupabaseClient,
  userId: string,
  signalId: string,
): Promise<ProfileSignal | null> {
  const { data, error } = await client
    .from("user_signals")
    .update({ undone_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("id", signalId)
    .is("undone_at", null)
    .select(COLUMNS)
    .maybeSingle();
  if (error) throw new Error(`undoing signal ${signalId} failed: ${error.message}`);
  return data ? fromSignalRow(data as SignalRow) : null;
}

export interface ListSignalsOptions {
  /** Also return undone signals (the profile replay with `asOf` needs them). Default false. */
  readonly includeUndone?: boolean;
  /** Only these kinds, e.g. `["negative"]` for Not for me. */
  readonly kinds?: readonly SignalKind[];
  /** Only signals about this dish. */
  readonly dishId?: string;
  /** At most this many, newest first. */
  readonly limit?: number;
}

/** The user's signals, newest first (ties by id). Undone signals are left out unless asked for. */
export async function listSignals(
  client: SupabaseClient,
  userId: string,
  options: ListSignalsOptions = {},
): Promise<ProfileSignal[]> {
  let query = client.from("user_signals").select(COLUMNS).eq("user_id", userId);
  if (!options.includeUndone) query = query.is("undone_at", null);
  // Only the kinds the engine replays: the shared-scale kinds (crave / would_order / wouldnt_order, written by
  // feedback since issue 252) are not wired into the profile yet (issue 266), and an unknown kind must not reach the replay.
  query = query.in("kind", [...(options.kinds ?? SIGNAL_KINDS)]);
  if (options.dishId !== undefined) query = query.eq("dish_id", options.dishId);
  query = query.order("created_at", { ascending: false }).order("id", { ascending: false });
  if (options.limit !== undefined) query = query.limit(options.limit);
  const { data, error } = await query;
  if (error) throw new Error(`listing signals failed: ${error.message}`);
  return (data as SignalRow[]).map(fromSignalRow);
}
