"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { DishCard } from "../../dish-card/dish-card";
import { swipeCardSlots } from "./card-slots";
import { Icon } from "../../../ui";
import {
  ACTION_OF,
  dragFeedback,
  isTap,
  releaseDirection,
  rotationDeg,
  velocityOf,
  type PointerSample,
  type SwipeChoice,
  type SwipeDirection,
} from "../gesture";
import type { SwipeDeckCard, SwipeInputKind } from "./types";

/**
 * The Swipe card stack (issue #73; docs/features/03-swipe.md AC-03-06 to AC-03-10; DESIGN 5.8, 7 rows 1-3).
 *
 * The top card follows the pointer, rotating up to 12 degrees, with a direction label fading in (left "Nope", up
 * "Curious", right "Want to try"). Released past the thresholds in ../gesture.ts it flies off and the next card,
 * peeking behind at 95 %, moves up; otherwise it springs back and nothing is recorded. The three round buttons and the
 * arrow keys run exactly the same path with their own `input`. Enter opens the detail sheet, Backspace and Cmd/Ctrl+Z
 * undo. Under Reduce Motion cards never rotate or fly: the top card fades out and the next fades in.
 *
 * Motion runs on the Web Animations API with the motion tokens: globals.css cuts CSS transitions to 1 ms under Reduce
 * Motion, and the fades that replace the fly-off must still be seen. `onCommit` resolves false when the swipe was not
 * saved; the card then returns to the top (AC-03-23).
 */

export type StackInput = Exclude<SwipeInputKind, "sheet">;

const LABELS: Readonly<Record<SwipeDirection, { text: string; className: string }>> = {
  right: { text: "Want to try", className: "top-4 left-4 text-matcha-text" },
  left: { text: "Nope", className: "top-4 right-4 text-chili-text" },
  up: { text: "Curious", className: "bottom-4 left-1/2 -translate-x-1/2 text-pea-text" },
};

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduce(onChange: () => void) {
  const query = window.matchMedia(REDUCE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReduce,
    () => window.matchMedia(REDUCE_QUERY).matches,
    () => false,
  );
}

/** A motion token (DESIGN 4.5) in ms, read from the stylesheet. */
function tokenMs(name: string, fallback: number): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return raw.endsWith("ms") ? value : value * 1000;
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "ease";

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

function dragTransform(dx: number, dy: number, deg: number): string {
  return `translate(${dx}px, ${dy}px) rotate(${deg}deg)`;
}

/** Where a card flies to: well past the viewport edge in its direction, keeping the other axis. */
function flyTransform(direction: SwipeDirection, dx: number, dy: number, cardWidth: number): string {
  const { width, height } = viewport();
  if (direction === "up") return dragTransform(dx, -(height + Math.abs(dy)), rotationDeg(dx, cardWidth, false));
  const sign = direction === "right" ? 1 : -1;
  return dragTransform(sign * (width + cardWidth), dy, sign * 12);
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function isControl(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest("button, a[href], [role='button']");
}

interface Drag {
  readonly dx: number;
  readonly dy: number;
}

/** A drag in progress, with the card it belongs to and what render needs (no ref reads during render). */
interface LiveDrag extends Drag {
  readonly key: number;
  readonly transform: string;
  readonly feedback: ReturnType<typeof dragFeedback>;
}

export function SwipeStack({
  cards,
  onCommit,
  onOpenDetail,
  onUndo,
  keyboard = true,
  tip = null,
}: {
  /** The cards still to swipe, top first. */
  cards: readonly SwipeDeckCard[];
  onCommit: (action: SwipeChoice, input: StackInput) => Promise<boolean>;
  onOpenDetail: (card: SwipeDeckCard) => void;
  onUndo: () => void;
  /** False while a sheet or dialog is open, so the keys belong to it. */
  keyboard?: boolean;
  /** The first-visit tip (AC-03-21), floated over the bottom of the deck, just above the action row. */
  tip?: ReactNode;
}) {
  const reduced = usePrefersReducedMotion();
  const top = cards[0] ?? null;
  const next = cards[1] ?? null;
  const topRef = useRef<HTMLDivElement>(null);
  const peekRef = useRef<HTMLDivElement>(null);
  const [liveDrag, setDrag] = useState<LiveDrag | null>(null);
  const [liveMotion, setMotion] = useState<{ key: number; kind: "fly" | "fade" } | null>(null);
  const busy = useRef(false);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const samples = useRef<PointerSample[]>([]);

  // A new top card: drop what the old one left behind; under Reduce Motion it fades in (DESIGN 7 row 3).
  const topKey = top?.position ?? null;
  // Drag and motion state belong to one card; a new top card starts without them.
  const drag = liveDrag && liveDrag.key === topKey ? liveDrag : null;
  const motion = liveMotion && liveMotion.key === topKey ? liveMotion.kind : null;
  useLayoutEffect(() => {
    for (const el of [topRef.current, peekRef.current]) el?.getAnimations().forEach((a) => a.cancel());
    busy.current = false;
    if (reduced && topRef.current && topKey !== null) {
      topRef.current.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: tokenMs("--duration-base", 200),
        easing: token("--ease-standard"),
      });
    }
    // Only a change of top card starts this; Reduce Motion is read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topKey]);

  const springBack = useCallback(
    async (from: string) => {
      const el = topRef.current;
      if (!el) return;
      el.getAnimations().forEach((a) => a.cancel());
      peekRef.current?.getAnimations().forEach((a) => a.cancel());
      const frames = reduced
        ? [
            { opacity: 0, transform: "none" },
            { opacity: 1, transform: "none" },
          ]
        : [{ transform: from }, { transform: "none" }];
      const back = el.animate(frames, {
        duration: tokenMs(reduced ? "--duration-base" : "--duration-spring", 300),
        easing: token(reduced ? "--ease-standard" : "--ease-sheet"),
      });
      setDrag(null);
      setMotion(null);
      await back.finished.catch(() => undefined);
    },
    [reduced],
  );

  const leave = useCallback(
    async (direction: SwipeDirection, input: StackInput, from: Drag = { dx: 0, dy: 0 }) => {
      const el = topRef.current;
      if (!el || busy.current || topKey === null) return;
      busy.current = true;
      const width = el.offsetWidth;
      const current = dragTransform(from.dx, from.dy, rotationDeg(from.dx, width, reduced));
      let out: Animation;
      if (reduced) {
        // No rotation and no fly (AC-03-10): the card fades out where it is.
        setMotion({ key: topKey, kind: "fade" });
        out = el.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: tokenMs("--duration-base", 200),
          easing: token("--ease-standard"),
          fill: "forwards",
        });
      } else {
        setMotion({ key: topKey, kind: "fly" });
        const opts = {
          duration: tokenMs("--duration-swipe", 250),
          easing: token("--ease-standard"),
          fill: "forwards" as const,
        };
        out = el.animate(
          [{ transform: current }, { transform: flyTransform(direction, from.dx, from.dy, width) }],
          opts,
        );
        peekRef.current?.animate(
          [{ transform: "translateY(calc(var(--spacing) * 3)) scale(0.95)" }, { transform: "none" }],
          opts,
        );
      }
      await out.finished.catch(() => undefined);
      navigator.vibrate?.(10);
      const saved = await onCommit(ACTION_OF[direction], input);
      if (!saved) {
        await springBack(reduced ? "none" : flyTransform(direction, from.dx, from.dy, width));
        busy.current = false;
      }
    },
    [onCommit, reduced, springBack, topKey],
  );

  useEffect(() => {
    if (!keyboard || !top) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || isTypingTarget(event.target)) return;
      const arrow = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up" } as const;
      if (event.key in arrow && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        void leave(arrow[event.key as keyof typeof arrow], "keyboard");
      } else if (event.key === "Enter" && !isControl(event.target)) {
        event.preventDefault();
        onOpenDetail(top);
      } else if (
        (event.key === "Backspace" && !event.metaKey && !event.ctrlKey) ||
        ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z")
      ) {
        event.preventDefault();
        if (!busy.current) onUndo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyboard, leave, onOpenDetail, onUndo, top]);

  if (!top) return null;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (busy.current || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    start.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
    samples.current = [{ t: event.timeStamp, x: event.clientX, y: event.clientY }];
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s || s.id !== event.pointerId) return;
    samples.current = [...samples.current.slice(-8), { t: event.timeStamp, x: event.clientX, y: event.clientY }];
    const dx = event.clientX - s.x;
    const dy = event.clientY - s.y;
    if (drag || !isTap(dx, dy)) {
      const width = topRef.current?.offsetWidth ?? 0;
      setDrag({
        key: top.position,
        dx,
        dy,
        transform: dragTransform(dx, dy, rotationDeg(dx, width, reduced)),
        feedback: dragFeedback(dx, dy, viewport()),
      });
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s || s.id !== event.pointerId) return;
    start.current = null;
    const dx = event.clientX - s.x;
    const dy = event.clientY - s.y;
    if (!drag && isTap(dx, dy)) {
      onOpenDetail(top);
      return;
    }
    const { vx, vy } = velocityOf(samples.current);
    const direction = releaseDirection({ dx, dy, vx, vy }, viewport());
    const width = topRef.current?.offsetWidth ?? 0;
    if (direction) void leave(direction, "gesture", { dx, dy });
    else void springBack(dragTransform(dx, dy, rotationDeg(dx, width, reduced)));
  };

  const onPointerCancel = () => {
    if (!start.current) return;
    start.current = null;
    if (drag) void springBack(drag.transform);
  };

  // The card's button opens the details from the keyboard (Enter, Space); a pointer tap is handled in onPointerUp.
  const onCardButton = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.detail === 0) onOpenDetail(top);
  };

  const feedback = drag?.feedback ?? { direction: null, opacity: 0 };
  const style = drag ? { transform: drag.transform } : undefined;

  return (
    <>
      <div data-testid="swipe-deck" className="relative min-h-0 flex-1">
        {next && (
          <div
            key={next.position}
            ref={peekRef}
            aria-hidden="true"
            inert
            data-part="peek"
            className="pointer-events-none absolute inset-0 translate-y-3 scale-95 overflow-hidden rounded-card bg-surface [&_[data-part]:empty]:hidden"
          >
            <DishCard card={next.card} slots={swipeCardSlots(next)} />
          </div>
        )}
        <div
          key={top.position}
          ref={topRef}
          data-dish-name={top.card.name}
          data-testid="swipe-top-card"
          data-dish-id={top.dishId}
          data-motion={motion ?? undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          style={style}
          className="absolute inset-0 cursor-grab touch-none overflow-hidden rounded-card bg-surface shadow-float select-none [&_[data-part]:empty]:hidden"
        >
          <DishCard card={top.card} slots={swipeCardSlots(top)} />
          {/* The whole card is a button "Details for {dish}" (DESIGN 5.8): an empty overlay, so its name stays short. */}
          <button
            type="button"
            aria-label={`Details for ${top.card.name}`}
            onClick={onCardButton}
            className="absolute inset-0 cursor-grab rounded-card"
          />
          {feedback.direction && (
            <span
              aria-hidden="true"
              data-testid="swipe-label"
              style={{ opacity: feedback.opacity }}
              className={`pointer-events-none absolute rounded-capsule bg-surface px-3 py-1 text-title-1 font-bold ${LABELS[feedback.direction].className}`}
            >
              {LABELS[feedback.direction].text}
            </span>
          )}
        </div>
        {tip && <div className="absolute inset-x-4 bottom-4 z-10">{tip}</div>}
      </div>
      <SwipeButtons onChoose={(direction) => void leave(direction, "button")} />
    </>
  );
}

/** The three round action buttons with their labels (AC-03-08; DESIGN 5.8). Tapping one equals the matching swipe. */
export function SwipeButtons({
  onChoose,
  disabled = false,
}: {
  onChoose: (direction: SwipeDirection) => void;
  disabled?: boolean;
}) {
  const look = "flex flex-col items-center gap-1 text-caption-1 font-semibold text-label aria-disabled:opacity-50";
  const circle = "flex items-center justify-center rounded-capsule";
  return (
    <div role="group" aria-label="Swipe actions" className="flex items-end justify-center gap-6 py-4">
      <button
        type="button"
        aria-disabled={disabled || undefined}
        onClick={() => !disabled && onChoose("left")}
        className={look}
      >
        <span aria-hidden="true" className={`${circle} size-action bg-chili text-on-tint`}>
          <Icon name="xmark" className="size-7" strokeWidth={2.4} />
        </span>
        Nope
      </button>
      <button
        type="button"
        aria-disabled={disabled || undefined}
        onClick={() => !disabled && onChoose("up")}
        className={look}
      >
        <span aria-hidden="true" className={`${circle} size-action-sm bg-pea text-title-2 text-on-pea`}>
          ?
        </span>
        Curious
      </button>
      <button
        type="button"
        aria-disabled={disabled || undefined}
        onClick={() => !disabled && onChoose("right")}
        className={look}
      >
        <span aria-hidden="true" className={`${circle} size-action bg-matcha text-title-2 text-on-matcha`}>
          {"♥"}
        </span>
        Want to try
      </button>
    </div>
  );
}
