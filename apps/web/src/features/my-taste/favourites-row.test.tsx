// @vitest-environment jsdom
/**
 * Issue #309: the Favourites row of My Taste (docs/features/05-my-taste.md AC-05-41; DESIGN 6.8 row 2 "Favourites
 * part"). Written before the code (test writer, issue #309).
 *
 * Interface these tests expect:
 *   MyTasteView.favourites: readonly { readonly name: string }[]   (position order; src/features/my-taste/model.ts)
 *   MY_FAVOURITES_HREF = "/my-taste/favourites"                     (src/lib/routes.ts)
 *   FavouritesRow({ favourites }) from ./favourites-row, rendered by MyTasteScreen directly under the Home row.
 * The row's title is the names joined by " · " in position order, or "No favourites"; its screen reader name
 * always starts with "Favourites:"; it links to the Favourites screen.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import * as routes from "../../lib/routes";
import type { MyTasteView } from "./model";
import { MyTasteScreen } from "./my-taste-screen";

const VIEW = {
  displayName: null,
  level: { level: 1, name: "Taster" },
  next: null,
  progress: null,
  tags: [],
  tasteProfile: { tags: [], startingDishes: [] },
  nDishes: 0,
  nPlaces: 0,
  homes: [{ iso2: "MX", displayName: "Mexico", flag: "\u{1F1F2}\u{1F1FD}" }],
  favourites: [{ name: "Synthetic soup" }, { name: "Synthetic noodles" }, { name: "Synthetic stew" }],
  onboarded: true,
} as MyTasteView;

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const FAV_HREF = () => (routes as Record<string, unknown>).MY_FAVOURITES_HREF;
const favRow = () => screen.getByRole("link", { name: /^Favourites:/ });
const homeRow = () => screen.getByRole("link", { name: /^Home: / });

function renderScreen(view: MyTasteView = VIEW) {
  render(<MyTasteScreen result={{ ok: true, data: view }} cacheOwner="o309" rulesRow={<p>rules slot</p>} />);
}

describe("Favourites row on My Taste (AC-05-41)", () => {
  it("the Favourites screen route is /my-taste/favourites", () => {
    expect(FAV_HREF()).toBe("/my-taste/favourites");
  });

  it("sits directly under the Home row, before My dishes", () => {
    renderScreen();
    const myDishes = screen.getByRole("heading", { level: 2, name: "My dishes" });
    expect(homeRow().compareDocumentPosition(favRow()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(favRow().compareDocumentPosition(myDishes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No new section: the DESIGN 6.8 section order is unchanged.
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Taste profile",
      "My dishes",
      "Food passport",
    ]);
  });

  it("shows the names in position order joined by ' · ' and links to the Favourites screen", () => {
    renderScreen();
    const row = favRow();
    expect(row.getAttribute("href")).toBe("/my-taste/favourites");
    const text = (row.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("Synthetic soup · Synthetic noodles · Synthetic stew");
    expect(row.getAttribute("aria-label")).toBe("Favourites: Synthetic soup · Synthetic noodles · Synthetic stew");
  });

  it("no favourites: the row reads 'No favourites', is named 'Favourites: No favourites' and still opens the screen", () => {
    renderScreen({ ...VIEW, favourites: [] } as MyTasteView);
    const row = screen.getByRole("link", { name: "Favourites: No favourites" });
    expect(row.textContent).toContain("No favourites");
    expect(row.getAttribute("href")).toBe("/my-taste/favourites");
  });

  it("is hidden before onboarding (as the Home row)", () => {
    renderScreen({ ...VIEW, onboarded: false } as MyTasteView);
    expect(screen.queryByRole("link", { name: /^Favourites:/ })).toBeNull();
  });
});
