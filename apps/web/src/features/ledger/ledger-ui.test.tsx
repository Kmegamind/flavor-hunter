// @vitest-environment jsdom
/** Issue #90: the "Your lists" section (AC-05-17) and the list screens (AC-05-18, AC-05-22). */
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { ToastProvider } from "../../ui";

import { LedgerListScreen } from "./lists/list-screen";
import { LedgerListsSectionView } from "./lists-section-view";
import { formatLedgerDate, ledgerListFromSlug, ledgerListHref, type LedgerRowView } from "./model";

afterEach(cleanup);

describe("LedgerListsSectionView (AC-05-17)", () => {
  it("shows Loved, Want to try and Not for me with their counts, each pushing its list; no Curious list", () => {
    render(<LedgerListsSectionView counts={{ loved: 2, want_to_try: 5, not_for_me: 0 }} />);
    const section = screen.getByRole("list", { name: "Your lists" });
    const links = within(section).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Loved2", "/my-taste/lists/loved"],
      ["Want to try5", "/my-taste/lists/want-to-try"],
      ["Not for me0", "/my-taste/lists/not-for-me"],
    ]);
    expect(screen.queryByText(/Curious/)).toBeNull();
  });

  it("still pushes the lists without counts when they could not be read", () => {
    render(<LedgerListsSectionView counts={null} />);
    expect(screen.getAllByRole("link").map((l) => l.textContent)).toEqual(["Loved", "Want to try", "Not for me"]);
  });
});

describe("model", () => {
  it("maps slugs both ways", () => {
    expect(ledgerListFromSlug("want-to-try")).toBe("want_to_try");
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
    card: null,
  },
  {
    dishId: "d-xt",
    name: "Test pie",
    place: { name: "Testland", flag: null },
    tileHue: 200,
    at: "2026-12-02T10:00:00.000Z",
    source: "today",
    card: null,
  },
];

/** The list screen shows toasts for its row actions (issue 103), so it needs a ToastProvider. */
const renderScreen = (ui: ReactElement) => render(<ToastProvider>{ui}</ToastProvider>);

describe("LedgerListScreen (AC-05-18, AC-05-22)", () => {
  it("shows the list title, a back link and one row per dish in the given order with place and source", () => {
    renderScreen(<LedgerListScreen list="want_to_try" rows={ROWS} />);
    expect(screen.getByRole("heading", { level: 1, name: "Want to try" })).toBeTruthy();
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

  it("shows the date on Loved rows", () => {
    renderScreen(<LedgerListScreen list="loved" rows={[{ ...ROWS[0], source: "feedback" }]} />);
    const time = screen.getByRole("listitem").querySelector("time");
    expect(time?.getAttribute("datetime")).toBe("2026-12-04T10:00:00.000Z");
    expect(time?.textContent).toMatch(/^Dec [34]$/);
  });

  it.each([
    ["loved", "Dishes you loved after eating them show up here."],
    ["want_to_try", "Swipe right or save a pick to keep it here."],
    ["not_for_me", "Nothing here. Dishes you turn down show up here, and you can bring them back."],
  ] as const)("an empty %s list shows exactly one line", (list, line) => {
    renderScreen(<LedgerListScreen list={list} rows={[]} />);
    expect(screen.getByText(line).textContent).toBe(line);
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("says so when the list could not be read", () => {
    renderScreen(<LedgerListScreen list="loved" rows={[]} failed />);
    expect(screen.getByText("Couldn't load this list. Go back and try again.")).toBeTruthy();
    expect(screen.queryByText("Dishes you loved after eating them show up here.")).toBeNull();
  });
});
