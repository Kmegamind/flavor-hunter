// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { SegmentedControl, type Segment } from "./segmented-control";

const SEGMENTS: Segment[] = [
  { value: "cook", label: "Cook" },
  { value: "out", label: "Eat out", marker: true },
  { value: "both", label: "Both" },
];

function Harness({ initial = "cook" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <SegmentedControl label="Where" segments={SEGMENTS} value={value} onChange={setValue} />
      <output data-testid="value">{value}</output>
    </>
  );
}

const radio = (name: string | RegExp) => screen.getByRole("radio", { name });
const value = () => screen.getByTestId("value").textContent;

afterEach(cleanup);

describe("segmented control (DESIGN 5.3)", () => {
  it("is a radio group with one checked radio per segment", () => {
    render(<Harness />);
    expect(screen.getByRole("radiogroup", { name: "Where" })).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(radio("Cook").getAttribute("aria-checked")).toBe("true");
    expect(radio("Both").getAttribute("aria-checked")).toBe("false");
  });

  it("only the selected segment is in the tab order (roving tabindex)", () => {
    render(<Harness />);
    expect(radio("Cook").tabIndex).toBe(0);
    expect(radio(/^Eat out/).tabIndex).toBe(-1);
  });

  it("ArrowRight / ArrowDown move selection and focus to the next segment, wrapping at the end", () => {
    render(<Harness />);
    radio("Cook").focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(value()).toBe("out");
    expect(document.activeElement).toBe(radio(/^Eat out/));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(value()).toBe("both");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(value()).toBe("cook");
    expect(document.activeElement).toBe(radio("Cook"));
  });

  it("ArrowLeft / ArrowUp move backwards, wrapping at the start; Home and End jump", () => {
    render(<Harness />);
    radio("Cook").focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(value()).toBe("both");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(value()).toBe("out");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(value()).toBe("cook");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(value()).toBe("both");
  });

  it("a click selects a segment", () => {
    render(<Harness />);
    fireEvent.click(radio("Both"));
    expect(value()).toBe("both");
  });

  it("an unselected segment with the marker gets the Taste of home text in its name (AC-02-10)", () => {
    render(<Harness />);
    expect(radio("Eat out, has your taste of home pick")).toBeTruthy();
    expect(screen.getByTestId("segment-marker")).toBeTruthy();
  });

  it("the marker hides while its segment is selected", () => {
    render(<Harness initial="out" />);
    expect(radio("Eat out")).toBeTruthy();
    expect(screen.queryByTestId("segment-marker")).toBeNull();
  });
});
