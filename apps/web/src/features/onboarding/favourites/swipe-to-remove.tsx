"use client";

import { useRef, useState, type PointerEvent, type ReactNode } from "react";

/**
 * A list row with swipe-to-delete (DESIGN 5.4 swipe actions, AC-01-11): drag left to show a Remove action 80 wide in
 * `--color-destructive`; a long drag removes at once. The row always has a visible Remove button too (DESIGN 8: every
 * gesture has a button), so the swipe action is hidden from assistive technology and the tab order.
 */

/** Width of the revealed action (`w-20`). */
const ACTION_WIDTH = 80;
/** Past this the row stays open on release. */
const OPEN_AT = ACTION_WIDTH / 2;
/** Past this the row is removed on release (a full swipe). */
const REMOVE_AT = ACTION_WIDTH * 2;

export function SwipeToRemove({ label, onRemove, children }: { label: string; onRemove: () => void; children: ReactNode }) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; y: number; base: number; horizontal: boolean | null } | null>(null);

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    start.current = { x: e.clientX, y: e.clientY, base: offset, horizontal: null };
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const s = start.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (s.horizontal === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      s.horizontal = Math.abs(dx) > Math.abs(dy);
      if (s.horizontal) {
        setDragging(true);
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
    }
    if (s.horizontal) setOffset(Math.min(0, s.base + dx));
  }

  function onPointerEnd() {
    const s = start.current;
    start.current = null;
    if (!s?.horizontal) return;
    setDragging(false);
    if (-offset >= REMOVE_AT) onRemove();
    else setOffset(-offset >= OPEN_AT ? -ACTION_WIDTH : 0);
  }

  return (
    <li className="group/row relative overflow-hidden">
      {/* Only while swiped, so its colour never shows at the group's rounded corners. */}
      {offset < 0 && (
        <button
          type="button"
          aria-hidden="true"
          tabIndex={-1}
          data-swipe-action={label}
          onClick={onRemove}
          className="absolute inset-y-0 right-0 w-20 bg-destructive text-body text-surface"
        >
          Remove
        </button>
      )}
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        className={`relative touch-pan-y ${dragging ? "" : "transition-transform duration-(--duration-fast)"}`}
        style={{ transform: `translateX(${offset}px)` }}
      >
        {children}
      </div>
    </li>
  );
}
