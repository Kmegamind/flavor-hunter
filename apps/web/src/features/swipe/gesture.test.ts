import { describe, expect, it } from "vitest";

import {
  ACTION_OF,
  dragFeedback,
  FLICK_SPEED,
  isTap,
  releaseDirection,
  rotationDeg,
  velocityOf,
  type Viewport,
} from "./gesture";

// AC-03-07 (revised 2026-12-28, polish A2): only horizontal drags answer: commit past 35 % of the viewport width or
// with a horizontal flick faster than 800 px/s; otherwise spring back (DESIGN 5.8). Up and down drags and flicks never
// answer: a vertical drag scrolls the card body (AC-03-40). Keyboard ArrowUp/ArrowDown and the buttons keep Crave and
// No impression (AC-03-08, AC-03-09), so ACTION_OF keeps all four directions.
const VIEW: Viewport = { width: 400, height: 800 };
const still = { vx: 0, vy: 0 };

describe("releaseDirection: commit thresholds", () => {
  it("commits right past 35 % of the width and springs back below it", () => {
    expect(releaseDirection({ dx: 141, dy: 0, ...still }, VIEW)).toBe("right");
    expect(releaseDirection({ dx: 139, dy: 0, ...still }, VIEW)).toBeNull();
  });

  it("commits left past 35 % of the width and springs back below it", () => {
    expect(releaseDirection({ dx: -141, dy: 10, ...still }, VIEW)).toBe("left");
    expect(releaseDirection({ dx: -139, dy: 10, ...still }, VIEW)).toBeNull();
  });

  it("never commits an upward drag, however far (AC-03-07, polish A2)", () => {
    expect(releaseDirection({ dx: 0, dy: -201, ...still }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: 0, dy: -700, ...still }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: 10, dy: -700, ...still }, VIEW)).toBeNull();
  });

  it("never commits a downward drag, however far (AC-03-07, polish A2)", () => {
    expect(releaseDirection({ dx: 0, dy: 201, ...still }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: 10, dy: 700, ...still }, VIEW)).toBeNull();
  });

  it("never commits a vertical flick, however fast (AC-03-07, polish A2)", () => {
    expect(releaseDirection({ dx: 0, dy: 20, vx: 0, vy: FLICK_SPEED + 1 }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: 0, dy: -20, vx: 0, vy: -(FLICK_SPEED + 1) }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: 0, dy: -20, vx: 0, vy: -5000 }, VIEW)).toBeNull();
  });

  it("commits a short horizontal flick faster than 800 px/s in its direction", () => {
    expect(releaseDirection({ dx: -20, dy: 0, vx: -(FLICK_SPEED + 1), vy: 0 }, VIEW)).toBe("left");
    expect(releaseDirection({ dx: 20, dy: 0, vx: FLICK_SPEED + 1, vy: 0 }, VIEW)).toBe("right");
  });

  it("springs back from a flick at or below 800 px/s", () => {
    expect(releaseDirection({ dx: 20, dy: 0, vx: FLICK_SPEED, vy: 0 }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: 0, dy: -20, vx: 0, vy: -700 }, VIEW)).toBeNull();
  });

  it("a far horizontal drag with a little vertical drift is horizontal; a mostly vertical drag answers nothing", () => {
    expect(releaseDirection({ dx: 150, dy: -100, ...still }, VIEW)).toBe("right");
    expect(releaseDirection({ dx: 60, dy: -210, ...still }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: -60, dy: 300, ...still }, VIEW)).toBeNull();
  });

  // Issue #248, AC-03-07 and AC-03-31: the shared answer scale. Up and down stay for ArrowUp/ArrowDown and the
  // ★ Crave / No impression buttons (AC-03-08, AC-03-09), not for gestures.
  it("maps answer directions: left Wouldn't order, right Would order, up Crave, down No impression", () => {
    expect(ACTION_OF).toEqual({
      left: "wouldnt_order",
      right: "would_order",
      up: "crave",
      down: "no_impression",
    });
  });
});

describe("dragFeedback: the label fades in by horizontal direction only", () => {
  it("names the direction and grows with distance up to the threshold", () => {
    expect(dragFeedback(70, 0, VIEW)).toEqual({ direction: "right", opacity: 0.5 });
    expect(dragFeedback(-280, 0, VIEW)).toEqual({ direction: "left", opacity: 1 });
  });

  it("shows no label when resting", () => {
    expect(dragFeedback(0, 0, VIEW)).toEqual({ direction: null, opacity: 0 });
  });

  it("shows no label on an upward or downward drag (AC-03-07, polish A2)", () => {
    expect(dragFeedback(0, -100, VIEW)).toEqual({ direction: null, opacity: 0 });
    expect(dragFeedback(0, -400, VIEW)).toEqual({ direction: null, opacity: 0 });
    expect(dragFeedback(0, 100, VIEW)).toEqual({ direction: null, opacity: 0 });
    expect(dragFeedback(5, 400, VIEW)).toEqual({ direction: null, opacity: 0 });
  });
});

describe("rotationDeg", () => {
  it("is 12 degrees times dx over the card width, clamped to plus or minus 12", () => {
    expect(rotationDeg(50, 100, false)).toBe(6);
    expect(rotationDeg(-500, 100, false)).toBe(-12);
    expect(rotationDeg(500, 100, false)).toBe(12);
  });

  it("is 0 under Reduce Motion (AC-03-10)", () => {
    expect(rotationDeg(50, 100, true)).toBe(0);
  });
});

describe("velocityOf", () => {
  it("measures px/s over the recent samples", () => {
    const v = velocityOf([
      { t: 0, x: 0, y: 0 },
      { t: 50, x: 40, y: -10 },
      { t: 100, x: 100, y: -20 },
    ]);
    expect(v.vx).toBeCloseTo(1000);
    expect(v.vy).toBeCloseTo(-200);
  });

  it("is 0 with fewer than two samples or no elapsed time", () => {
    expect(velocityOf([{ t: 0, x: 0, y: 0 }])).toEqual({ vx: 0, vy: 0 });
    expect(
      velocityOf([
        { t: 5, x: 0, y: 0 },
        { t: 5, x: 9, y: 0 },
      ]),
    ).toEqual({ vx: 0, vy: 0 });
  });

  it("ignores samples older than the flick window", () => {
    const v = velocityOf([
      { t: 0, x: 0, y: 0 },
      { t: 900, x: 0, y: 0 },
      { t: 1000, x: 0, y: 0 },
    ]);
    expect(v).toEqual({ vx: 0, vy: 0 });
  });
});

describe("isTap", () => {
  it("is a tap below the slop distance, a drag above it", () => {
    expect(isTap(3, -4)).toBe(true);
    expect(isTap(10, 0)).toBe(false);
  });
});
