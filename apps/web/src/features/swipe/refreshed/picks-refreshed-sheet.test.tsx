// @vitest-environment jsdom
/**
 * The Picks Refreshed sheet (issue #82; issues #249 and #231 part 2; AC-03-18, AC-03-19; DESIGN 6.6, 4.2.1 rule 2):
 * title, template lines or the steady line, the two buttons and dismissing, the My Taste tab badge, the accent hero
 * band, and the detent (large when a tag or anchor changed, medium when the taste is steady).
 *
 * Retired (DESIGN 6.6 step 4, 2026-12-23): the My Taste band row and its slide. The sheet draws no band row.
 * Not tested on purpose: `--font-rounded` on the title (DESIGN 4.2.1 rule 7) is not decided (decisions 2026-12-26,
 * #234); nothing ships for it until the owner picks.
 *
 * Pinned interface (see .agent-handoff/swipe/tests.md): the hero band is the element `data-testid="refreshed-band"`.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hideTabBadge, liveTabBadges } from "../../../lib/tab-badge";
import type { PicksRefreshedView } from "./model";
import { PicksRefreshedSheet } from "./picks-refreshed-sheet";

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  hideTabBadge("my-taste");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// Lines as the AC-03-18 templates write them.
const changed = {
  steady: false,
  lines: ["New in your taste profile: Sweet-savory sauce.", "More like Test stew in your picks."],
} as unknown as PicksRefreshedView;

const steady = {
  steady: true,
  lines: ["Your taste is steady. Your picks are still a good fit."],
} as unknown as PicksRefreshedView;

const band = () => screen.getByTestId("refreshed-band");
const classesOf = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/);

describe("PicksRefreshedSheet: content (AC-03-18)", () => {
  it("shows the title, the change lines and the two buttons, and no band row", () => {
    render(<PicksRefreshedSheet refresh={changed} onChoose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Picks refreshed" });
    // The visible title (the dialog's header title is for screen readers only).
    expect(within(dialog).getAllByText("Picks refreshed").filter((el) => !classesOf(el).includes("sr-only"))).toHaveLength(1);
    for (const line of changed.lines) expect(screen.getByText(line)).toBeTruthy();
    // The My Taste band row is retired (DESIGN 6.6 step 4).
    expect(screen.queryByTestId("band")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("button", { name: "See new picks" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep swiping" })).toBeTruthy();
  });

  it("shows only the steady line when nothing changed", () => {
    render(<PicksRefreshedSheet refresh={steady} onChoose={() => {}} />);
    expect(screen.getByText("Your taste is steady. Your picks are still a good fit.")).toBeTruthy();
    expect(screen.queryByTestId("band")).toBeNull();
  });

  it("moves focus to the title", async () => {
    render(<PicksRefreshedSheet refresh={changed} onChoose={() => {}} />);
    await act(async () => {});
    expect(document.activeElement?.textContent).toBe("Picks refreshed");
  });
});

describe("PicksRefreshedSheet: detent (AC-03-18; DESIGN 6.6 step 2; #229 note in #249)", () => {
  it("opens at the large detent when a tag or anchor changed", () => {
    render(<PicksRefreshedSheet refresh={changed} onChoose={() => {}} />);
    expect(screen.getByRole("dialog", { name: "Picks refreshed" }).getAttribute("data-detent")).toBe("large");
  });

  it("opens at the medium detent when the taste is steady, so a steady sheet has no large empty area", () => {
    render(<PicksRefreshedSheet refresh={steady} onChoose={() => {}} />);
    expect(screen.getByRole("dialog", { name: "Picks refreshed" }).getAttribute("data-detent")).toBe("medium");
  });
});

describe("PicksRefreshedSheet: accent hero band (#231 part 2; DESIGN 4.2.1 rule 2, 6.6 step 3)", () => {
  it.each([
    ["changed (large detent)", changed],
    ["steady (medium detent)", steady],
  ])("%s: the band is --color-accent and holds the sparkles icon and the title in --color-on-accent", (_name, refresh) => {
    render(<PicksRefreshedSheet refresh={refresh} onChoose={() => {}} />);
    expect(classesOf(band())).toContain("bg-accent");
    const title = within(band()).getByText("Picks refreshed");
    expect(classesOf(title)).toContain("text-on-accent");
    const icon = band().querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon!.getAttribute("aria-hidden")).toBe("true");
    expect(classesOf(icon!).some((c) => c === "text-on-accent")).toBe(true);
  });

  it.each([
    ["changed (large detent)", changed],
    ["steady (medium detent)", steady],
  ])("%s: the band holds only the icon and the title; change lines and buttons sit below it", (_name, refresh) => {
    render(<PicksRefreshedSheet refresh={refresh} onChoose={() => {}} />);
    expect(band().textContent?.trim()).toBe("Picks refreshed");
    for (const line of refresh.lines) expect(band().contains(screen.getByText(line))).toBe(false);
    // A Prominent button never sits on the band (4.2.1 C4).
    expect(within(band()).queryAllByRole("button")).toHaveLength(0);
    expect(band().contains(screen.getByRole("button", { name: "See new picks" }))).toBe(false);
  });

  it("no other accent fill or accent text on the sheet: the accent appears only as the band (4.2.1 rules 1 and 2)", () => {
    render(<PicksRefreshedSheet refresh={changed} onChoose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Picks refreshed" });
    const accentFills = Array.from(dialog.querySelectorAll("*")).filter((el) => classesOf(el).includes("bg-accent"));
    expect(accentFills).toEqual([band()]);
    // The sparkles icon used to be --color-accent on the surface; it now sits on the band in --color-on-accent.
    const accentText = Array.from(dialog.querySelectorAll("*")).filter((el) => classesOf(el).includes("text-accent"));
    expect(accentText).toEqual([]);
  });
});

describe("PicksRefreshedSheet: answers and badge (AC-03-18, AC-03-19)", () => {
  it.each([
    ["See new picks", "see_new_picks"],
    ["Keep swiping", "keep_swiping"],
  ])("%s answers %s", (label, choice) => {
    const onChoose = vi.fn();
    render(<PicksRefreshedSheet refresh={changed} onChoose={onChoose} />);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(onChoose).toHaveBeenCalledExactlyOnceWith(choice);
  });

  it("dismissing the sheet answers dismissed", () => {
    const onChoose = vi.fn();
    render(<PicksRefreshedSheet refresh={changed} onChoose={onChoose} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onChoose).toHaveBeenCalledExactlyOnceWith("dismissed");
  });

  it("shows the My Taste tab badge at once (AC-03-19)", () => {
    expect(liveTabBadges()).not.toContain("my-taste");
    render(<PicksRefreshedSheet refresh={steady} onChoose={() => {}} />);
    expect(liveTabBadges()).toContain("my-taste");
  });
});
