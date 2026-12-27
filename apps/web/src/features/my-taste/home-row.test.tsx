// @vitest-environment jsdom
/**
 * Issue #288: the Home row of My Taste (docs/features/05-my-taste.md AC-05-31, AC-05-34, AC-05-36; DESIGN 6.8 row 2
 * "Home part"; 06 AC-06-12). Written before the code (test writer, issue #288).
 *
 * The row is built by MyTasteScreen from `view.homes` (already loaded from user_homes in position order and the
 * places table, src/server/my-taste/my-taste.ts): a form-style header "Home" under the Food rules group, then one row
 * whose title is "{flag} {place}" entries joined by " · " in stored order, or "No home set"; it links to the Home
 * screen at MY_HOME_HREF ("/my-taste/home", src/lib/routes.ts) and is named "Home: {places}".
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import * as routes from "../../lib/routes";
import type { MyTasteView } from "./model";
import { MyTasteScreen } from "./my-taste-screen";

const FLAG_JP = "\u{1F1EF}\u{1F1F5}";
const FLAG_MX = "\u{1F1F2}\u{1F1FD}";

const VIEW: MyTasteView = {
  displayName: null,
  level: { level: 1, name: "Taster" },
  next: null,
  progress: null,
  tags: [],
  tasteProfile: { tags: [], startingDishes: [] },
  nDishes: 0,
  nPlaces: 0,
  // Stored order: Mexico first, then a made-up override name, then a place with no flag.
  homes: [
    { iso2: "MX", displayName: "Mexico", flag: FLAG_MX },
    { iso2: "JP", displayName: "Testland Override", flag: FLAG_JP },
    { iso2: "XT", displayName: "Flagless Testland", flag: null },
  ],
  onboarded: true,
};

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const HOME_HREF = () => (routes as Record<string, unknown>).MY_HOME_HREF;
const homeRow = () => screen.getByRole("link", { name: /^Home: / });

function renderScreen(view: MyTasteView = VIEW) {
  render(<MyTasteScreen result={{ ok: true, data: view }} cacheOwner="o288" rulesRow={<p>rules slot</p>} />);
}

describe("Home row on My Taste (AC-05-31)", () => {
  it("the Home screen route is /my-taste/home", () => {
    expect(HOME_HREF()).toBe("/my-taste/home");
  });

  it("sits under the Food rules group, with a form-style header 'Home', before My dishes", () => {
    renderScreen();
    const header = screen.getByRole("heading", { name: "Home" });
    const rules = screen.getByText("rules slot");
    const myDishes = screen.getByRole("heading", { level: 2, name: "My dishes" });
    expect(rules.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.compareDocumentPosition(homeRow()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(homeRow().compareDocumentPosition(myDishes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The section order of DESIGN 6.8 is unchanged: "Home" is a form-style sub-header, not a new section.
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Taste profile",
      "My dishes",
      "Food passport",
    ]);
  });

  it("shows the homes in stored order as '{flag} {place}' joined by ' · ', names from the places table", () => {
    renderScreen();
    const row = homeRow();
    expect(row.getAttribute("href")).toBe("/my-taste/home");
    const text = (row.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain(`${FLAG_MX} Mexico · ${FLAG_JP} Testland Override · `);
    expect(text).toContain("Flagless Testland");
    // A place with no flag gets the neutral location mark (AC-06-12), not a made-up flag.
    expect(row.querySelector("svg")).not.toBeNull();
    // Accessible name: "Home: {places}" in the same order.
    const name = row.getAttribute("aria-label") ?? "";
    expect(name.indexOf("Mexico")).toBeGreaterThan(0);
    expect(name.indexOf("Mexico")).toBeLessThan(name.indexOf("Testland Override"));
    expect(name.indexOf("Testland Override")).toBeLessThan(name.indexOf("Flagless Testland"));
  });

  it("a new order shows at once in the row (AC-05-34)", () => {
    renderScreen({ ...VIEW, homes: [VIEW.homes[2], VIEW.homes[0]] });
    const name = homeRow().getAttribute("aria-label") ?? "";
    expect(name.indexOf("Flagless Testland")).toBeLessThan(name.indexOf("Mexico"));
    expect(name).not.toContain("Testland Override");
  });

  it("no home: the row reads 'No home set' and still opens the Home screen (AC-05-31, AC-05-36)", () => {
    renderScreen({ ...VIEW, homes: [] });
    const row = screen.getByRole("link", { name: /No home set/ });
    expect(row.getAttribute("href")).toBe("/my-taste/home");
    expect(row.textContent).toContain("No home set");
  });

  it("no home: the screen reader name is 'Home: No home set' (AC-05-31 rewritten 2026-12-27; round 2)", () => {
    renderScreen({ ...VIEW, homes: [] });
    const row = screen.getByRole("link", { name: "Home: No home set" });
    expect(row.getAttribute("href")).toBe("/my-taste/home");
  });

  it("is hidden before onboarding (DESIGN 6.8 row 2)", () => {
    renderScreen({ ...VIEW, onboarded: false });
    expect(screen.queryByRole("link", { name: /^Home: |No home set/ })).toBeNull();
  });
});
