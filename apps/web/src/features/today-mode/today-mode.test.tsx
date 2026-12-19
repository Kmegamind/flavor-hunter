// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TodayPickView, TodayPicksResult } from "../../server/today/picks";

import { homePickSegment, ModeControl, useTodayMode } from "./today-mode";

afterEach(cleanup);

const SATURDAY_NOON = () => new Date(2026, 11, 19, 12, 0);
const TUESDAY_MORNING = () => new Date(2026, 11, 15, 9, 0);

const pick = (slot: number, isHomePick = false): TodayPickView => ({
  slot,
  segment: slot <= 3 ? "cook" : "eat",
  tag: isHomePick ? "taste_of_home" : null,
  isHomePick,
  dietaryRules: [],
  notes: [],
  dish: {
    dishId: `d${slot}`,
    name: `Dish ${slot}`,
    variantLabel: null,
    countryCode: "JP",
    region: "East Asia",
    mealRole: "main",
    makeTimeMin: null,
    homeMakeDifficulty: null,
    eatOutUs: null,
    hiddenIngredientRisks: null,
  },
});

const result = (picks: TodayPickView[], status: TodayPicksResult["home"]["status"]): TodayPicksResult => ({
  sessionId: "s1",
  hunger: "hungry",
  mode: "cook",
  isRefresh: false,
  picks,
  home: { status, note: null, slot: picks.find((p) => p.isHomePick)?.slot ?? null },
  complete: picks.length === 6,
  partial: picks.length < 6,
  empty: picks.length === 0,
  engineVersion: "test",
  latencyMs: 5,
});

const six = (homeSlot: number | null) => [1, 2, 3, 4, 5, 6].map((s) => pick(s, s === homeSlot));

describe("homePickSegment", () => {
  it("is the segment holding the Taste of home pick", () => {
    expect(homePickSegment(result(six(5), "guaranteed"))).toBe("eat");
    expect(homePickSegment(result(six(2), "guaranteed"))).toBe("cook");
  });

  it("is null before picks arrive and when no pick is from home", () => {
    expect(homePickSegment(null)).toBeNull();
    expect(homePickSegment(result(six(null), "no_eligible_home_dish"))).toBeNull();
  });

  it("is null for a user with no home, whatever the picks say (AC-02-13)", () => {
    expect(homePickSegment(result(six(5), "no_home"))).toBeNull();
  });
});

describe("ModeControl (AC-02-09, AC-02-10)", () => {
  const radios = () => screen.getAllByRole("radio");

  it("shows the two segments Cook at home and Eat out", () => {
    render(<ModeControl value="cook" onChange={() => {}} homeSegment={null} />);
    expect(screen.getByRole("radiogroup", { name: "Cook at home or eat out" })).toBeTruthy();
    expect(radios().map((r) => r.textContent)).toEqual(["Cook at home", "Eat out"]);
  });

  it("marks the unselected segment holding the Taste of home pick, with the accessible label", () => {
    render(<ModeControl value="cook" onChange={() => {}} homeSegment="eat" />);
    expect(screen.getByRole("radio", { name: "Eat out, has your taste of home pick" })).toBeTruthy();
    expect(screen.getAllByTestId("segment-marker")).toHaveLength(1);
  });

  it("shows no marker when the home pick is in the selected segment", () => {
    render(<ModeControl value="eat_out" onChange={() => {}} homeSegment="eat" />);
    expect(screen.queryByTestId("segment-marker")).toBeNull();
    expect(screen.queryByRole("radio", { name: /has your taste of home pick/ })).toBeNull();
  });

  it("shows no marker without a home pick (AC-02-13)", () => {
    render(<ModeControl value="cook" onChange={() => {}} homeSegment={null} />);
    expect(screen.queryByTestId("segment-marker")).toBeNull();
    expect(screen.queryByRole("radio", { name: /has your taste of home pick/ })).toBeNull();
  });

  it("reports the tapped mode", () => {
    const onChange = vi.fn();
    render(<ModeControl value="cook" onChange={onChange} homeSegment={null} />);
    fireEvent.click(screen.getByRole("radio", { name: "Eat out" }));
    expect(onChange).toHaveBeenCalledWith("eat_out");
  });
});

describe("useTodayMode (AC-02-09)", () => {
  it("starts on the default by day and time when the user never chose", () => {
    const save = vi.fn(async () => {});
    expect(renderHook(() => useTodayMode({ now: SATURDAY_NOON, stored: null, save })).result.current[0]).toBe("eat_out");
    expect(renderHook(() => useTodayMode({ now: TUESDAY_MORNING, stored: null, save })).result.current[0]).toBe("cook");
    expect(save).not.toHaveBeenCalled();
  });

  it("starts on the remembered choice, whatever the day and time", () => {
    const save = vi.fn(async () => {});
    expect(renderHook(() => useTodayMode({ now: SATURDAY_NOON, stored: "cook", save })).result.current[0]).toBe("cook");
    expect(renderHook(() => useTodayMode({ now: TUESDAY_MORNING, stored: "eat_out", save })).result.current[0]).toBe(
      "eat_out",
    );
  });

  it("remembers a tap on the other segment", () => {
    const save = vi.fn(async () => {});
    const { result: hook } = renderHook(() => useTodayMode({ now: TUESDAY_MORNING, stored: null, save }));
    act(() => hook.current[1]("eat_out"));
    expect(hook.current[0]).toBe("eat_out");
    expect(save).toHaveBeenCalledExactlyOnceWith("eat_out");
  });

  it("remembers a tap on the segment already shown by default, without a second save for the same choice", () => {
    const save = vi.fn(async () => {});
    const { result: hook } = renderHook(() => useTodayMode({ now: TUESDAY_MORNING, stored: null, save }));
    act(() => hook.current[1]("cook"));
    expect(save).toHaveBeenCalledExactlyOnceWith("cook");
    act(() => hook.current[1]("cook"));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("keeps the tapped mode on screen when it cannot be saved", async () => {
    const save = vi.fn(async () => {
      throw new Error("offline");
    });
    const { result: hook } = renderHook(() => useTodayMode({ now: TUESDAY_MORNING, stored: null, save }));
    await act(async () => hook.current[1]("eat_out"));
    expect(hook.current[0]).toBe("eat_out");
  });
});
