// @vitest-environment jsdom
/**
 * Issue #90: the lists section (AC-05-17) and the list screens (AC-05-18, AC-05-22). Rewritten for issue #253 (AC-05-17
 * and AC-05-22 revised 2026-12-23; DESIGN 6.8 row 3, 6.9 "List"): the section is "My dishes" with Liked, Want to eat
 * and Not for me. The internal list keys stay `loved` / `want_to_try` / `not_for_me` (housekeeping default, not
 * user-visible); the titles, URLs and empty lines are the new ones.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { ToastProvider } from "../../ui";

import { LedgerListScreen } from "./lists/list-screen";
import { LedgerListsSectionView } from "./lists-section-view";
import { formatLedgerDate, ledgerListFromSlug, ledgerListHref, type LedgerRowView } from "./model";

afterEach(cleanup);

describe("LedgerListsSectionView (AC-05-17)", () => {
  it("shows My dishes: Liked, Want to eat and Not for me with their counts, each pushing its list; no Curious or No impression list", () => {
    render(<LedgerListsSectionView counts={{ loved: 2, want_to_try: 5, not_for_me: 0 }} />);
    expect(screen.getByRole("heading", { name: "My dishes" })).toBeTruthy();
    const section = screen.getByRole("list", { name: "My dishes" });
    const links = within(section).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Liked2", "/my-taste/lists/liked"],
      ["Want to eat5", "/my-taste/lists/want-to-eat"],
      ["Not for me0", "/my-taste/lists/not-for-me"],
    ]);
    expect(screen.queryByText(/Curious|No impression|Loved|Want to try/)).toBeNull();
  });

  it("still pushes the lists without counts when they could not be read", () => {
    render(<LedgerListsSectionView counts={null} />);
    expect(screen.getAllByRole("link").map((l) => l.textContent)).toEqual(["Liked", "Want to eat", "Not for me"]);
  });
});

describe("model", () => {
  it("maps slugs both ways", () => {
    expect(ledgerListFromSlug("liked")).toBe("loved");
    expect(ledgerListFromSlug("want-to-eat")).toBe("want_to_try");
    expect(ledgerListHref("loved")).toBe("/my-taste/lists/liked");
    expect(ledgerListHref("want_to_try")).toBe("/my-taste/lists/want-to-eat");
    expect(ledgerListFromSlug("curious")).toBeNull();
    expect(ledgerListHref("not_for_me")).toBe("/my-taste/lists/not-for-me");
  });

  it("formats a date as month and day, with the year outside the current year", () => {
    const now = new Date("2026-12-19T12:00:00Z");
    expect(formatLedgerDate("2026-12-18T10:00:00Z", now, "UTC")).toBe("Dec 18");
    expect(formatLedgerDate("2025-03-02T10:00:00Z", now, "UTC")).toBe("Mar 2, 2025");
  });
});

const ROWS: LedgerRowView[] = [
  {
    dishId: "d-jp",
    name: "Test ramen",
    place: { name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
    tileHue: 12,
    at: "2026-12-04T10:00:00.000Z",
    source: "swipe",
    crave: false,
    card: null,
  },
  {
    dishId: "d-xt",
    name: "Test pie",
    place: { name: "Testland", flag: null },
    tileHue: 200,
    at: "2026-12-02T10:00:00.000Z",
    source: "today",
    crave: false,
    card: null,
  },
];

/** The list screen shows toasts for its row actions (issue 103), so it needs a ToastProvider. */
const renderScreen = (ui: ReactElement) => render(<ToastProvider>{ui}</ToastProvider>);

describe("LedgerListScreen (AC-05-18, AC-05-22)", () => {
  it("shows the list title, a back link and one row per dish in the given order with place and source", () => {
    renderScreen(<LedgerListScreen list="want_to_try" rows={ROWS} />);
    expect(screen.getByRole("heading", { level: 1, name: "Want to eat" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /My Taste/ }).getAttribute("href")).toBe("/my-taste");
    const items = screen.getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual([
      "Test ramen\u{1F1EF}\u{1F1F5} Japan · from Swipe",
      "Test pie Testland · from Today",
    ]);
    // Each row has its image tile; a place without a flag shows PlaceMark's map-pin fallback.
    expect(items[0].querySelector("[data-part='tile']")).not.toBeNull();
    expect(items[1].querySelector("svg")).not.toBeNull();
  });

  it('titles the Liked list "Liked" (AC-05-17)', () => {
    renderScreen(<LedgerListScreen list="loved" rows={[{ ...ROWS[0], source: "feedback" }]} />);
    expect(screen.getByRole("heading", { level: 1, name: "Liked" })).toBeTruthy();
  });

  it.each([
    ["loved", "Dishes you crave or would order show up here."],
    ["want_to_try", "Save a pick or tap + Want to eat after a batch to keep it here."],
    ["not_for_me", "Nothing here. Dishes you ask us not to show again appear here, and you can bring them back."],
  ] as const)("an empty %s list shows exactly the AC-05-22 line", (list, line) => {
    renderScreen(<LedgerListScreen list={list} rows={[]} />);
    expect(screen.getByText(line).textContent).toBe(line);
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("says so when the list could not be read", () => {
    renderScreen(<LedgerListScreen list="loved" rows={[]} failed />);
    expect(screen.getByText("Couldn't load this list. Go back and try again.")).toBeTruthy();
    expect(screen.queryByText("Dishes you crave or would order show up here.")).toBeNull();
  });
});
