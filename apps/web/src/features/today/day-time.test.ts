import { describe, expect, it } from "vitest";

import { dayTimeLine } from "./day-time";

// Local-time dates: 2026-12-18 is a Friday.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

describe("day/time line (AC-02-01)", () => {
  it("names the weekday and the part of the day", () => {
    expect(dayTimeLine(at(18, 19, 30))).toBe("Friday evening");
    expect(dayTimeLine(at(18, 8))).toBe("Friday morning");
    expect(dayTimeLine(at(18, 13))).toBe("Friday afternoon");
    expect(dayTimeLine(at(18, 22))).toBe("Friday night");
  });

  it("switches parts at 5:00, 12:00, 17:00 and 21:00", () => {
    expect(dayTimeLine(at(18, 5))).toBe("Friday morning");
    expect(dayTimeLine(at(18, 11, 59))).toBe("Friday morning");
    expect(dayTimeLine(at(18, 12))).toBe("Friday afternoon");
    expect(dayTimeLine(at(18, 17))).toBe("Friday evening");
    expect(dayTimeLine(at(18, 21))).toBe("Friday night");
  });

  it("counts the small hours as the night before", () => {
    expect(dayTimeLine(at(19, 1, 30))).toBe("Friday night");
    expect(dayTimeLine(at(19, 4, 59))).toBe("Friday night");
  });
});
