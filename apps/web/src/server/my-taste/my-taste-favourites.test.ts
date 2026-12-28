/**
 * Issue #309: the My Taste view carries the user's favourites for the Favourites row (docs/features/05-my-taste.md
 * AC-05-41, AC-05-43). Written before the code (test writer, issue #309).
 *
 * Interface these tests expect:
 *   MyTasteDeps.favourites(userId): Promise<{ name: string }[]>   // the user's favourites in position order
 *                                                                  // (loadMyFavourites, ./favourites.ts)
 *   MyTasteView.favourites: readonly { readonly name: string }[]  // src/features/my-taste/model.ts
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { placeIndex } from "../places/places";
import { summarizePassport } from "../passport/passport";
import { loadMyTaste, type MyTasteDeps } from "./my-taste";

const PLACES = placeIndex([{ iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] }]);

function deps(favourites: () => Promise<{ name: string }[]>): MyTasteDeps {
  return {
    profile: async () => ({ displayName: null, onboardingCompletedAt: "2026-12-01T00:00:00.000Z" }),
    homes: async () => ["JP"],
    tasteProfile: async () => ({ tags: [], startingDishes: [] }),
    passport: async () => summarizePassport([], PLACES),
    places: async () => PLACES,
    hasBadge: async () => false,
    clearBadge: async () => {},
    logEvent: async () => {},
    favourites,
  } as MyTasteDeps;
}

describe("loadMyTaste: favourites for the Favourites row (AC-05-41, AC-05-43)", () => {
  it("passes the favourites' names in position order", async () => {
    const view = await loadMyTaste(deps(async () => [{ name: "Synthetic one" }, { name: "Synthetic three" }]), "u");
    expect((view as unknown as { favourites: unknown }).favourites).toEqual([
      { name: "Synthetic one" },
      { name: "Synthetic three" },
    ]);
  });

  it("no favourites: an empty list (the row then reads 'No favourites')", async () => {
    const view = await loadMyTaste(deps(async () => []), "u");
    expect((view as unknown as { favourites: unknown }).favourites).toEqual([]);
  });

  it("a failed favourites read fails the load, so the screen shows its error state", async () => {
    await expect(
      loadMyTaste(
        deps(async () => {
          throw new Error("db down");
        }),
        "u",
      ),
    ).rejects.toThrow();
  });
});
