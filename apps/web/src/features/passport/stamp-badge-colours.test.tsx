// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { StampView } from "./model";
import { Stamp } from "./stamps";

// Issue #231 part 1: DESIGN 4.2.1 rule 4 (the stamp count badge, Ube next to the Mango ring, becomes --color-label
// fill with --color-surface text; owner 2026-12-24) and 5.14. AC-06-02, AC-06-07. Synthetic data only.

afterEach(cleanup);

const stamp = (count: number): StampView => ({
  dishId: "D1/ref",
  name: "Test Dish",
  place: { name: "Testland", flag: null },
  count,
});

const renderStamp = (count: number) =>
  render(
    <ul>
      <Stamp stamp={stamp(count)} />
    </ul>,
  );

describe("stamp count badge colours (DESIGN 4.2.1 rule 4, 5.14; AC-06-02, AC-06-07)", () => {
  it("draws the ×n badge with a --color-label fill and --color-surface text, not Ube", () => {
    renderStamp(3);
    const classes = [...screen.getByText("×3").classList];
    expect(classes).not.toContain("bg-tint");
    expect(classes).not.toContain("text-on-tint");
    expect(classes).toContain("bg-label");
    expect(classes).toContain("text-surface");
  });

  it("keeps the Mango stamp ring (a Mango role in 4.2) on a surface circle", () => {
    const { container } = renderStamp(3);
    const ring = container.querySelector('[data-part="stamp"]');
    expect(ring).not.toBeNull();
    expect([...ring!.classList]).toEqual(expect.arrayContaining(["border-mango", "bg-surface"]));
  });
});
