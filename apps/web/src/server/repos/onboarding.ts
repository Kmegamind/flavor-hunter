import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { ProfileSnapshot } from "../../engine/profile/types";
import {
  DIETARY_RULES,
  FLAVOUR_DIMENSIONS,
  HEAT_LEVELS,
  NUMBING_SETTINGS,
  type DietaryRule,
  type FlavourGrammar,
  type FlavourVector,
  type HeatLevel,
  type NumbingSetting,
  type UserRules,
} from "../../engine/types";
import { SHOWN_DISH_SOURCE } from "../catalog/snapshot";
import { listSignals } from "../signals/signals";

/**
 * Onboarding answers and the profile tables (issue #32): homes, favourites, dietary rules, skip terms, heat,
 * custom dishes and taste profile snapshots (supabase/migrations/20261218150000_user_onboarding_tables.sql).
 * Each step saves on its own (AC-01-03), so every save replaces that step's answers and is safe to repeat.
 *
 * Pass the signed-in user's server client (createServerSupabaseClient): row level security limits every call to
 * the caller's own rows, so a call with another user's id reads and changes nothing.
 */

export class OnboardingInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OnboardingInputError";
  }
}

function fail(what: string, error: { message: string } | null): void {
  if (error) throw new Error(`${what} failed: ${error.message}`);
}

const iso = (ts: string) => new Date(ts).toISOString();

// ---------------------------------------------------------------------------------------------------------------
// Homes (01 step 1)

const PLACE_CODE = /^[A-Z]{2}$/;

/** The user's home places (ISO 3166-1 alpha-2), in their order. */
export async function getHomes(client: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await client
    .from("user_homes")
    .select("place_code")
    .eq("user_id", userId)
    .order("position");
  fail("reading homes", error);
  return (data ?? []).map((r) => r.place_code as string);
}

/** SQLSTATE `save_homes` raises for a refused code (malformed, duplicate or not in places): invalid_parameter_value. */
const SAVE_HOMES_REFUSED = "22023";

/**
 * Replace the signed-in user's homes with `placeCodes`, in that order. An empty list clears them (Skip for now).
 * One call to `public.save_homes` (AC-05-39, AC-05-40): one transaction on the caller's own rows (`auth.uid()`), so
 * `_userId` is not sent. A refused code throws OnboardingInputError (invalid_input); any other failure is a plain
 * error (save_failed, AC-05-35).
 */
export async function saveHomes(client: SupabaseClient, _userId: string, placeCodes: readonly string[]): Promise<void> {
  const codes = [...placeCodes];
  for (const code of codes) {
    if (!PLACE_CODE.test(code)) throw new OnboardingInputError(`not an ISO 3166-1 alpha-2 code: ${code}`);
  }
  if (new Set(codes).size !== codes.length) throw new OnboardingInputError("a home is listed twice");
  const { error } = await client.rpc("save_homes", { place_codes: codes });
  if (error?.code === SAVE_HOMES_REFUSED) throw new OnboardingInputError(`homes refused: ${error.message}`);
  fail("saving homes", error);
}

// ---------------------------------------------------------------------------------------------------------------
// Favourites (01 step 2)

/** A favourite is a catalog dish or one of the user's own custom dishes. */
export type Favourite = { readonly dishId: string } | { readonly customDishId: string };

const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
/** Lower- or upper-case hex uuid, 8-4-4-4-12. */
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** The user's favourites in position order (at most 3). */
export async function getFavourites(client: SupabaseClient, userId: string): Promise<Favourite[]> {
  const { data, error } = await client
    .from("user_favourites")
    .select("dish_id, custom_dish_id")
    .eq("user_id", userId)
    .order("position");
  fail("reading favourites", error);
  return (data ?? []).map((r) => (r.dish_id ? { dishId: r.dish_id } : { customDishId: r.custom_dish_id }));
}

/** Replace the user's favourites with `favourites` (0-3), in that order. */
export async function saveFavourites(
  client: SupabaseClient,
  userId: string,
  favourites: readonly Favourite[],
): Promise<void> {
  if (favourites.length > 3) throw new OnboardingInputError("at most 3 favourites (AC-01-15)");
  const rows = favourites.map((f, i) => {
    if ("dishId" in f) {
      if (!DISH_ID.test(f.dishId)) throw new OnboardingInputError(`not a dish id: ${JSON.stringify(f.dishId)}`);
      return { user_id: userId, position: i + 1, dish_id: f.dishId, custom_dish_id: null };
    }
    if (!UUID.test(f.customDishId)) throw new OnboardingInputError(`not a custom dish id: ${f.customDishId}`);
    return { user_id: userId, position: i + 1, dish_id: null, custom_dish_id: f.customDishId };
  });
  // AC-11-49: a dish no user may see (relabel_pending) is refused as input, as if it did not exist.
  const dishIds = [...new Set(rows.flatMap((r) => (r.dish_id ? [r.dish_id] : [])))];
  if (dishIds.length > 0) {
    const { data, error } = await client
      .from("dishes")
      .select("dish_id")
      .neq("source", SHOWN_DISH_SOURCE)
      .in("dish_id", dishIds);
    fail("reading favourite dishes", error);
    const hidden = (data ?? []).map((r) => r.dish_id as string);
    if (hidden.length > 0) throw new OnboardingInputError(`unknown dish id: ${JSON.stringify(hidden[0])}`);
  }
  // Remove positions past the new list first, so a dish moving up does not collide with its old row.
  fail(
    "removing favourites",
    (await client.from("user_favourites").delete().eq("user_id", userId).gt("position", rows.length)).error,
  );
  if (rows.length === 0) return;
  fail(
    "saving favourites",
    (await client.from("user_favourites").upsert(rows, { onConflict: "user_id,position" })).error,
  );
}

/** One `user_favourites` row: its stored position (1-3, gaps allowed after a removal) and the favourite. */
export interface FavouriteRow {
  readonly position: number;
  readonly favourite: Favourite;
}

/** The user's favourites with their positions, in position order (gaps allowed; AC-05-43). */
export async function getFavouriteRows(client: SupabaseClient, userId: string): Promise<FavouriteRow[]> {
  const { data, error } = await client
    .from("user_favourites")
    .select("position, dish_id, custom_dish_id")
    .eq("user_id", userId)
    .order("position");
  fail("reading favourites", error);
  return (data ?? []).map((r) => ({
    position: r.position as number,
    favourite: r.dish_id ? { dishId: r.dish_id as string } : { customDishId: r.custom_dish_id as string },
  }));
}

/**
 * One favourite at one position (AC-05-42): a single insert into `user_favourites`, so a failure stores nothing. A
 * malformed id or a catalog dish no user may see (relabel_pending, AC-11-49) is refused (OnboardingInputError); a
 * taken position, another user's custom dish or a row of another user throws (unique key, foreign key, row level
 * security).
 */
export async function insertFavouriteRow(
  client: SupabaseClient,
  userId: string,
  position: number,
  favourite: Favourite,
): Promise<void> {
  if (!Number.isInteger(position) || position < 1 || position > 3) {
    throw new OnboardingInputError(`not a favourite position: ${position}`);
  }
  let row: { user_id: string; position: number; dish_id: string | null; custom_dish_id: string | null };
  if ("dishId" in favourite) {
    if (!DISH_ID.test(favourite.dishId)) throw new OnboardingInputError(`not a dish id: ${JSON.stringify(favourite.dishId)}`);
    const { data, error } = await client
      .from("dishes")
      .select("dish_id")
      .eq("source", SHOWN_DISH_SOURCE)
      .eq("dish_id", favourite.dishId)
      .maybeSingle();
    fail("reading the favourite dish", error);
    if (!data) throw new OnboardingInputError(`unknown dish id: ${JSON.stringify(favourite.dishId)}`);
    row = { user_id: userId, position, dish_id: favourite.dishId, custom_dish_id: null };
  } else {
    if (!UUID.test(favourite.customDishId)) throw new OnboardingInputError(`not a custom dish id: ${favourite.customDishId}`);
    row = { user_id: userId, position, dish_id: null, custom_dish_id: favourite.customDishId };
  }
  fail("saving the favourite", (await client.from("user_favourites").insert(row)).error);
}

/**
 * Deletes the user's favourite at one position (AC-05-42), only while that position still holds `favourite` (its
 * `dish_id` or `custom_dish_id`), so a stale screen never deletes a dish another device put there. A single delete;
 * the custom dish row stays. True when a row was deleted; false when it was already gone.
 */
export async function deleteFavouriteRow(
  client: SupabaseClient,
  userId: string,
  position: number,
  favourite: Favourite,
): Promise<boolean> {
  let query = client.from("user_favourites").delete().eq("user_id", userId).eq("position", position);
  query = "dishId" in favourite ? query.eq("dish_id", favourite.dishId) : query.eq("custom_dish_id", favourite.customDishId);
  const { data, error } = await query.select("position");
  fail("removing the favourite", error);
  return (data ?? []).length > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Dietary rules (01 step 3, 07)

export type RulesRow = Record<DietaryRule, boolean>;

/** All 13 columns: exactly the selected rules are true; no rule implies another (AC-01-18). */
export function rulesToRow(rules: readonly DietaryRule[]): RulesRow {
  for (const rule of rules) {
    if (!(DIETARY_RULES as readonly string[]).includes(rule)) throw new OnboardingInputError(`unknown rule: ${rule}`);
  }
  return Object.fromEntries(DIETARY_RULES.map((rule) => [rule, rules.includes(rule)])) as RulesRow;
}

/** The rules switched on, in DIETARY_RULES order; a missing row means no rules. */
export function rulesFromRow(row: Partial<RulesRow> | null): DietaryRule[] {
  return DIETARY_RULES.filter((rule) => row?.[rule] === true);
}

export async function getRules(client: SupabaseClient, userId: string): Promise<DietaryRule[]> {
  const { data, error } = await client
    .from("user_rules")
    .select(DIETARY_RULES.join(", "))
    .eq("user_id", userId)
    .maybeSingle();
  fail("reading rules", error);
  return rulesFromRow(data as Partial<RulesRow> | null);
}

/** Store exactly `rules` (an empty list is valid: no rules). */
export async function saveRules(client: SupabaseClient, userId: string, rules: readonly DietaryRule[]): Promise<void> {
  const row = { user_id: userId, ...rulesToRow(rules), updated_at: new Date().toISOString() };
  fail("saving rules", (await client.from("user_rules").upsert(row, { onConflict: "user_id" })).error);
}

// ---------------------------------------------------------------------------------------------------------------
// Skip terms (01 step 3, 07)

/** Letters (any script, with accents), digits, spaces, apostrophes and hyphens. */
const SKIP_TERM = /^[\p{L}\p{M}\p{N}' -]+$/u;

/** Trimmed, single-spaced, lower case: how a skip term is stored and matched. Throws on anything else. */
export function normalizeSkipTerm(term: string): string {
  const t = term.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
  if (t.length < 1 || t.length > 60 || !SKIP_TERM.test(t)) {
    throw new OnboardingInputError(`not a skip term: ${JSON.stringify(term)}`);
  }
  return t;
}

export async function getSkipTerms(client: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await client
    .from("user_skip_terms")
    .select("term")
    .eq("user_id", userId)
    .order("created_at")
    .order("term");
  fail("reading skip terms", error);
  return (data ?? []).map((r) => r.term as string);
}

/** Replace the user's skip terms (normalised; duplicates after normalising are kept once). */
export async function saveSkipTerms(
  client: SupabaseClient,
  userId: string,
  terms: readonly string[],
): Promise<string[]> {
  const normalized = [...new Set(terms.map(normalizeSkipTerm))];
  let remove = client.from("user_skip_terms").delete().eq("user_id", userId);
  // Terms hold no comma, quote or bracket (normalizeSkipTerm), so quoting each one keeps the list unambiguous.
  if (normalized.length > 0) remove = remove.not("term", "in", `(${normalized.map((t) => `"${t}"`).join(",")})`);
  fail("removing skip terms", (await remove).error);
  if (normalized.length > 0) {
    const rows = normalized.map((term) => ({ user_id: userId, term }));
    fail(
      "saving skip terms",
      (await client.from("user_skip_terms").upsert(rows, { onConflict: "user_id,term", ignoreDuplicates: true }))
        .error,
    );
  }
  return normalized;
}

// ---------------------------------------------------------------------------------------------------------------
// Heat (01 step 4, 07)

export interface HeatSetting {
  readonly heat: HeatLevel;
  readonly numbing: NumbingSetting;
}

export interface StoredHeat extends HeatSetting {
  /** When the heat level last changed (ProfileInput.heatChangedAt); null if never changed after the first save. */
  readonly heatChangedAt: string | null;
}

export function heatToRow(setting: HeatSetting): { level: number; numbing: number } {
  const level = HEAT_LEVELS.indexOf(setting.heat);
  const numbing = NUMBING_SETTINGS.indexOf(setting.numbing);
  if (level < 0) throw new OnboardingInputError(`unknown heat level: ${String(setting.heat)}`);
  if (numbing < 0) throw new OnboardingInputError(`unknown numbing setting: ${String(setting.numbing)}`);
  return { level, numbing };
}

/**
 * The stored heat setting. Fails closed like the personal limits: no row, or a value out of range, reads as the
 * strictest setting (Not spicy, No numbing), never as a looser one.
 */
export function heatFromRow(
  row: { level: number; numbing: number; heat_changed_at: string | null } | null,
): StoredHeat {
  return {
    heat: (row && HEAT_LEVELS[row.level]) || "not_spicy",
    numbing: (row && NUMBING_SETTINGS[row.numbing]) || "no_numbing",
    heatChangedAt: row?.heat_changed_at ? iso(row.heat_changed_at) : null,
  };
}

/** The stored heat setting, or null if the user has not answered the heat step. */
export async function getHeat(client: SupabaseClient, userId: string): Promise<StoredHeat | null> {
  const { data, error } = await client
    .from("user_heat")
    .select("level, numbing, heat_changed_at")
    .eq("user_id", userId)
    .maybeSingle();
  fail("reading heat", error);
  return data ? heatFromRow(data) : null;
}

/**
 * Save the heat setting. The database stamps `heat_changed_at` whenever the level changes (trigger
 * `user_heat_stamp_change`), so My rules and onboarding call the same function.
 */
export async function saveHeat(client: SupabaseClient, userId: string, setting: HeatSetting): Promise<void> {
  const row = { user_id: userId, ...heatToRow(setting) };
  fail("saving heat", (await client.from("user_heat").upsert(row, { onConflict: "user_id" })).error);
}

// ---------------------------------------------------------------------------------------------------------------
// Everything the eligibility function needs (07)

/**
 * The user's rules for `eligible()`: dietary rules, heat, numbing, skip terms and Not for me. No heat row reads as the
 * strictest heat and numbing (fails closed).
 *
 * Not for me (issue 266; AC-11-48, AC-05-30, AC-07-13): a live row of the Not for me list (`user_dish_lists`, Don't
 * show again), an old Today card "Not for me" (a live `negative` signal with source `card`) and an old Swipe Nope (a
 * live `negative` signal with source `swipe`: Wouldn't order + Don't show again, the issue 247 mapping, owner answer
 * 2026-12-25). Undoing the signal brings the dish back. An old "Not for me" feedback answer (`negative`, source
 * `feedback`) reads as Wouldn't order: it down-ranks the dish in the taste model and never hides it. This only reads:
 * nothing here writes any dietary or list table.
 */
export async function getUserRules(client: SupabaseClient, userId: string): Promise<UserRules> {
  const [dietary, heat, skipTerms, negatives, listed] = await Promise.all([
    getRules(client, userId),
    getHeat(client, userId),
    getSkipTerms(client, userId),
    listSignals(client, userId, { kinds: ["negative"] }),
    notForMeListDishIds(client, userId),
  ]);
  const { heat: level, numbing } = heat ?? heatFromRow(null);
  return {
    dietary,
    heat: level,
    numbing,
    skipTerms,
    notForMe: [
      ...new Set([...negatives.filter((s) => s.source === "card" || s.source === "swipe").map((s) => s.dishId), ...listed]),
    ],
  };
}

/** Dish and version ids on the user's live Not for me list (`user_dish_lists`, AC-05-30). */
async function notForMeListDishIds(client: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await client
    .from("user_dish_lists")
    .select("dish_id, version_id")
    .eq("user_id", userId)
    .eq("list", "not_for_me")
    .is("removed_at", null);
  fail("reading the Not for me list", error);
  return ((data ?? []) as { dish_id: string; version_id: string }[]).flatMap((r) => [r.dish_id, r.version_id]);
}

// ---------------------------------------------------------------------------------------------------------------
// Custom dishes (08 AI lookup)

export interface CustomDishInput {
  readonly name: string;
  readonly nativeName?: string | null;
  readonly nativeLanguage?: string | null;
  readonly countryCode?: string | null;
  readonly description?: string | null;
  readonly flavourGrammar: FlavourGrammar;
  /** The 17-dimension estimate, each 0-1. */
  readonly flavour: FlavourVector;
}

export interface CustomDish extends CustomDishInput {
  readonly id: string;
  /** Always `llm_lookup`: a taste signal only, never recommended; every dietary status is `unknown` (AC-07-20). */
  readonly source: "llm_lookup";
  readonly createdAt: string;
}

/** Throws OnboardingInputError unless the grammar has its three tiers and the flavour has all 17 values in 0-1. */
export function checkCustomDish(input: CustomDishInput): void {
  const g = input.flavourGrammar as Partial<FlavourGrammar> | undefined;
  if (!g || !Array.isArray(g.base) || !Array.isArray(g.body) || !Array.isArray(g.accent)) {
    throw new OnboardingInputError("flavour grammar needs base, body and accent lists");
  }
  for (const dim of FLAVOUR_DIMENSIONS) {
    const v = (input.flavour as Partial<FlavourVector>)?.[dim];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
      throw new OnboardingInputError(`flavour estimate needs ${dim} in 0-1, got ${String(v)}`);
    }
  }
}

const CUSTOM_DISH_COLUMNS =
  "id, name, native_name, native_language, country_code, description, flavour_grammar, flavour, source, created_at";

interface CustomDishRow {
  id: string;
  name: string;
  native_name: string | null;
  native_language: string | null;
  country_code: string | null;
  description: string | null;
  flavour_grammar: FlavourGrammar;
  flavour: FlavourVector;
  source: "llm_lookup";
  created_at: string;
}

function fromCustomDishRow(row: CustomDishRow): CustomDish {
  return {
    id: row.id,
    name: row.name,
    nativeName: row.native_name,
    nativeLanguage: row.native_language,
    countryCode: row.country_code,
    description: row.description,
    flavourGrammar: row.flavour_grammar,
    flavour: row.flavour,
    source: row.source,
    createdAt: iso(row.created_at),
  };
}

/** Store a looked-up dish for this user only (AC-08-08). */
export async function createCustomDish(
  client: SupabaseClient,
  userId: string,
  input: CustomDishInput,
): Promise<CustomDish> {
  checkCustomDish(input);
  const flavour = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, input.flavour[d]]));
  const { data, error } = await client
    .from("custom_dishes")
    .insert({
      user_id: userId,
      name: input.name,
      native_name: input.nativeName ?? null,
      native_language: input.nativeLanguage ?? null,
      country_code: input.countryCode ?? null,
      description: input.description ?? null,
      flavour_grammar: input.flavourGrammar,
      flavour,
    })
    .select(CUSTOM_DISH_COLUMNS)
    .single();
  fail("saving the custom dish", error);
  return fromCustomDishRow(data as CustomDishRow);
}

/** The user's custom dishes with these ids (unknown ids and other users' dishes are left out). */
export async function getCustomDishes(
  client: SupabaseClient,
  userId: string,
  ids: readonly string[],
): Promise<CustomDish[]> {
  if (ids.length === 0) return [];
  const { data, error } = await client
    .from("custom_dishes")
    .select(CUSTOM_DISH_COLUMNS)
    .eq("user_id", userId)
    .in("id", [...ids]);
  fail("reading custom dishes", error);
  return (data as CustomDishRow[]).map(fromCustomDishRow);
}

// ---------------------------------------------------------------------------------------------------------------
// Taste profile snapshots (05)

/** What produced a snapshot. */
export type SnapshotTrigger = "onboarding" | "swipe" | "refresh" | "feedback";

export interface StoredSnapshot {
  readonly id: string;
  readonly trigger: SnapshotTrigger;
  readonly snapshot: ProfileSnapshot;
  readonly createdAt: string;
}

export async function saveProfileSnapshot(
  client: SupabaseClient,
  userId: string,
  snapshot: ProfileSnapshot,
  trigger: SnapshotTrigger,
): Promise<StoredSnapshot> {
  const { data, error } = await client
    .from("taste_profile_snapshots")
    .insert({ user_id: userId, engine_version: snapshot.engineVersion, trigger, snapshot })
    .select("id, trigger, snapshot, created_at")
    .single();
  fail("saving the profile snapshot", error);
  return { id: data!.id, trigger: data!.trigger, snapshot: data!.snapshot, createdAt: iso(data!.created_at) };
}

/** The newest snapshots first; My Taste reads two (current bands and the previous ones for "Changed"). */
export async function latestProfileSnapshots(
  client: SupabaseClient,
  userId: string,
  limit = 2,
): Promise<StoredSnapshot[]> {
  const { data, error } = await client
    .from("taste_profile_snapshots")
    .select("id, trigger, snapshot, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  fail("reading profile snapshots", error);
  return (data ?? []).map((r) => ({ id: r.id, trigger: r.trigger, snapshot: r.snapshot, createdAt: iso(r.created_at) }));
}
