// @vitest-environment jsdom
/**
 * Issue #57: the 13 dietary rules as multi-select rows in two groups (AC-01-17), exactly the selected rules and no
 * implied ones (AC-01-18), and the coverage footnote on rules whose catalog coverage is still incomplete (AC-01-19).
 * The same control serves My rules (DESIGN 6.9).
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DIETARY_RULES, type DietaryRule } from "../../engine/types";

import { RulesCoverageProvider } from "./coverage-context";
import { RulePicker } from "./rule-picker";
import { COVERAGE_FOOTNOTE } from "./rules";

afterEach(cleanup);

function Harness({ initial = [], onChange }: { initial?: DietaryRule[]; onChange?: (next: DietaryRule[]) => void }) {
  const [rules, setRules] = useState<readonly DietaryRule[]>(initial);
  return (
    <RulePicker
      selected={rules}
      onChange={(next) => {
        setRules(next);
        onChange?.([...next]);
      }}
    />
  );
}

const row = (name: string) => screen.getByRole("checkbox", { name: new RegExp(`^${name}`) });

describe("RulePicker", () => {
  it("shows the 13 rules as multi-select rows in Allergies and Diet, none selected (AC-01-17)", () => {
    render(<Harness />);
    const allergies = screen.getByRole("list", { name: "Allergies" });
    const diet = screen.getByRole("list", { name: "Diet" });
    expect(within(allergies).getAllByRole("checkbox").map((c) => c.textContent)).toEqual([
      "Peanuts",
      "Tree nuts",
      "Shellfish",
      "Fish",
      "Dairy",
      "Eggs",
      "Gluten",
      "Soy",
      "Sesame",
    ]);
    expect(within(diet).getAllByRole("checkbox").map((c) => c.textContent)).toEqual([
      "Vegetarian",
      "Vegan",
      "Halal",
      "No pork",
    ]);
    for (const c of screen.getAllByRole("checkbox")) expect(c.getAttribute("aria-checked")).toBe("false");
  });

  it("each of the 13 rows sets exactly its own rule, and tapping again clears it (AC-01-18)", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const names = screen.getAllByRole("checkbox").map((c) => c.textContent!);
    const seen = new Set<DietaryRule>();
    for (const name of names) {
      onChange.mockClear();
      fireEvent.click(row(name));
      const [next] = onChange.mock.calls[0];
      expect(next).toHaveLength(1);
      seen.add(next[0]);
      fireEvent.click(row(name));
      expect(onChange.mock.calls[1][0]).toEqual([]);
    }
    expect([...seen].sort()).toEqual([...DIETARY_RULES].sort());
  });

  it("Vegan does not tick Dairy or Eggs; exactly the selected rules are kept, in rule order (AC-01-18)", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(row("Vegan"));
    fireEvent.click(row("Peanuts"));
    expect(onChange).toHaveBeenLastCalledWith(["vegan", "peanut_free"]);
    expect(row("Dairy").getAttribute("aria-checked")).toBe("false");
    expect(row("Eggs").getAttribute("aria-checked")).toBe("false");
    expect(row("Vegetarian").getAttribute("aria-checked")).toBe("false");
    expect(row("Vegan").getAttribute("aria-checked")).toBe("true");
  });

  it("shows the coverage footnote under a selected rule whose coverage is incomplete, and only then (AC-01-19)", () => {
    render(
      <RulesCoverageProvider incomplete={["shellfish_free", "egg_free", "soy_free"]}>
        <Harness initial={["peanut_free"]} />
      </RulesCoverageProvider>,
    );
    expect(screen.queryByText(COVERAGE_FOOTNOTE)).toBeNull();
    for (const name of ["Shellfish", "Eggs", "Soy"]) {
      fireEvent.click(row(name));
      expect(within(row(name)).getByText(COVERAGE_FOOTNOTE)).toBeTruthy();
    }
    expect(screen.getAllByText(COVERAGE_FOOTNOTE)).toHaveLength(3);
    expect(within(row("Peanuts")).queryByText(COVERAGE_FOOTNOTE)).toBeNull();
    fireEvent.click(row("Soy"));
    expect(screen.getAllByText(COVERAGE_FOOTNOTE)).toHaveLength(2);
  });

  it("shows no footnote for Shellfish, Eggs or Soy once their coverage is complete", () => {
    render(
      <RulesCoverageProvider incomplete={[]}>
        <Harness initial={["shellfish_free", "egg_free", "soy_free"]} />
      </RulesCoverageProvider>,
    );
    expect(screen.queryByText(COVERAGE_FOOTNOTE)).toBeNull();
  });

  it("without coverage data, still shows the footnote for Shellfish, Eggs and Soy (fails safe)", () => {
    render(<Harness initial={["shellfish_free", "egg_free", "soy_free", "fish_free"]} />);
    expect(screen.getAllByText(COVERAGE_FOOTNOTE)).toHaveLength(3);
    expect(COVERAGE_FOOTNOTE).toBe("We're still checking dishes for this, so you'll see fewer picks for now.");
  });
});
