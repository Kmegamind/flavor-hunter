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

// AC-03-07 (revised 2026-12-23; issue #248): commit past 35 % of the viewport width (horizontal), 25 % of its height
// (up or down), or a flick faster than 800 px/s; otherwise spring back (DESIGN 5.8).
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

  it("commits up past 25 % of the height and springs back below it", () => {
    expect(releaseDirection({ dx: 0, dy: -201, ...still }, VIEW)).toBe("up");
    expect(releaseDirection({ dx: 0, dy: -199, ...still }, VIEW)).toBeNull();
  });

  // Issue #248, AC-03-07 (revised 2026-12-23): down is No impression and commits like up, past 25 % of the height.
  it("commits down past 25 % of the height and springs back below it (AC-03-07, #248)", () => {
    expect(releaseDirection({ dx: 0, dy: 201, ...still }, VIEW)).toBe("down");
    expect(releaseDirection({ dx: 0, dy: 199, ...still }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: 10, dy: 700, ...still }, VIEW)).toBe("down");
  });

  it("commits a short downward flick faster than 800 px/s, and springs back at or below it (AC-03-07, #248)", () => {
    expect(releaseDirection({ dx: 0, dy: 20, vx: 0, vy: FLICK_SPEED + 1 }, VIEW)).toBe("down");
    expect(releaseDirection({ dx: 0, dy: 20, vx: 0, vy: FLICK_SPEED }, VIEW)).toBeNull();
  });

  it("commits a short flick faster than 800 px/s in its direction", () => {
    expect(releaseDirection({ dx: -20, dy: 0, vx: -(FLICK_SPEED + 1), vy: 0 }, VIEW)).toBe("left");
    expect(releaseDirection({ dx: 20, dy: 0, vx: FLICK_SPEED + 1, vy: 0 }, VIEW)).toBe("right");
    expect(releaseDirection({ dx: 0, dy: -20, vx: 0, vy: -(FLICK_SPEED + 1) }, VIEW)).toBe("up");
  });

  it("springs back from a flick at or below 800 px/s", () => {
    expect(releaseDirection({ dx: 20, dy: 0, vx: FLICK_SPEED, vy: 0 }, VIEW)).toBeNull();
    expect(releaseDirection({ dx: 0, dy: -20, vx: 0, vy: -700 }, VIEW)).toBeNull();
  });

  it("uses the dominant axis: a far horizontal drag with a little upward drift is horizontal", () => {
    expect(releaseDirection({ dx: 150, dy: -100, ...still }, VIEW)).toBe("right");
    expect(releaseDirection({ dx: 60, dy: -210, ...still }, VIEW)).toBe("up");
  });

  // Issue #248, AC-03-07 and AC-03-31 (revised 2026-12-23): the shared answer scale replaces Nope / Curious / Want to try.
  it("maps directions to answers: left Wouldn't order, right Would order, up Crave, down No impression", () => {
    expect(ACTION_OF).toEqual({
      left: "wouldnt_order",
      right: "would_order",
      up: "crave",
      down: "no_impression",
    });
  });
});

describe("dragFeedback: the label fades in by direction", () => {
  it("names the direction and grows with distance up to the threshold", () => {
    expect(dragFeedback(70, 0, VIEW)).toEqual({ direction: "right", opacity: 0.5 });
    expect(dragFeedback(-280, 0, VIEW)).toEqual({ direction: "left", opacity: 1 });
    expect(dragFeedback(0, -100, VIEW)).toEqual({ direction: "up", opacity: 0.5 });
  });

  it("shows no label when resting", () => {
    expect(dragFeedback(0, 0, VIEW)).toEqual({ direction: null, opacity: 0 });
  });

  it("names down (No impression) on a downward drag and grows with distance up to 25 % of the height (AC-03-07, #248)", () => {
    expect(dragFeedback(0, 100, VIEW)).toEqual({ direction: "down", opacity: 0.5 });
    expect(dragFeedback(0, 400, VIEW)).toEqual({ direction: "down", opacity: 1 });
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
