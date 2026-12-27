// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DishCard, type DishCardModel } from "./dish-card";

// Issue #231 part 1: DESIGN 4.2.1 rule 3 and 5.7 item 6 (flavour dots become --color-label, owner 2026-12-24;
// decisions.md 2026-12-21 row). AC-02-14. Synthetic data only.

afterEach(cleanup);

const card = (over: Partial<DishCardModel> = {}): DishCardModel => ({
  name: "Test Dish",
  nativeName: null,
  description: "A synthetic dish for colour tests.",
  emoji: "\u{1F35A}",
  tileHue: 30,
  place: { name: "Testland", flag: null },
  tag: null,
  meta: null,
  reason: "A synthetic reason.",
  flavourRows: [
    { label: "Sweet", level: 3, note: null },
    { label: "Umami", level: 5, note: null },
  ],
  ...over,
});

/** The five dots of each flavour row, in order. */
const dotRows = () => {
  const block = screen.getByRole("list", { name: "Flavor" });
  return [...block.querySelectorAll("li")].map((li) => [...li.querySelectorAll('[aria-hidden="true"] > span')]);
};

describe("flavour dots colours (DESIGN 4.2.1 rule 3, 5.7; AC-02-14)", () => {
  it("fills the dots up to the level with --color-label and the rest with --color-fill", () => {
    render(<DishCard card={card()} />);
    const rows = dotRows();
    expect(rows.map((r) => r.length)).toEqual([5, 5]);
    const fills = rows.map((dots) => dots.map((d) => (d.classList.contains("bg-label") ? "label" : d.classList.contains("bg-fill") ? "fill" : "other")));
    expect(fills).toEqual([
      ["label", "label", "label", "fill", "fill"],
      ["label", "label", "label", "label", "label"],
    ]);
  });

  it("never draws a flavour dot in Ube (non-interactive mark)", () => {
    render(<DishCard card={card()} />);
    const ube = dotRows()
      .flat()
      .filter((d) => d.classList.contains("bg-tint"));
    expect(ube).toHaveLength(0);
  });
});
