// @vitest-environment jsdom
/**
 * Issue #95 (AC-11-34): the annotation screen. Per dish: name, variant, place and the neutral description, then a
 * 0-10 control per dimension with its definition and two anchors, serving temperature as 5 categories, "how sure"
 * 1-3 and a note. A scale left alone is "can't judge" and is not sent. "I haven't eaten this" skips the dish.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AnnotationFlow, type AnnotationFlowState, type SaveAnnotation } from "./annotation-flow";
import { ANNOTATION_DIMENSIONS } from "./rubric";

afterEach(cleanup);

const at = (n: number): AnnotationFlowState => ({
  status: "annotating",
  position: n,
  total: 40,
  dish: {
    dishId: `D-${n}`,
    name: `Dish ${n}`,
    variantLabel: n === 1 ? "with syrup" : null,
    place: n === 1 ? { iso2: "XT", displayName: "Testland, North", flag: null } : null,
    description: `Neutral description ${n}.`,
  },
});

const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));

describe("AnnotationFlow (AC-11-34)", () => {
  it("shows the dish's name, variant, place, description and progress n of 40", () => {
    render(<AnnotationFlow initial={at(1)} save={vi.fn()} />);
    expect(screen.getByText("1 of 40")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Dish 1" })).toBeTruthy();
    expect(screen.getByText("with syrup")).toBeTruthy();
    expect(screen.getByText("Testland, North")).toBeTruthy();
    expect(screen.getByText("Neutral description 1.")).toBeTruthy();
  });

  it("has a 0-10 control per dimension with its definition and two anchors, unset at first", () => {
    render(<AnnotationFlow initial={at(1)} save={vi.fn()} />);
    const sliders = screen.getAllByRole("slider");
    expect(sliders).toHaveLength(ANNOTATION_DIMENSIONS.length);
    for (const d of ANNOTATION_DIMENSIONS) {
      const slider = screen.getByRole("slider", { name: d.label });
      expect(slider.getAttribute("min")).toBe("0");
      expect(slider.getAttribute("max")).toBe("10");
      expect(slider.getAttribute("step")).toBe("1");
      expect(slider.getAttribute("aria-valuetext")).toBe("Not rated");
      const group = screen.getByRole("group", { name: d.label });
      expect(within(group).getByText(d.definition)).toBeTruthy();
      expect(within(group).getByText(`${d.low.score}: ${d.low.example}`)).toBeTruthy();
      expect(within(group).getByText(`${d.high.score}: ${d.high.example}`)).toBeTruthy();
    }
  });

  it("has serving temperature as 5 choices and how sure as 3", () => {
    render(<AnnotationFlow initial={at(1)} save={vi.fn()} />);
    const temp = screen.getByRole("radiogroup", { name: "Serving temperature" });
    expect(within(temp).getAllByRole("radio").map((r) => r.getAttribute("aria-label") ?? r.parentElement?.textContent)).toEqual([
      "Frozen",
      "Chilled",
      "Room temperature",
      "Warm",
      "Hot",
    ]);
    const sure = screen.getByRole("radiogroup", { name: "How sure are you?" });
    expect(within(sure).getAllByRole("radio")).toHaveLength(3);
    expect(screen.getByRole("textbox", { name: "Note (optional)" }).getAttribute("maxlength")).toBe("500");
  });

  it("asks for how sure before saving", async () => {
    const save = vi.fn();
    render(<AnnotationFlow initial={at(1)} save={save} />);
    expect(screen.getByRole("button", { name: "Save and continue" }).getAttribute("aria-disabled")).toBe("true");
    await click("Save and continue");
    expect(save).not.toHaveBeenCalled();
  });

  it("sends only the scales that were set, the temperature, how sure and the note, then shows the next dish", async () => {
    const save: SaveAnnotation = vi.fn(async () => ({ ok: true as const, state: at(2) }));
    render(<AnnotationFlow initial={at(1)} save={save} />);

    fireEvent.change(screen.getByRole("slider", { name: "Sweet" }), { target: { value: "7" } });
    fireEvent.change(screen.getByRole("slider", { name: "Bitter" }), { target: { value: "0" } });
    expect(screen.getByRole("slider", { name: "Sweet" }).getAttribute("aria-valuetext")).toBe("7");
    fireEvent.click(screen.getByRole("radio", { name: "Hot" }));
    fireEvent.click(screen.getByRole("radio", { name: "Fairly sure" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note (optional)" }), { target: { value: "Had it once." } });
    await click("Save and continue");

    expect(save).toHaveBeenCalledWith({
      dishId: "D-1",
      eaten: true,
      values: { sweet: 7, bitter: 0 },
      servingTemperature: 4,
      sure: 2,
      note: "Had it once.",
    });
    expect(screen.getByRole("heading", { level: 1, name: "Dish 2" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Sweet" }).getAttribute("aria-valuetext")).toBe("Not rated");
  });

  it("Can't judge clears a scale again", async () => {
    const save: SaveAnnotation = vi.fn(async () => ({ ok: true as const, state: at(2) }));
    render(<AnnotationFlow initial={at(1)} save={save} />);
    fireEvent.change(screen.getByRole("slider", { name: "Sweet" }), { target: { value: "7" } });
    fireEvent.click(within(screen.getByRole("group", { name: "Sweet" })).getByRole("button", { name: "Can't judge" }));
    fireEvent.click(screen.getByRole("radio", { name: "Guessing" }));
    await click("Save and continue");
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ values: {}, servingTemperature: null, sure: 1, note: null }));
  });

  it("I haven't eaten this skips the dish", async () => {
    const save: SaveAnnotation = vi.fn(async () => ({ ok: true as const, state: at(2) }));
    render(<AnnotationFlow initial={at(1)} save={save} />);
    await click("I haven't eaten this");
    expect(save).toHaveBeenCalledWith({ dishId: "D-1", eaten: false });
  });

  it("keeps the dish and says so when saving fails", async () => {
    const save: SaveAnnotation = vi.fn(async () => ({ ok: false as const }));
    render(<AnnotationFlow initial={at(1)} save={save} />);
    await click("I haven't eaten this");
    expect(screen.getByRole("alert").textContent).toBe("We couldn't save your answers. Try again.");
    expect(screen.getByRole("heading", { level: 1, name: "Dish 1" })).toBeTruthy();
  });

  it("thanks the rater when every dish is done", () => {
    render(<AnnotationFlow initial={{ status: "done", total: 40 }} save={vi.fn()} />);
    expect(screen.getByText("Thank you!")).toBeTruthy();
  });
});
