// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AllFlavorsScreen } from "./all-flavors-screen";
import { BandRow } from "./band-row";
import { ComfortZoneSection } from "./comfort-zone";
import type { BandRowView } from "./model";
import { BANDS_HELP_TEXT } from "./wording";

const row = (over: Partial<BandRowView> = {}): BandRowView => ({
  dimension: "chili_heat",
  name: "Heat",
  ends: ["mild", "hot"],
  low: 0.1,
  high: 0.5,
  sweetSpot: 0.45,
  uncertain: false,
  changed: false,
  previous: null,
  label: "Heat: you enjoy mild to medium, sweet spot is medium.",
  ...over,
});

const SIX: BandRowView[] = [
  row(),
  row({ dimension: "sour_citrus", name: "Sour", ends: ["gentle", "puckery"], label: "Sour: x." }),
  row({ dimension: "sweet", name: "Sweet", ends: ["barely", "very"], label: "Sweet: x." }),
  row({ dimension: "umami", name: "Umami", ends: ["light", "deep"], label: "Umami: x." }),
  row({ dimension: "richness", name: "Richness", ends: ["light", "rich"], label: "Richness: x." }),
  row({ dimension: "funky_ferment", name: "Funk", ends: ["clean", "funky"], label: "Funk: x." }),
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const inList = (node: React.ReactNode) => <ul>{node}</ul>;

describe("BandRow (AC-05-05, -06, -08, -09)", () => {
  it("is one read-only image with the spoken label, end labels and no numbers", () => {
    const { container } = render(inList(<BandRow row={row()} />));
    const img = screen.getByRole("img", { name: "Heat: you enjoy mild to medium, sweet spot is medium." });
    expect(img.textContent).toContain("Heat");
    expect(img.textContent).toContain("mild");
    expect(img.textContent).toContain("hot");
    expect(container.textContent).not.toMatch(/\d/);
    // AC-05-09: nothing focusable, draggable or with a hover or pressed state.
    expect(container.querySelectorAll("button, a, input, [tabindex], [draggable='true']")).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(/hover:|active:|cursor-/);
  });

  it("places the band and the sweet spot on the track", () => {
    render(inList(<BandRow row={row()} />));
    const band = screen.getByTestId("band");
    expect(band.style.left).toBe("10%");
    expect(band.style.width).toBe("40%");
    expect(screen.getByTestId("sweet-spot").style.left).toBe("45%");
  });

  it("draws an uncertain band dashed with the caption Still learning (AC-05-06)", () => {
    render(inList(<BandRow row={row({ uncertain: true })} />));
    expect(screen.getByText("Still learning")).toBeTruthy();
    expect(screen.getByTestId("band").className).toContain("border-dashed");
    expect(screen.queryByText("Changed")).toBeNull();
  });

  it("shows Changed, keeps the old extent as a dashed outline and slides to the new extent (AC-05-07)", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    render(
      inList(
        <BandRow row={row({ changed: true, uncertain: true, previous: { low: 0.2, high: 0.3, sweetSpot: 0.25 } })} />,
      ),
    );
    expect(screen.getByText("Changed")).toBeTruthy();
    expect(screen.queryByText("Still learning")).toBeNull();
    const old = screen.getByTestId("band-previous");
    expect(old.style.left).toBe("20%");
    expect(old.className).toContain("border-dashed");
    const band = screen.getByTestId("band");
    expect(band.style.left).toBe("10%");
    expect(band.style.width).toBe("40%");
    expect(band.className).toContain("duration-(--duration-band)");
  });

  it("starts a changed band at its old extent before it slides", () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    render(inList(<BandRow row={row({ changed: true, previous: { low: 0.2, high: 0.3, sweetSpot: 0.25 } })} />));
    expect(screen.getByTestId("band").style.left).toBe("20%");
    expect(screen.getByTestId("sweet-spot").style.left).toBe("25%");
  });

  it("has no outline when the band did not change", () => {
    render(inList(<BandRow row={row()} />));
    expect(screen.queryByTestId("band-previous")).toBeNull();
  });
});

describe("ComfortZoneSection (AC-05-05, -10, -11)", () => {
  it("shows the header, six rows, Show all flavors and the help button", () => {
    render(<ComfortZoneSection view={{ rows: SIX }} />);
    expect(screen.getByRole("heading", { name: "Your comfort zone" })).toBeTruthy();
    expect(screen.getAllByRole("img")).toHaveLength(6);
    expect(screen.getByRole("link", { name: "Show all flavors" }).getAttribute("href")).toBe("/my-taste/flavors");
    expect(screen.getByRole("button", { name: "What do these mean?" })).toBeTruthy();
  });

  it("opens the explain sheet with the exact copy, logs bands_help_opened, and Got it closes it", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ComfortZoneSection view={{ rows: SIX }} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "What do these mean?" })));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(BANDS_HELP_TEXT)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/my-taste/bands-help", { method: "POST" });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Got it" })));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says so quietly when the bands could not be read", () => {
    render(<ComfortZoneSection view={null} />);
    expect(screen.getByRole("heading", { name: "Your comfort zone" })).toBeTruthy();
    expect(screen.getByText("Couldn't load your comfort zone.")).toBeTruthy();
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  it("says Still learning when there is no stored profile yet", () => {
    render(<ComfortZoneSection view={{ rows: [] }} />);
    expect(screen.getByText("Still learning.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Show all flavors" })).toBeNull();
  });
});

describe("AllFlavorsScreen (AC-05-11)", () => {
  it("has an inline title, a back link to My Taste and one row per given dimension", () => {
    const rows = [...SIX, row({ dimension: "salty", name: "Salt", ends: ["light", "salty"], label: "Salt: x." })];
    render(<AllFlavorsScreen view={{ rows }} />);
    expect(screen.getByRole("heading", { level: 1, name: "All flavors" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "My Taste" }).getAttribute("href")).toBe("/my-taste");
    expect(screen.getAllByRole("img")).toHaveLength(7);
  });

  it("shows a quiet line when there is nothing to show yet", () => {
    render(<AllFlavorsScreen view={null} />);
    expect(screen.getByText("Your flavors show up here once you finish setting up.")).toBeTruthy();
  });

  it("says so when the flavors could not be read", () => {
    render(<AllFlavorsScreen view={null} failed />);
    expect(screen.getByText("Couldn't load your flavors. Go back and try again.")).toBeTruthy();
  });
});
