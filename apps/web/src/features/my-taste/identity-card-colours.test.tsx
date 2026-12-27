// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { IdentityCard } from "./identity-card";
import type { MyTasteView } from "./model";

// Issue #231 part 1: DESIGN 4.2.1 rules 3 and 4, DESIGN 6.8 row 1, decisions.md (2026-12-21 row, approved by the
// owner 2026-12-24). AC-05-01, AC-05-26. Synthetic data only.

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
const mangoClasses = (el: Element) =>
  [el, ...el.querySelectorAll("*")].flatMap((node) => classesOf(node).filter((c) => /(^|:)[a-z-]*-mango\b/.test(c)));

describe("identity card colours (DESIGN 4.2.1 rule 4, 6.8; AC-05-01, AC-05-26)", () => {
  it("draws the level capsule as an on-tint 24 % mix with on-tint text, not Mango", () => {
    render(<IdentityCard view={VIEW} onShare={() => {}} />);
    const capsule = screen.getByText("Level 4 · Wanderer");
    const classes = classesOf(capsule);
    expect(classes).not.toContain("bg-mango");
    expect(classes).not.toContain("text-on-mango");
    expect(classes).toContain("bg-on-tint/24");
    expect(classes).toContain("text-on-tint");
  });

  it("fills the progress bar with --color-on-tint on the on-tint 24 % track, not Mango", () => {
    render(<IdentityCard view={VIEW} onShare={() => {}} />);
    const bar = screen.getByRole("progressbar");
    expect(classesOf(bar)).toContain("bg-on-tint/24");
    const fill = bar.firstElementChild;
    expect(fill).not.toBeNull();
    expect(classesOf(fill!)).not.toContain("bg-mango");
    expect(classesOf(fill!)).toContain("bg-on-tint");
  });

  it("uses no Mango anywhere on the Ube card (Mango and Ube never side by side at full saturation)", () => {
    const { container } = render(<IdentityCard view={VIEW} onShare={() => {}} />);
    expect(mangoClasses(container)).toEqual([]);
  });

  it("keeps the Ube card fill because the whole card is the Share button (rule 3), in both the button and read-only copy", () => {
    const { unmount } = render(<IdentityCard view={VIEW} onShare={() => {}} />);
    const button = screen.getByRole("button", { name: /Share your taste/ });
    expect(classesOf(button)).toContain("bg-tint");
    expect(classesOf(button)).toContain("text-on-tint");
    unmount();
    const readOnly = render(<IdentityCard view={VIEW} />).container.firstElementChild;
    expect(readOnly).not.toBeNull();
    expect(classesOf(readOnly!)).toContain("bg-tint");
  });
});
