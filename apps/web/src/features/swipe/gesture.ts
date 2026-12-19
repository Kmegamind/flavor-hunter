// Swipe card gesture rules (issue #73; docs/features/03-swipe.md AC-03-07, AC-03-10; DESIGN 5.8). Pure, so the
// thresholds are unit tested without a browser.
//
// A drag commits past 35 % of the viewport width (left or right), 25 % of its height (up), or with a flick faster
// than 800 px/s (CSS px stand in for iOS points); otherwise the card springs back and nothing is recorded. Downward
// drags never commit. The label fades in with distance (opacity = distance / threshold, max 1).

export type SwipeDirection = "left" | "up" | "right";
export type SwipeChoice = "nope" | "curious" | "want";

export const ACTION_OF: Readonly<Record<SwipeDirection, SwipeChoice>> = { left: "nope", up: "curious", right: "want" };

export const WIDTH_FRACTION = 0.35;
export const HEIGHT_FRACTION = 0.25;
/** px/s. */
export const FLICK_SPEED = 800;
/** Only pointer samples this recent (ms) count towards the release velocity. */
export const FLICK_WINDOW_MS = 120;
/** Movement (px) below this is a tap that opens the detail sheet, not a drag. */
export const TAP_SLOP = 6;
export const MAX_ROTATION_DEG = 12;

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

export interface Release {
  readonly dx: number;
  readonly dy: number;
  /** px/s; up is negative. */
  readonly vx: number;
  readonly vy: number;
}

/** The direction a drag points in: the dominant axis; downward is no direction. */
function directionOf(dx: number, dy: number): SwipeDirection | null {
  if (dx === 0 && dy === 0) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy < 0 ? "up" : null;
}

const thresholdOf = (direction: SwipeDirection, view: Viewport) =>
  direction === "up" ? view.height * HEIGHT_FRACTION : view.width * WIDTH_FRACTION;

/** Where a released card goes, or null to spring back. */
export function releaseDirection(release: Release, view: Viewport): SwipeDirection | null {
  const { dx, dy, vx, vy } = release;
  const dragged = directionOf(dx, dy);
  if (dragged !== null) {
    const distance = dragged === "up" ? -dy : Math.abs(dx);
    if (distance > thresholdOf(dragged, view)) return dragged;
  }
  const flicked = directionOf(vx, vy);
  if (flicked !== null) {
    const speed = flicked === "up" ? -vy : Math.abs(vx);
    if (speed > FLICK_SPEED) return flicked;
  }
  return null;
}

/** Which label shows while dragging, and how strongly. */
export function dragFeedback(
  dx: number,
  dy: number,
  view: Viewport,
): { direction: SwipeDirection | null; opacity: number } {
  const direction = directionOf(dx, dy);
  if (direction === null) return { direction: null, opacity: 0 };
  const distance = direction === "up" ? -dy : Math.abs(dx);
  return { direction, opacity: Math.min(1, distance / thresholdOf(direction, view)) };
}

/** 12 degrees x (dx / card width), clamped to +-12; none under Reduce Motion. */
export function rotationDeg(dx: number, cardWidth: number, reducedMotion: boolean): number {
  if (reducedMotion || cardWidth <= 0) return 0;
  const deg = (MAX_ROTATION_DEG * dx) / cardWidth;
  return Math.max(-MAX_ROTATION_DEG, Math.min(MAX_ROTATION_DEG, deg));
}

export interface PointerSample {
  /** ms. */
  readonly t: number;
  readonly x: number;
  readonly y: number;
}

/** Velocity in px/s over the samples within FLICK_WINDOW_MS of the last one. */
export function velocityOf(samples: readonly PointerSample[]): { vx: number; vy: number } {
  const last = samples.at(-1);
  if (!last) return { vx: 0, vy: 0 };
  const first = samples.find((s) => last.t - s.t <= FLICK_WINDOW_MS) ?? last;
  const dt = last.t - first.t;
  if (dt <= 0) return { vx: 0, vy: 0 };
  return { vx: ((last.x - first.x) * 1000) / dt, vy: ((last.y - first.y) * 1000) / dt };
}

export function isTap(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < TAP_SLOP;
}
