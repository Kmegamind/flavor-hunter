// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { IdentityCard } from "./identity-card";
import type { MyTasteView } from "./model";

// Issue #231 part 1 and the Hibiscus accent (owner decision 2026-12-26): DESIGN 4.2.1 C1 and C3, DESIGN 6.8 row 1,
// decisions.md. AC-05-01, AC-05-26. Synthetic data only.

afterEach(cleanup);

const VIEW: MyTasteView = {
  displayName: "Test User",
  level: { level: 4, name: "Wanderer" },
  next: { name: "Navigator", placesMissing: 4 },
  progress: 0.5,
  tags: ["Warm-spice devotee", "Pickle & tang"],
  nDishes: 9,
  nPlaces: 7,
  homes: [{ iso2: "XT", displayName: "Testland", flag: null }],
  onboarded: true,
};

const classesOf = (el: Element) => [...el.classList];
const allClasses = (el: Element) => [el, ...el.querySelectorAll("*")].flatMap((node) => classesOf(node));

/** Colour utilities: bg-, text-, border-, ring-, fill-, stroke-, outline- followed by a colour token name. */
const COLOUR_CLASS =
  /^(bg|text|border|ring|fill|stroke|outline)-(tint|on-tint|accent|on-accent|chili|matcha|pea|label|surface|fill|bg|warn|ok|destructive|mango)/;

describe("identity card colours (DESIGN 4.2.1 C1, C3; 6.8; AC-05-01, AC-05-26)", () => {
  it("draws the level capsule on --color-on-tint-block-soft (the 16 % mix) with on-tint-block text", () => {
    render(<IdentityCard view={VIEW} onShare={() => {}} />);
    const classes = classesOf(screen.getByText("Level 4 · Wanderer"));
    expect(classes).toContain("bg-on-tint-block-soft");
    expect(classes).toContain("text-on-tint-block");
  });

  it("draws the tags on the same 16 % mix as the level capsule", () => {
    render(<IdentityCard view={VIEW} onShare={() => {}} />);
    for (const tag of VIEW.tags) {
      const classes = classesOf(screen.getByText(tag));
      expect(classes).toContain("bg-on-tint-block-soft");
      expect(classes).toContain("text-on-tint-block");
    }
  });

  it("fills the progress bar with --color-on-tint-block on the --color-on-tint-block-track (24 %) track", () => {
    render(<IdentityCard view={VIEW} onShare={() => {}} />);
    const bar = screen.getByRole("progressbar");
    expect(classesOf(bar)).toContain("bg-on-tint-block-track");
    const fill = bar.firstElementChild;
    expect(fill).not.toBeNull();
    expect(classesOf(fill!)).toContain("bg-on-tint-block");
  });

  it("uses only the tint-block tokens on the card: no accent, no theme-following tint, no other colour (C3)", () => {
    const { container } = render(<IdentityCard view={VIEW} onShare={() => {}} />);
    const colours = allClasses(container).filter((c) => COLOUR_CLASS.test(c.split(":").pop() ?? ""));
    expect(colours.length).toBeGreaterThan(0);
    expect(colours.filter((c) => !/-(tint-block|on-tint-block|on-tint-block-soft|on-tint-block-track)$/.test(c))).toEqual(
      [],
    );
    // Tailwind alpha modifiers would hide a mix from the contrast check; the mixes are tokens.
    expect(allClasses(container).filter((c) => c.includes("/"))).toEqual([]);
  });

  it("keeps the deep Ube block fill (the whole card is the Share button, C1) in the button and the read-only copy", () => {
    const { unmount } = render(<IdentityCard view={VIEW} onShare={() => {}} />);
    const button = screen.getByRole("button", { name: /Share your taste/ });
    expect(classesOf(button)).toContain("bg-tint-block");
    expect(classesOf(button)).toContain("text-on-tint-block");
    unmount();
    const readOnly = render(<IdentityCard view={VIEW} />).container.firstElementChild;
    expect(readOnly).not.toBeNull();
    expect(classesOf(readOnly!)).toContain("bg-tint-block");
  });
});
