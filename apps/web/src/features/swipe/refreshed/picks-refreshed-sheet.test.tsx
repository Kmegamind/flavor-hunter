// @vitest-environment jsdom
/**
 * The Picks Refreshed sheet (issue #82; AC-03-18, AC-03-19; DESIGN 6.6): title, template lines or the steady line,
 * the one band row (old extent first, new extent once the sheet has settled; at once under Reduce Motion), the two
 * buttons and dismissing, and the My Taste tab badge.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hideTabBadge, liveTabBadges } from "../../../lib/tab-badge";
import type { BandRowView } from "../../bands/model";
import type { PicksRefreshedView } from "./model";
import { PicksRefreshedSheet, SHEET_SETTLE_MS } from "./picks-refreshed-sheet";

let reduceMotion = false;

beforeEach(() => {
  reduceMotion = false;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduce") && reduceMotion,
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

const heat: BandRowView = {
  dimension: "chili_heat",
  name: "Heat",
  ends: ["mild", "hot"],
  low: 0.45,
  high: 0.95,
  sweetSpot: 0.8,
  uncertain: false,
  changed: true,
  previous: { low: 0.25, high: 0.75, sweetSpot: 0.5 },
  label: "Heat: you enjoy medium to hot, sweet spot is hot. Changed.",
};

const changed: PicksRefreshedView = {
  steady: false,
  lines: ["Heat: you're fine with more heat than we thought.", "You're warming up to sour."],
  band: heat,
};

const steady: PicksRefreshedView = {
  steady: true,
  lines: ["Your taste is steady. Your picks are still a good fit."],
  band: null,
};

/** One animation frame, and then some. */
const FRAME_MS = 20;

const bandLeft = () => screen.getByTestId("band").style.left;

describe("PicksRefreshedSheet", () => {
  it("shows the title, the change lines, one band row and the two buttons in a large sheet (AC-03-18)", () => {
    render(<PicksRefreshedSheet refresh={changed} onChoose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Picks refreshed" });
    expect(dialog.getAttribute("data-detent")).toBe("large");
    expect(screen.getByText("Picks refreshed", { selector: "p" })).toBeTruthy();
    for (const line of changed.lines) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(screen.getByRole("img", { name: heat.label })).toBeTruthy();
    expect(screen.getByRole("button", { name: "See new picks" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep swiping" })).toBeTruthy();
  });

  it("shows only the steady line and no band when nothing changed", () => {
    render(<PicksRefreshedSheet refresh={steady} onChoose={() => {}} />);
    expect(screen.getByText("Your taste is steady. Your picks are still a good fit.")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("moves focus to the title", async () => {
    render(<PicksRefreshedSheet refresh={changed} onChoose={() => {}} />);
    await act(async () => {});
    expect(document.activeElement?.textContent).toBe("Picks refreshed");
  });

  it("draws the band at its old extent until the sheet settles, then at the new one", () => {
    vi.useFakeTimers();
    render(<PicksRefreshedSheet refresh={changed} onChoose={() => {}} />);
    expect(bandLeft()).toBe("25%");
    act(() => {
      vi.advanceTimersByTime(FRAME_MS);
    });
    expect(bandLeft()).toBe("25%");
    act(() => {
      vi.advanceTimersByTime(SHEET_SETTLE_MS);
    });
    expect(bandLeft()).toBe("45%");
    expect(screen.getByTestId("band-previous").style.left).toBe("25%");
  });

  it("under Reduce Motion draws the new extent at once (the next frame, no wait), with the old one as an outline", () => {
    vi.useFakeTimers();
    reduceMotion = true;
    render(<PicksRefreshedSheet refresh={changed} onChoose={() => {}} />);
    act(() => {
      vi.advanceTimersByTime(FRAME_MS);
    });
    expect(bandLeft()).toBe("45%");
    expect(screen.getByTestId("band-previous").style.left).toBe("25%");
  });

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
