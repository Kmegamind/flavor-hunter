import "server-only";

import { DEFAULT_ENGINE_CONFIG } from "../../engine/profile/config";
import { LEDGER_LISTS, type LedgerList, type LedgerSource } from "../../features/ledger/model";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { tasteEvents, type EventSource, type TasteRows } from "../taste/taste-input";

/**
 * The My dishes lists (issue 253; docs/features/05-my-taste.md AC-05-17, AC-05-18, AC-05-30; 11 AC-11-48; DESIGN 6.9
 * "List"), read from the same events the taste model replays (`tasteEvents`, src/server/taste/taste-input.ts): rows on
 * the shared scale directly, old rows through the one AC-11-48 reader. So My Taste, Swipe, Today and the Passport agree
 * on every dish.
 *
 * Each dish's newest event decides where it is (a move replaces the answer, AC-12-08), so a dish is on one list at most:
 * - Liked (`loved`): a Crave or Would order answer, or a move onto Liked; Crave carries the star (AC-05-17).
 * - Want to eat (`want_to_try`): a save (a Swipe Want to try, a Want to eat row, an old save).
 * - Not for me: a Wouldn't order with Don't show again (AC-05-30); a plain Wouldn't order and No impression put the
 *   dish on no list. Eat this and cooking change no list.
 * - An onboarding favourite (AC-01) with no answer on that dish is listed on Liked, display only (AC-05-17 revised
 *   2026-12-26): `favourite: true`, no star, dated by its onboarding date. It stays a non-answer for the replay and
 *   scoring (AC-12-04): this list reads `tasteEvents` and adds nothing to it.
 *
 * Each list is newest first; Liked lists its Crave part first, each part newest first.
 */

export interface MyDishEntry {
  /** The catalog row (version) the answer is about. */
  readonly dishId: string;
  /** When the dish went on the list (ISO 8601). */
  readonly at: string;
  /** Where it came from (AC-05-18); `my_taste` for a move made on My Taste. */
  readonly source: LedgerSource;
  /** The star: true only on Liked, for a Crave. */
  readonly crave: boolean;
  /** True only for an onboarding favourite with no answer on that dish (AC-05-17): Liked, no star, display only. */
  readonly favourite: boolean;
}

const LEDGER_SOURCE: Readonly<Record<EventSource, LedgerSource>> = {
  swipe: "swipe",
  card: "today",
  feedback: "feedback",
  my_taste: "my_taste",
  onboarding: "my_taste",
  meal: "my_taste",
};

const newestFirst = (a: MyDishEntry, b: MyDishEntry) => {
  const d = Date.parse(b.at) - Date.parse(a.at);
  return d !== 0 ? d : a.dishId < b.dishId ? -1 : a.dishId > b.dishId ? 1 : 0;
};

/**
 * No catalog: every row is read under its own version id (or, without one, its dish id, as the AC-11-48 reader does).
 * The lists need the catalog only to resolve a shared-scale row stored without a version id, which no list-moving
 * row is (the insert triggers set it, AC-12-02), so the app reads the lists without loading the catalog.
 */
const NO_CATALOG: CatalogSnapshot = Object.freeze({
  engineVersion: "none",
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishes: [],
  dishById: new Map(),
  regionPriors: [],
  loadMs: 0,
});

export function myDishes(rows: TasteRows, snapshot: CatalogSnapshot = NO_CATALOG): Record<LedgerList, MyDishEntry[]> {
  const where = new Map<string, { list: LedgerList; entry: MyDishEntry } | null>();
  for (const { at, event, source } of tasteEvents(rows, snapshot)) {
    const v = event.version_id;
    const put = (list: LedgerList, crave = false, favourite = false) =>
      where.set(v, { list, entry: { dishId: v, at, source: LEDGER_SOURCE[source ?? "my_taste"], crave, favourite } });
    switch (event.kind) {
      case "answer":
        if (event.answer === "crave" || event.answer === "would_order") put("loved", event.answer === "crave");
        else if (event.answer === "wouldnt_order" && (event.chips ?? []).some((c) => c.kind === "dont_show_again")) put("not_for_me");
        else where.set(v, null);
        break;
      case "list_move":
        if (event.to === "crave" || event.to === "would_order") put("loved", event.to === "crave");
        else where.set(v, null);
        break;
      case "saved":
        put("want_to_try");
        break;
      case "favourite":
        // Listed only while the dish has no answer or move; an answer always replaces it (AC-12-08).
        if (!where.has(v)) put("loved", false, true);
        break;
      default:
        break; // eat_this, cooked: no list
    }
  }
  const lists = Object.fromEntries(LEDGER_LISTS.map((l) => [l, [] as MyDishEntry[]])) as Record<LedgerList, MyDishEntry[]>;
  for (const w of where.values()) if (w) lists[w.list].push(w.entry);
  for (const l of LEDGER_LISTS) lists[l].sort(newestFirst);
  lists.loved = [...lists.loved.filter((e) => e.crave), ...lists.loved.filter((e) => !e.crave)];
  return lists;
}
