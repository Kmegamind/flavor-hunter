// @vitest-environment jsdom
/**
 * Issue #57, AC-01-20: heat is a single choice of five levels and numbing a single choice of three. The defaults
 * (Medium, A little) come from DEFAULT_ANSWERS; this control shows whatever value it is given.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ANSWERS } from "../onboarding/flow/answers";

import { HeatPicker, NumbingPicker } from "./heat-picker";

afterEach(cleanup);

describe("HeatPicker", () => {
  it("is one radio group of five levels with Medium selected by default", () => {
    render(<HeatPicker value={DEFAULT_ANSWERS.heat} onChange={() => {}} />);
    const group = screen.getByRole("radiogroup", { name: "Heat" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["Not spicy", "Mild", "Medium", "Hot", "Extra hot"]);
    expect(radios.filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent)).toEqual([
      "Medium",
    ]);
  });

  it("shows 0-4 decorative chili icons per level", () => {
    render(<HeatPicker value="medium" onChange={() => {}} />);
    const counts = screen
      .getAllByRole("radio")
      .map((r) => r.querySelectorAll('[data-testid="chili"] svg[aria-hidden="true"]').length);
    expect(counts).toEqual([0, 1, 2, 3, 4]);
  });

  it("picking a row reports that level", () => {
    const onChange = vi.fn();
    render(<HeatPicker value="medium" onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: "Extra hot" }));
    expect(onChange).toHaveBeenCalledWith("extra_hot");
  });
});

describe("NumbingPicker", () => {
  it("is a segmented control of three with A little selected by default", () => {
    render(<NumbingPicker value={DEFAULT_ANSWERS.numbing} onChange={() => {}} />);
    const group = screen.getByRole("radiogroup", { name: "Numbing" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["No numbing", "A little", "Bring the tingle"]);
    expect(screen.getByRole("radio", { name: "A little" }).getAttribute("aria-checked")).toBe("true");
  });

  it("picking a segment reports that setting", () => {
    const onChange = vi.fn();
    render(<NumbingPicker value="a_little" onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: "Bring the tingle" }));
    expect(onChange).toHaveBeenCalledWith("bring_the_tingle");
  });
});
