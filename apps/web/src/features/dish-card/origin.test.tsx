// @vitest-environment jsdom
/**
 * The dish detail "Origin" block (owner decision 2026-12-20, option B): shown only for a fusion, diaspora, modern or
 * shared dish, or when the catalog has an origin story. The words come from the data; this only renders them.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { OriginSection, hasOriginSection, type OriginFields } from "./origin";

afterEach(cleanup);

const FLAG_JP = "\u{1F1EF}\u{1F1F5}";
const FLAG_MX = "\u{1F1F2}\u{1F1FD}";
const JP = { name: "Japan", flag: FLAG_JP };
const MX = { name: "Mexico", flag: FLAG_MX };
const XT = { name: "Testland", flag: null };

const fields = (over: Partial<OriginFields> = {}): OriginFields => ({
  place: JP,
  originKind: null,
  inspiredBy: [],
  originStory: null,
  ...over,
});

const text = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

describe("hasOriginSection", () => {
  it("is false for an unlabelled or traditional dish without a story", () => {
    expect(hasOriginSection(fields())).toBe(false);
    expect(hasOriginSection(fields({ originKind: "traditional" }))).toBe(false);
  });

  it("is true for fusion, diaspora, modern and shared, or whenever there is a story", () => {
    for (const kind of ["fusion", "diaspora", "modern", "shared"] as const) {
      expect(hasOriginSection(fields({ originKind: kind }))).toBe(true);
    }
    expect(hasOriginSection(fields({ originKind: "traditional", originStory: "Made for a harvest feast." }))).toBe(true);
    expect(hasOriginSection(fields({ originStory: "Made for a harvest feast." }))).toBe(true);
  });
});

describe("OriginSection", () => {
  it("renders nothing when the dish has no origin to tell", () => {
    const { container } = render(<OriginSection origin={fields({ originKind: "traditional" })} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows the place line, the kind with what inspired it, then the story, under an Origin heading", () => {
    render(
      <OriginSection
        origin={fields({ originKind: "fusion", inspiredBy: [MX, XT], originStory: "A late-night diner favourite." })}
      />,
    );
    const section = screen.getByRole("region", { name: "Origin" });
    expect(text(section.querySelector('[data-part="origin-place"]')!)).toBe(`${FLAG_JP} Japan · Fusion`);
    const kind = section.querySelector('[data-part="origin-kind"]')!;
    expect(text(kind)).toBe(`Fusion · inspired by ${FLAG_MX} Mexico and Testland`);
    // Testland has no flag: PlaceMark's map-pin fallback.
    expect(kind.querySelector("svg")).not.toBeNull();
    expect(text(section.querySelector('[data-part="origin-story"]')!)).toBe("A late-night diner favourite.");
  });

  it("joins three or more inspirations as a list", () => {
    render(<OriginSection origin={fields({ originKind: "modern", inspiredBy: [MX, XT, JP] })} />);
    const kind = screen.getByRole("region", { name: "Origin" }).querySelector('[data-part="origin-kind"]')!;
    expect(text(kind)).toBe(`Modern · inspired by ${FLAG_MX} Mexico, Testland and ${FLAG_JP} Japan`);
  });

  it("leaves the kind line out when nothing inspired it is listed, and the story out when there is none", () => {
    render(<OriginSection origin={fields({ originKind: "diaspora" })} />);
    const section = screen.getByRole("region", { name: "Origin" });
    expect(section.querySelector('[data-part="origin-kind"]')).toBeNull();
    expect(section.querySelector('[data-part="origin-story"]')).toBeNull();
    expect(text(section.querySelector('[data-part="origin-place"]')!)).toBe(`${FLAG_JP} Japan · Diaspora`);
  });

  it("shows a shared dish's places on the place line and no kind line", () => {
    render(<OriginSection origin={fields({ originKind: "shared", inspiredBy: [JP, MX] })} />);
    const section = screen.getByRole("region", { name: "Origin" });
    expect(text(section.querySelector('[data-part="origin-place"]')!)).toBe(
      `Eaten across ${FLAG_JP} Japan and ${FLAG_MX} Mexico`,
    );
    expect(section.querySelector('[data-part="origin-kind"]')).toBeNull();
  });

  describe("a shared dish lists every place (AC-03-25, revised 2026-12-28)", () => {
    const SIX = [
      JP,
      MX,
      XT,
      { name: "Fourthland", flag: null },
      { name: "Fifthland", flag: null },
      { name: "Sixthland", flag: null },
    ];

    it("one Eaten across line with all 6 places in stored order, joined A, B, … and F, not cut to the card's 3", () => {
      const region = { name: "Test Region", flag: null };
      render(<OriginSection origin={fields({ place: region, originKind: "shared", inspiredBy: SIX })} />);
      const section = screen.getByRole("region", { name: "Origin" });
      expect(text(section.querySelector('[data-part="origin-place"]')!)).toBe(
        `Eaten across ${FLAG_JP} Japan, ${FLAG_MX} Mexico, Testland, Fourthland, Fifthland and Sixthland`,
      );
      // names no single place: not the catalog region, not a lone flag before "Eaten across"
      expect(section.textContent).not.toContain("Test Region");
      expect(text(section.querySelector('[data-part="origin-place"]')!).startsWith("Eaten across")).toBe(true);
    });

    it("4 places (like the Levant dishes) all show, each with its mark", () => {
      const four = SIX.slice(0, 4);
      render(<OriginSection origin={fields({ originKind: "shared", inspiredBy: four })} />);
      const line = screen.getByRole("region", { name: "Origin" }).querySelector('[data-part="origin-place"]')!;
      expect(text(line)).toBe(`Eaten across ${FLAG_JP} Japan, ${FLAG_MX} Mexico, Testland and Fourthland`);
      // Testland and Fourthland have no flag: one map-pin fallback each
      expect(line.querySelectorAll("svg")).toHaveLength(2);
    });

    it("no separate Inspired by line repeats the places", () => {
      render(<OriginSection origin={fields({ originKind: "shared", inspiredBy: SIX, originStory: "Grilled skewers." })} />);
      const section = screen.getByRole("region", { name: "Origin" });
      expect(section.querySelector('[data-part="origin-kind"]')).toBeNull();
      expect(section.textContent?.toLowerCase()).not.toContain("inspired by");
      expect(section.textContent?.match(/Sixthland/g)).toHaveLength(1);
      expect(text(section.querySelector('[data-part="origin-story"]')!)).toBe("Grilled skewers.");
    });
  });

  it("shows a traditional dish's story without a kind line", () => {
    render(<OriginSection origin={fields({ originKind: "traditional", inspiredBy: [MX], originStory: "Old." })} />);
    const section = screen.getByRole("region", { name: "Origin" });
    expect(text(section.querySelector('[data-part="origin-place"]')!)).toBe(`${FLAG_JP} Japan`);
    expect(section.querySelector('[data-part="origin-kind"]')).toBeNull();
    expect(text(section.querySelector('[data-part="origin-story"]')!)).toBe("Old.");
  });
});
