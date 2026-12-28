// Swipe card gesture rules (issue #73; docs/features/03-swipe.md AC-03-07, AC-03-10, AC-03-40; DESIGN 5.8). Pure, so
// the thresholds are unit tested without a browser.
//
// Only horizontal drags answer (polish A2, 2026-12-28): a drag commits past 35 % of the viewport width (left or
// right) or with a horizontal flick faster than 800 px/s (CSS px stand in for iOS points); otherwise the card springs
// back and nothing is recorded. A mostly vertical drag or flick answers nothing: it scrolls the card body (AC-03-40).
// The label fades in with distance (opacity = distance / threshold, max 1). Directions map onto the shared answer
// scale (issue 248; AC-03-07, AC-03-31): left Wouldn't order, right Would order; up Crave and down No impression stay
// for the keyboard and the buttons only (AC-03-08, AC-03-09).

import type { SwipeActionKind } from "./stack/types";

export type SwipeDirection = "left" | "up" | "right" | "down";
/** The four card answers; `eat` comes only from the detail sheet. */
export type SwipeChoice = Exclude<SwipeActionKind, "eat">;

export const ACTION_OF: Readonly<Record<SwipeDirection, SwipeChoice>> = {
  left: "wouldnt_order",
  right: "would_order",
  up: "crave",
  down: "no_impression",
};

/** The answer labels, as every Swipe control names them (AC-03-07, AC-03-08). */
export const LABEL_OF: Readonly<Record<SwipeDirection, string>> = {
  left: "Wouldn't order",
  right: "Would order",
  up: "Crave",
  down: "No impression",
};

export const WIDTH_FRACTION = 0.35;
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

/** The direction a drag answers in: left or right when the horizontal axis dominates, else none. */
function horizontalOf(dx: number, dy: number): "left" | "right" | null {
  if (dx === 0 || Math.abs(dx) < Math.abs(dy)) return null;
  return dx > 0 ? "right" : "left";
}

/** Where a released card goes, or null to spring back. Only left and right ever answer (AC-03-07). */
export function releaseDirection(release: Release, view: Viewport): SwipeDirection | null {
  const { dx, dy, vx, vy } = release;
  const dragged = horizontalOf(dx, dy);
  if (dragged !== null && Math.abs(dx) > view.width * WIDTH_FRACTION) return dragged;
  const flicked = horizontalOf(vx, vy);
  if (flicked !== null && Math.abs(vx) > FLICK_SPEED) return flicked;
  return null;
}

/** Which label shows while dragging, and how strongly: only on a mostly horizontal drag. */
export function dragFeedback(
  dx: number,
  dy: number,
  view: Viewport,
): { direction: SwipeDirection | null; opacity: number } {
  const direction = horizontalOf(dx, dy);
  if (direction === null) return { direction: null, opacity: 0 };
  return { direction, opacity: Math.min(1, Math.abs(dx) / (view.width * WIDTH_FRACTION)) };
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
