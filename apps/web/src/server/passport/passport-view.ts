import "server-only";

import type { ProfileSignal } from "../../engine/profile/types";
import type { PassportStampsView, PassportView, StampGroupView, StampView } from "../../features/passport/model";
import { RECENT_STAMPS } from "../../features/passport/model";
import type { LedgerList } from "../../features/ledger/model";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { PlaceIndex } from "../places/places";
import { swipeDeck } from "../swipe/cards";
import type { PassportGroup, PassportSummary } from "./passport";

/**
 * The Passport's screen data (issue #91; docs/features/06-passport.md AC-06-07 to AC-06-11): the Food passport
 * section on My Taste and the full Passport.
 *
 * - Stamps come from the one Passport summary (src/server/passport/passport.ts via getPassport), so the counts here
 *   always match the identity card. Stamps are history: they are not re-filtered by the user's current rules. Names
 *   come from the catalog; a stamp whose dish left the catalog cannot be named and is not drawn (it still counts, as
 *   on the identity card). Place names and flags come only from the places table (AC-06-12); a dish with no known
 *   country is grouped under its cuisine region and does not count as a place (AC-06-11).
 * - Want to eat (AC-06-10): the dishes on My Taste's Want to eat list (the `lists` dep: myDishes, the one reader of the
 *   list rules, issue 253), shown as outline stamps that open the dish with Eat this. Those dishes come only from getEligibleDishes(userId,
 *   "eat_this"): a dish that now breaks a rule, or whose composition is unknown for one, is never offered (AC-07-17).
 *   They are dressed with the Swipe deck's card builder, so the detail sheet shows the same card and diet notes.
 *
 * Events (through logEvent; a lost event never fails the screen): `passport_opened` with `n_stamps`, `n_places`.
 */

export interface PassportViewDeps {
  passport(userId: string): Promise<PassportSummary>;
  /** Catalog names of these dishes; ids no longer in the catalog are left out. */
  dishNames(dishIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  places(): Promise<PlaceIndex>;
  /**
   * The My dishes lists (issue 253: myDishes over the user's taste rows, src/server/ledger/my-dishes.ts), each newest
   * first. Want to eat is read only from here (AC-06-10, AC-11-48 one reader).
   */
  lists(userId: string): Promise<Readonly<Record<LedgerList, readonly { readonly dishId: string }[]>>>;
  /** Unused since issue 253 (the old signal reading of Want to try); kept optional for older callers. */
  signals?(userId: string): Promise<readonly ProfileSignal[]>;
  readonly eligibility: EligibilityDeps;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

function groupHead(g: Exclude<PassportGroup, { kind: "unknown" }>): {
  key: string;
  title: string;
  flag: string | null;
} {
  return g.kind === "place"
    ? {
        key: `place:${g.place.iso2}`,
        title: g.place.displayName,
        flag: g.place.flag,
      }
    : { key: `region:${g.region}`, title: g.region, flag: null };
}

/**
 * The stamps for My Taste and the full Passport. Throws when a read fails.
 *
 * `seenAt`: when the user last saw their stamps (their newest `my_taste_opened` or `passport_opened`, or null if
 * never; src/server/passport/stamps-seen.ts). A stamp first earned after it is marked `isNew` so it plays stamp-in
 * (AC-06-05); a repeat meal of an older stamp is not a new stamp. Without `seenAt` nothing is marked.
 */
export async function loadPassportStamps(
  deps: PassportViewDeps,
  userId: string,
  opts: { seenAt?: string | null } = {},
): Promise<PassportStampsView> {
  const summary = await deps.passport(userId);
  const ids = summary.stamps.map((s) => s.dishId);
  const names = ids.length > 0 ? await deps.dishNames(ids) : new Map<string, string>();
  const counts = new Map(summary.stamps.map((s) => [s.dishId, s.count]));
  const seen = opts.seenAt === undefined ? undefined : opts.seenAt === null ? null : Date.parse(opts.seenAt);
  const fresh = new Set(
    seen === undefined
      ? []
      : summary.stamps.filter((s) => seen === null || Date.parse(s.firstEatenAt) > seen).map((s) => s.dishId),
  );
  // Newest first, everywhere: the recent grid and the stamps inside each section.
  const byRecency = [...summary.stamps].sort(
    (a, b) => b.lastEatenAt.localeCompare(a.lastEatenAt) || a.dishId.localeCompare(b.dishId),
  );
  const rank = new Map(byRecency.map((s, i) => [s.dishId, i]));

  const views = new Map<string, StampView>();
  const groups: StampGroupView[] = [];
  for (const g of summary.groups) {
    if (g.kind === "unknown") continue; // dishes that left the catalog: no name, no place
    const head = groupHead(g);
    const place = { name: head.title, flag: head.flag };
    const stamps = [...g.dishIds]
      .sort((a, b) => rank.get(a)! - rank.get(b)!)
      .flatMap((dishId): StampView[] => {
        const name = names.get(dishId);
        if (!name) return [];
        const view: StampView = {
          dishId,
          name,
          place,
          count: counts.get(dishId) ?? 1,
          ...(seen === undefined ? {} : { isNew: fresh.has(dishId) }),
        };
        views.set(dishId, view);
        return [view];
      });
    if (stamps.length > 0) groups.push({ ...head, stamps });
  }

  const recent = byRecency.flatMap((s) => views.get(s.dishId) ?? []).slice(0, RECENT_STAMPS);

  return { nDishes: summary.nDishes, nPlaces: summary.nPlaces, recent, groups };
}

/**
 * The full Passport: the stamps and the Want to try outline stamps. Throws when a read fails. `seenAt` as in
 * loadPassportStamps: with it, a stamp earned since the last My Taste or Passport visit is marked new (AC-06-05).
 */
export async function loadPassport(
  deps: PassportViewDeps,
  userId: string,
  opts: { seenAt?: string | null } = {},
): Promise<PassportView> {
  const [stamps, lists] = await Promise.all([loadPassportStamps(deps, userId, opts), deps.lists(userId)]);
  // In the list's order (newest first, AC-05-17).
  const ids = lists.want_to_try.map((e) => e.dishId);
  if (ids.length === 0) return { ...stamps, wantToTry: [] };
  const [eligible, places] = await Promise.all([
    getEligibleDishes(userId, "eat_this", deps.eligibility),
    deps.places(),
  ]);
  const cards = ids.map((dishId, i) => ({
    position: i + 1,
    dishId,
    mealRole: null,
    action: null,
  }));
  return { ...stamps, wantToTry: swipeDeck(cards, eligible, places) };
}

/** Log `passport_opened`; a lost event never fails the screen. */
export async function openPassport(
  deps: Pick<PassportViewDeps, "logEvent">,
  userId: string,
  view: { nDishes: number; nPlaces: number },
): Promise<void> {
  try {
    await deps.logEvent(userId, "passport_opened", {
      n_stamps: view.nDishes,
      n_places: view.nPlaces,
    });
  } catch (err) {
    console.error("passport_opened event failed", err instanceof Error ? err.name : "unknown");
  }
}
