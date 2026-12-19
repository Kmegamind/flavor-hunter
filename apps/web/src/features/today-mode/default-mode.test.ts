import { describe, expect, it } from "vitest";

import { defaultTodayMode } from "./default-mode";

// Local times (the device clock). 2026-12-14 is a Monday, 2026-12-19 a Saturday.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

describe("defaultTodayMode (AC-02-09)", () => {
  it("is Eat out all day on Saturday", () => {
    expect(defaultTodayMode(at(19, 8))).toBe("eat_out");
    expect(defaultTodayMode(at(19, 12, 30))).toBe("eat_out");
    expect(defaultTodayMode(at(19, 18, 59))).toBe("eat_out");
  });

  it("is Eat out all day on Sunday", () => {
    expect(defaultTodayMode(at(20, 0, 30))).toBe("eat_out");
    expect(defaultTodayMode(at(20, 10))).toBe("eat_out");
    expect(defaultTodayMode(at(20, 18, 59))).toBe("eat_out");
  });

  it("is Cook at home on a weekday at 18:59", () => {
    expect(defaultTodayMode(at(14, 18, 59))).toBe("cook");
    expect(defaultTodayMode(at(18, 18, 59))).toBe("cook");
  });

  it("is Eat out on a weekday from 19:00", () => {
    expect(defaultTodayMode(at(14, 19, 0))).toBe("eat_out");
    expect(defaultTodayMode(at(18, 19, 0))).toBe("eat_out");
    expect(defaultTodayMode(at(16, 23, 59))).toBe("eat_out");
  });

  it("is Cook at home on weekday mornings and afternoons, 16:00-19:00 included (PRD open question 3)", () => {
    expect(defaultTodayMode(at(15, 0, 0))).toBe("cook");
    expect(defaultTodayMode(at(15, 7, 30))).toBe("cook");
    expect(defaultTodayMode(at(17, 16, 30))).toBe("cook");
  });
});
