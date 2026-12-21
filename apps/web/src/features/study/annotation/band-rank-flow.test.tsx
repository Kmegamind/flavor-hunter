// @vitest-environment jsdom
/**
 * Band-and-rank annotation screens (owner decision 2026-12-20, feature 11, AC-11-34): the eaten screen (once), then
 * one screen per dimension: bands with the rubric anchors at their bands, the order inside bands of 2 or more with
 * Move up / Move down buttons (no drag needed, keyboard works), how sure and a note once per dimension. Serving
 * temperature has 5 categories and no order step. "Can't judge" sends nothing.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BandRankFlow, type BandRankFlowState } from "./band-rank-flow";
import { ANNOTATION_DIMENSIONS, SERVING_TEMPERATURES } from "./rubric";

afterEach(cleanup);

const dish = (n: number) => ({
  dishId: `D-${n}`,
  name: `Dish ${n}`,
  variantLabel: n === 1 ? "with syrup" : null,
  place: n === 1 ? { iso2: "XT", displayName: "Testland, North", flag: null } : null,
  description: `Neutral description ${n}.`,
});
const DISHES = [1, 2, 3, 4].map(dish);
const SWEET = ANNOTATION_DIMENSIONS.find((d) => d.key === "sweet")!;

const dimension = (key = "sweet", index = 1): BandRankFlowState => ({
  status: "dimension",
  index,
  total: 17,
  dimension: key,
  dishes: DISHES,
});

const ok = (state: BandRankFlowState) => vi.fn().mockResolvedValue({ ok: true, state });
const click = (name: string | RegExp) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
const pick = (dishName: string, option: RegExp) =>
  act(async () =>
    fireEvent.click(within(screen.getByRole("radiogroup", { name: dishName })).getByRole("radio", { name: option })),
  );
const disabled = (name: string | RegExp) => screen.getByRole("button", { name }).getAttribute("aria-disabled") === "true";

describe("BandRankFlow: eaten screen", () => {
  it("lists every dish with name, variant, place and description, and sends the ones not eaten", async () => {
    const saveEaten = ok(dimension());
    render(<BandRankFlow initial={{ status: "eaten", dishes: DISHES }} saveEaten={saveEaten} saveDimension={vi.fn()} />);
    expect(screen.getByText("with syrup")).toBeTruthy();
    expect(screen.getByText("Testland, North")).toBeTruthy();
    for (const d of DISHES) expect(screen.getByText(d.description)).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("checkbox", { name: /Dish 2/ })));
    expect(screen.getByRole("checkbox", { name: /Dish 2/ }).getAttribute("aria-checked")).toBe("true");
    await click("Continue");
    expect(saveEaten).toHaveBeenCalledWith(["D-2"]);
    expect(screen.getByRole("heading", { level: 1, name: "Sweet" })).toBeTruthy();
  });
});

describe("BandRankFlow: a dimension", () => {
  it("shows the definition, progress, and the two anchors at the bands their scores fall in", () => {
    render(<BandRankFlow initial={dimension("sweet", 3)} saveEaten={vi.fn()} saveDimension={vi.fn()} />);
    expect(screen.getByText("3 of 17")).toBeTruthy();
    expect(screen.getByText(SWEET.definition)).toBeTruthy();
    const legend = screen.getByRole("list", { name: "Bands" });
    const rows = within(legend).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "None0",
      `A littleFor example: ${SWEET.low.example}1–3`,
      "Clear4–6",
      `StrongFor example: ${SWEET.high.example}7–9`,
      "Extreme10",
    ]);
  });

  it("states the rating rule for ambiguous dishes on every dimension, temperature included (owner, 2026-12-21)", () => {
    for (const key of ["sweet", "serving_temperature"]) {
      render(<BandRankFlow initial={dimension(key)} saveEaten={vi.fn()} saveDimension={vi.fn()} />);
      const rule = screen.getByRole("note", { name: "How to rate" });
      expect(rule.textContent).toMatch(/version you would typically get, eaten the usual way/);
      expect(rule.textContent).toMatch(/served on the plate count at their usual amount/);
      expect(rule.textContent).toMatch(/added at the table counts at a normal amount/);
      expect(rule.textContent).toMatch(/several common versions, rate the most common one/);
      expect(rule.textContent).toMatch(/lower How sure/);
      cleanup();
    }
  });

  it("gives every dish 5 bands and Can't judge, in the order the server sent", () => {
    render(<BandRankFlow initial={dimension()} saveEaten={vi.fn()} saveDimension={vi.fn()} />);
    const groups = screen.getAllByRole("radiogroup").filter((g) => /^Dish/.test(g.getAttribute("aria-label") ?? ""));
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["Dish 1", "Dish 2", "Dish 3", "Dish 4"]);
    expect(
      within(screen.getByRole("radiogroup", { name: "Dish 1" }))
        .getAllByRole("radio")
        .map((r) => r.getAttribute("aria-label")),
    ).toEqual(["None (0)", "A little (1–3)", "Clear (4–6)", "Strong (7–9)", "Extreme (10)", "Can't judge"]);
  });

  it("orders a band of 2 or more with Move up / Move down, keeps focus on the moved dish, and saves ranks", async () => {
    const saveDimension = ok(dimension("salty", 2));
    render(<BandRankFlow initial={dimension()} saveEaten={vi.fn()} saveDimension={saveDimension} />);
    expect(disabled("Save and continue")).toBe(true);
    for (const n of [1, 2, 3]) await pick(`Dish ${n}`, /^Strong/);
    expect(disabled("Next")).toBe(true);
    await pick("Dish 4", /^Can't judge/);
    expect(disabled("Next")).toBe(false);
    await click("Next");

    const list = screen.getByRole("list", { name: /^Strong/ });
    const names = () => within(list).getAllByRole("listitem").map((li) => li.querySelector("[data-dish]")?.textContent);
    expect(names()).toEqual(["Dish 1", "Dish 2", "Dish 3"]);
    expect(disabled("Move Dish 1 up")).toBe(true);
    expect(disabled("Move Dish 3 down")).toBe(true);

    // Keyboard only: focus the button and activate it; the focus follows the dish.
    const up = screen.getByRole("button", { name: "Move Dish 3 up" });
    up.focus();
    await act(async () => fireEvent.click(document.activeElement!));
    expect(names()).toEqual(["Dish 1", "Dish 3", "Dish 2"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Move Dish 3 up");
    await act(async () => fireEvent.click(document.activeElement!));
    expect(names()).toEqual(["Dish 3", "Dish 1", "Dish 2"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Move Dish 3 up");

    expect(disabled("Save and continue")).toBe(true);
    await act(async () =>
      fireEvent.click(within(screen.getByRole("radiogroup", { name: "How sure are you?" })).getByRole("radio", { name: "Fairly sure" })),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Note (optional)" }), { target: { value: " Close call. " } });
    await click("Save and continue");
    expect(saveDimension).toHaveBeenCalledWith({
      dimension: "sweet",
      answers: [
        { dishId: "D-3", band: "strong", position: 0, bandSize: 3 },
        { dishId: "D-1", band: "strong", position: 1, bandSize: 3 },
        { dishId: "D-2", band: "strong", position: 2, bandSize: 3 },
      ],
      sure: 2,
      note: "Close call.",
    });
    expect(screen.getByRole("heading", { level: 1, name: "Salty" })).toBeTruthy();
    expect(screen.getByText("2 of 17")).toBeTruthy();
  });

  it("goes back from the order step to the bands without losing answers", async () => {
    render(<BandRankFlow initial={dimension()} saveEaten={vi.fn()} saveDimension={vi.fn()} />);
    for (const n of [1, 2]) await pick(`Dish ${n}`, /^Clear/);
    for (const n of [3, 4]) await pick(`Dish ${n}`, /^None/);
    await click("Next");
    await click("Back to bands");
    const radio = within(screen.getByRole("radiogroup", { name: "Dish 1" })).getByRole("radio", { name: /^Clear/ });
    expect((radio as HTMLInputElement).checked).toBe(true);
  });

  it("skips the order step when no band needs one, and saves flat bands with no position", async () => {
    const saveDimension = ok({ status: "done", eaten: 4 });
    render(<BandRankFlow initial={dimension()} saveEaten={vi.fn()} saveDimension={saveDimension} />);
    await pick("Dish 1", /^None/);
    await pick("Dish 2", /^None/);
    await pick("Dish 3", /^Extreme/);
    await pick("Dish 4", /^Clear/);
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    await act(async () =>
      fireEvent.click(within(screen.getByRole("radiogroup", { name: "How sure are you?" })).getByRole("radio", { name: "Sure" })),
    );
    await click("Save and continue");
    expect(saveDimension).toHaveBeenCalledWith({
      dimension: "sweet",
      answers: [
        { dishId: "D-1", band: "none", position: null, bandSize: null },
        { dishId: "D-2", band: "none", position: null, bandSize: null },
        { dishId: "D-4", band: "clear", position: 0, bandSize: 1 },
        { dishId: "D-3", band: "extreme", position: null, bandSize: null },
      ],
      sure: 3,
      note: null,
    });
    expect(screen.getByText("Thank you!")).toBeTruthy();
  });

  it("needs no how sure when every dish is can't judge", async () => {
    const saveDimension = ok(dimension("salty", 2));
    render(<BandRankFlow initial={dimension()} saveEaten={vi.fn()} saveDimension={saveDimension} />);
    for (const n of [1, 2, 3, 4]) await pick(`Dish ${n}`, /^Can't judge/);
    await click("Save and continue");
    expect(saveDimension).toHaveBeenCalledWith({ dimension: "sweet", answers: [], sure: null, note: null });
  });

  it("asks serving temperature as 5 categories with no order step", async () => {
    const saveDimension = ok({ status: "done", eaten: 4 });
    render(<BandRankFlow initial={dimension("serving_temperature", 17)} saveEaten={vi.fn()} saveDimension={saveDimension} />);
    expect(screen.getByRole("heading", { level: 1, name: "Serving temperature" })).toBeTruthy();
    expect(
      within(screen.getByRole("radiogroup", { name: "Dish 1" }))
        .getAllByRole("radio")
        .map((r) => r.getAttribute("aria-label")),
    ).toEqual([...SERVING_TEMPERATURES.map((t) => t.label), "Can't judge"]);
    for (const n of [1, 2, 3]) await pick(`Dish ${n}`, /^Hot/);
    await pick("Dish 4", /^Chilled/);
    await act(async () =>
      fireEvent.click(within(screen.getByRole("radiogroup", { name: "How sure are you?" })).getByRole("radio", { name: "Sure" })),
    );
    await click("Save and continue");
    expect(saveDimension).toHaveBeenCalledWith({
      dimension: "serving_temperature",
      answers: [
        { dishId: "D-1", category: 4 },
        { dishId: "D-2", category: 4 },
        { dishId: "D-3", category: 4 },
        { dishId: "D-4", category: 1 },
      ],
      sure: 3,
      note: null,
    });
  });

  it("says so when saving fails, and keeps the answers", async () => {
    const saveDimension = vi.fn().mockResolvedValue({ ok: false });
    render(<BandRankFlow initial={dimension()} saveEaten={vi.fn()} saveDimension={saveDimension} />);
    for (const n of [1, 2, 3, 4]) await pick(`Dish ${n}`, /^Can't judge/);
    await click("Save and continue");
    expect(screen.getByRole("alert").textContent).toMatch(/couldn't save/);
    expect(screen.getByRole("heading", { level: 1, name: "Sweet" })).toBeTruthy();
  });
});

describe("BandRankFlow: done", () => {
  it("thanks the rater, or says there was nothing to ask", () => {
    render(<BandRankFlow initial={{ status: "done", eaten: 0 }} saveEaten={vi.fn()} saveDimension={vi.fn()} />);
    expect(screen.getByText("Thank you!")).toBeTruthy();
    expect(screen.getByText(/none of these dishes/)).toBeTruthy();
  });
});
