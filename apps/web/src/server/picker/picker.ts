import "server-only";

import { findTerms, LEXICON, norm } from "../../engine/lexicon/lexicon";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "../eligibility/service";
import type { Segment } from "../../engine/today/rank-today";
import { eligiblePickView } from "../today/pick-view";
import type { TodayPickView, TodayUserContext } from "../today/picks";

/**
 * The shared picker behind the reason chips "Has something I don't eat" (ingredient mode) and "Not the version I know"
 * (version mode), issue 282: docs/features/12-taste-model.md AC-12-05, AC-12-30, AC-12-32; 11 AC-11-54; 07 AC-07-12,
 * AC-07-26; 02 AC-02-36; 04 AC-04-07, AC-04-17. One server module for every surface that opens it.
 *
 *   - Ingredient mode lists the dish's `dish_ingredients` rows, one row per distinct stored term, tier then position
 *     order, shown as the catalog writes the ingredient. The stored term is the canonical term of every lexicon
 *     skip-synonym group the phrase holds (several groups: each term, S4), or the normalised phrase when it holds none
 *     (AC-12-32). A pick writes every term of that row to `user_skip_terms`; the shared eligibility function then
 *     applies them through the existing skip-term matching (AC-07-12). Nothing here decides eligibility.
 *   - Version mode lists the other versions of the shown dish's concept among the dishes the shared eligibility
 *     function hands out for this user (AC-07-17), so a version that breaks a rule, has unknown composition, is
 *     relabel_pending or is on Not for me is never listed or accepted (AC-12-30). A pick stores a row in
 *     `user_version_choices` (AC-11-54); Undo sets its `undone_at`.
 */

/** One `public.dish_ingredients` row (pipeline marts/dish_ingredients.sql). */
export interface DishIngredientRow {
  readonly dish_id: string;
  readonly tier: string;
  readonly position: number;
  readonly ingredient: string;
  readonly ingredient_norm: string;
  readonly prominence?: number | null;
  readonly drives?: readonly string[] | null;
  readonly is_optional: boolean;
}

export interface IngredientOption {
  /** The ingredient as the catalog writes it (the row's title). */
  readonly ingredient: string;
  /** The first of `terms`. */
  readonly term: string;
  /** Every term confirming this row writes to `user_skip_terms` (AC-12-32). */
  readonly terms: readonly string[];
  readonly optional: boolean;
}

export interface VersionOption {
  readonly versionId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  /** The version's note from the catalog snapshot (AC-11-59), shown as the row's subtitle (DESIGN 5.9a); null when none. */
  readonly versionNote: string | null;
}

export type Outcome<T, E extends string> = { ok: true; result: T } | { ok: false; error: E };
export type PickerError = "unauthorized" | "not_found" | "not_allowed";

const TIER_ORDER: Readonly<Record<string, number>> = { base: 0, body: 1, accent: 2 };
/** `user_skip_terms.term` holds 1 to 60 characters. */
const TERM_MAX = 60;

/** A term as `user_skip_terms` stores it: the lexicon's norm (lower case, single spaces), at most 60 characters. */
function storedTerm(phrase: string): string {
  const t = norm(phrase);
  if (t.length <= TERM_MAX) return t;
  // Cut at a word boundary, so the shorter phrase still matches the ingredient as whole words.
  const cut = t.slice(0, TERM_MAX + 1);
  const space = cut.lastIndexOf(" ");
  return (space > 0 ? cut.slice(0, space) : t.slice(0, TERM_MAX)).trim();
}

const GROUPS = Object.entries(LEXICON.skip_synonyms).map(([canonical, synonyms]) => ({
  canonical,
  terms: [canonical, ...synonyms],
}));

/**
 * The terms a phrase is stored as (AC-12-32, Q3, S4): the canonical term of each skip-synonym group it holds, in the
 * lexicon's group order; with none, the normalised phrase itself (never dropped).
 */
export function termsOf(phrase: string): string[] {
  const groups = GROUPS.filter((g) => findTerms(phrase, g.terms).length > 0).map((g) => storedTerm(g.canonical));
  if (groups.length > 0) return [...new Set(groups)].filter((t) => t !== "");
  const own = storedTerm(phrase);
  return own === "" ? [] : [own];
}

const sortedRows = (rows: readonly DishIngredientRow[]) =>
  [...rows].sort((a, b) => (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9) || a.position - b.position);

/** Pure: the ingredient picker rows of one dish (AC-12-32): one per distinct stored term, tier then position order. */
export function ingredientOptions(rows: readonly DishIngredientRow[]): IngredientOption[] {
  const out: IngredientOption[] = [];
  const seen = new Set<string>();
  for (const row of sortedRows(rows)) {
    const terms = termsOf(row.ingredient_norm || row.ingredient);
    if (terms.length === 0) continue;
    const key = [...terms].sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ingredient: row.ingredient, term: terms[0]!, terms, optional: row.is_optional });
  }
  return out;
}

/**
 * Pure: the version picker rows (AC-12-30): the other versions of the shown dish's concept among the dishes the shared
 * eligibility function returned for this user, in catalog order. `conceptId` names the concept when the shown version
 * itself is not among them (e.g. it broke a rule set after the meal).
 */
export function versionOptions(eligible: EligibleDishes, shownVersionId: string, conceptId?: string): VersionOption[] {
  const concept = conceptId ?? eligible.dishById.get(shownVersionId)?.dish.conceptId;
  if (concept === undefined) return [];
  return eligible.dishes
    .filter(({ dish }) => dish.conceptId === concept && dish.dishId !== shownVersionId)
    .map(({ dish }) => ({
      versionId: dish.dishId,
      name: dish.canonicalName,
      variantLabel: dish.variantLabel,
      versionNote: dish.versionNote?.trim() ? dish.versionNote : null,
    }));
}

// ------------------------------------------------------------------ with dependencies

export interface PickerDeps {
  /** The shared eligibility entry point's dependencies (07): session, rules and catalog. */
  readonly eligibility: EligibilityDeps;
  catalog(): Promise<CatalogSnapshot>;
  /** The dish's `dish_ingredients` rows. */
  ingredients(dishId: string): Promise<DishIngredientRow[]>;
  /** Adds the terms to the user's skip terms; a term already there stays one row. */
  addSkipTerms(userId: string, terms: readonly string[]): Promise<void>;
  insertVersionChoice(userId: string, choice: { conceptId: string; versionId: string }): Promise<{ id: string }>;
  /** Sets `undone_at` on a live choice of the user's; false when there is none with that id. */
  undoVersionChoice(userId: string, choiceId: string): Promise<boolean>;
  /**
   * True when the user's choice with that id is already undone (a repeated Undo, AC-02-44). Absent (test stand-ins):
   * a repeated Undo is not found.
   */
  versionChoiceUndone?(userId: string, choiceId: string): Promise<boolean>;
  /** The user's Today context, for the Taste of home flag of a version picked on a Today card (absent: no flag). */
  userContext?(userId: string): Promise<TodayUserContext>;
}

/** The Today card a version pick was made on (AC-02-36): its slot, segment and session. */
export interface TodayCardRef {
  readonly slot: number;
  readonly segment: Segment;
  readonly sessionId: string;
}

export interface VersionPickResult {
  readonly choiceId: string;
  readonly conceptId: string;
  readonly versionId: string;
  /**
   * On a Today card only: the picked version's card, built from getEligibleDishes(userId, "today") (AC-07-17); the
   * client shows exactly this. Null when it cannot be built (the version is then not eligible, which the pick refused).
   */
  readonly pick?: TodayPickView | null;
}

/** The caller must be the signed-in user: a request never writes or reads another user's rows. */
async function isSessionUser(deps: PickerDeps, userId: string): Promise<boolean> {
  return (await deps.eligibility.sessionUserId()) === userId;
}

/** The ingredient rows of a shown dish (AC-12-32); a dish not in the catalog (or relabel_pending, AC-11-49) is not found. */
export async function listIngredients(
  deps: PickerDeps,
  userId: string,
  versionId: string,
): Promise<Outcome<{ options: IngredientOption[] }, PickerError>> {
  if (!(await isSessionUser(deps, userId))) return { ok: false, error: "unauthorized" };
  const snapshot = await deps.catalog();
  if (!snapshot.dishById.has(versionId)) return { ok: false, error: "not_found" };
  return { ok: true, result: { options: ingredientOptions(await deps.ingredients(versionId)) } };
}

/**
 * Stores a picked ingredient as skip terms (AC-07-26, AC-12-32). The request names the dish, the tapped row by its
 * `ingredient` (as `listIngredients` returned it) and that row's term; the server writes the terms of every row with
 * that title (their union: two rows can share a title), mapped through the lexicon here, so a raw phrase from the
 * client is stored as the group term. An `ingredient` that is not a row of the dish, or a term that none of those
 * rows hold, is refused and nothing is written.
 *
 * Without `ingredient` the term alone names the rows: rows whose phrase it is win; otherwise every row holding it is a
 * candidate and only the terms all candidates share are written, so a term shared by two rows ("lamb" in "lamb
 * liver" and "lamb shoulder") never writes a term of a row the user did not tap ("offal").
 */
export async function pickIngredient(
  deps: PickerDeps,
  userId: string,
  input: { versionId: string; term: string; ingredient?: string },
): Promise<Outcome<{ term: string; terms: string[] }, PickerError>> {
  if (!(await isSessionUser(deps, userId))) return { ok: false, error: "unauthorized" };
  const snapshot = await deps.catalog();
  if (!snapshot.dishById.has(input.versionId)) return { ok: false, error: "not_found" };
  const asked = norm(input.term);
  if (asked === "") return { ok: false, error: "not_allowed" };
  const rows = (await deps.ingredients(input.versionId)).map((row) => {
    const phrase = row.ingredient_norm || row.ingredient;
    const terms = termsOf(phrase);
    const phrases = [norm(row.ingredient_norm), norm(row.ingredient), storedTerm(phrase)];
    return { row, terms, phrases, names: [...terms, ...phrases] };
  });

  let candidates: typeof rows;
  if (input.ingredient !== undefined) {
    const tapped = norm(input.ingredient);
    candidates = rows.filter((r) => tapped !== "" && (norm(r.row.ingredient) === tapped || norm(r.row.ingredient_norm) === tapped));
    if (candidates.length === 0 || !candidates.some((r) => r.names.includes(asked))) return { ok: false, error: "not_allowed" };
  } else {
    const byPhrase = rows.filter((r) => r.phrases.includes(asked));
    candidates = byPhrase.length > 0 ? byPhrase : rows.filter((r) => r.terms.includes(asked));
  }
  if (candidates.length === 0) return { ok: false, error: "not_allowed" };
  // A tapped title writes the union of the terms of every row with that title, so the pick never covers less than
  // a listed row promises. A bare term writes only the terms every candidate shares; one row gives exactly its terms.
  const written =
    input.ingredient !== undefined
      ? [...new Set(candidates.flatMap((r) => r.terms))]
      : candidates[0]!.terms.filter((t) => candidates.every((r) => r.terms.includes(t)));
  if (written.length === 0) return { ok: false, error: "not_allowed" };
  await deps.addSkipTerms(userId, written);
  return { ok: true, result: { term: written[0]!, terms: written } };
}

/** The other versions of the shown dish's concept that pass the user's rules (AC-12-30). */
export async function listVersions(
  deps: PickerDeps,
  userId: string,
  versionId: string,
): Promise<Outcome<{ options: VersionOption[] }, PickerError>> {
  if (!(await isSessionUser(deps, userId))) return { ok: false, error: "unauthorized" };
  const shown = (await deps.catalog()).dishById.get(versionId);
  if (!shown) return { ok: false, error: "not_found" };
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  return { ok: true, result: { options: versionOptions(eligible, versionId, shown.conceptId) } };
}

/**
 * Stores a picked version as the user's version choice for the concept (AC-11-54, AC-12-05). Refused, with nothing
 * stored: the shown version itself, a version of another concept, and a version that does not pass the shared
 * eligibility function for this user (a rule breaker, unknown composition, relabel_pending, Not for me; AC-12-30).
 */
export async function pickVersion(
  deps: PickerDeps,
  userId: string,
  input: { versionId: string; pickedVersionId: string; card?: TodayCardRef },
): Promise<Outcome<VersionPickResult, PickerError>> {
  if (!(await isSessionUser(deps, userId))) return { ok: false, error: "unauthorized" };
  const shown = (await deps.catalog()).dishById.get(input.versionId);
  if (!shown) return { ok: false, error: "not_found" };
  if (input.pickedVersionId === input.versionId) return { ok: false, error: "not_allowed" };
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  const allowed = versionOptions(eligible, input.versionId, shown.conceptId).some((o) => o.versionId === input.pickedVersionId);
  if (!allowed) return { ok: false, error: "not_allowed" };
  const { id } = await deps.insertVersionChoice(userId, { conceptId: shown.conceptId, versionId: input.pickedVersionId });
  const result = { choiceId: id, conceptId: shown.conceptId, versionId: input.pickedVersionId };
  if (!input.card) return { ok: true, result };
  // The Today card for the picked version, from the same strict read that allowed it (AC-02-36, AC-07-04, AC-07-12,
  // AC-07-15) [safety]: its own notes, hidden-ingredient risks and the user's diet rules, never the old card's.
  const context = deps.userContext ? await deps.userContext(userId) : null;
  const pick = eligiblePickView(
    { slot: input.card.slot, segment: input.card.segment, dishId: input.pickedVersionId, tag: null },
    eligible,
    context,
  );
  return { ok: true, result: { ...result, pick } };
}

export interface VersionUndoResult {
  readonly choiceId: string;
  /**
   * On a Today card only: the card of the version shown before the pick, rebuilt from a fresh
   * getEligibleDishes(userId, "today") read (AC-02-36, AC-07-17); null when that read no longer returns it (a rule
   * added since the switch excludes it, AC-07-18, AC-07-26) [safety]. The client shows exactly this, never its own copy.
   */
  readonly pick?: TodayPickView | null;
  /** Set on the answer to a repeated Undo (AC-02-44): the choice was already undone; nothing changed now. */
  readonly alreadyUndone?: true;
}

/**
 * Undo of a version pick (AC-02-36, PRD rule 4): the choice made before it, or none, applies again. From a Today card
 * (`card` with the old `versionId`) the answer also carries the old version's card, re-checked [safety]; a repeated
 * Undo rebuilds it from a fresh read too, never from the first answer (AC-02-44).
 */
export async function undoVersionPick(
  deps: PickerDeps,
  userId: string,
  choiceId: string,
  card?: TodayCardRef & { readonly versionId: string },
): Promise<Outcome<VersionUndoResult, PickerError>> {
  if (!(await isSessionUser(deps, userId))) return { ok: false, error: "unauthorized" };
  let already = false;
  if (!(await deps.undoVersionChoice(userId, choiceId))) {
    // A repeated Undo (a retry, a double tap, a lost answer) is answered as already undone, not as an error (AC-02-44).
    if (!(await deps.versionChoiceUndone?.(userId, choiceId))) return { ok: false, error: "not_found" };
    already = true;
  }
  const flag = already ? { alreadyUndone: true as const } : {};
  if (!card) return { ok: true, result: { choiceId, ...flag } };
  // The strict read after the undo, so a skip term or diet rule added since the switch is applied (PRD rule 2).
  const eligible = await getEligibleDishes(userId, "today", deps.eligibility);
  const context = deps.userContext ? await deps.userContext(userId) : null;
  const pick = eligiblePickView(
    { slot: card.slot, segment: card.segment, dishId: card.versionId, tag: null },
    eligible,
    context,
  );
  return { ok: true, result: { choiceId, pick, ...flag } };
}
