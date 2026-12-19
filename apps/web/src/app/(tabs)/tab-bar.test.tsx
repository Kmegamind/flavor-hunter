// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let pathname = "/today";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

import { hideTabBadge, liveTabBadges, showTabBadge } from "../../lib/tab-badge";

import { TabBar } from "./tab-bar";

afterEach(() => {
  cleanup();
  hideTabBadge("my-taste");
  pathname = "/today";
});

describe("tab bar live badge (AC-06-05)", () => {
  it("shows the My Taste dot as soon as a new stamp turns it on in this browser", () => {
    render(<TabBar />);
    expect(screen.queryByTestId("tab-badge")).toBeNull();
    act(() => showTabBadge("my-taste"));
    expect(screen.getByTestId("tab-badge")).toBeTruthy();
    expect(screen.getByRole("link", { name: "My Taste, new" })).toBeTruthy();
  });

  it("opening My Taste clears the live dot", () => {
    showTabBadge("my-taste");
    pathname = "/my-taste";
    render(<TabBar />);
    expect(screen.queryByTestId("tab-badge")).toBeNull();
    expect(liveTabBadges()).not.toContain("my-taste");
  });
});
