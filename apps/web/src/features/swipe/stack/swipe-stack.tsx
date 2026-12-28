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
} from "react";

import { DishCard } from "../../dish-card/dish-card";
import { swipeCardSlots } from "./card-slots";
import { Icon } from "../../../ui";
import {
  ACTION_OF,
  LABEL_OF,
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
 * The Swipe card stack (issues 73 and 248; docs/features/03-swipe.md AC-03-06 to AC-03-10, AC-03-35; DESIGN 5.8, 7).
 *
 * The top card follows a horizontal drag, rotating up to 12 degrees, with the answer's label fading in by direction
 * (right "Would order", left "Wouldn't order"). Released past the thresholds in ../gesture.ts it flies off and the
 * next card, peeking behind at 95 %, moves up; otherwise it springs back and nothing is recorded. A vertical drag never
 * answers: the card body scrolls inside the card (`touch-action: pan-y`, AC-03-07, AC-03-40; polish A2). The three round buttons (Wouldn't order, No impression, Would order), the ★ Crave star on the
 * card's top-right corner and the arrow keys run exactly the same path with their own `input`. Enter opens the detail
 * sheet, Backspace and Cmd/Ctrl+Z undo. Under Reduce Motion cards never rotate or fly: the top card fades out and the
 * next fades in. No static answer label sits on the card (AC-03-35 retired 2026-12-28).
 *
 * Motion runs on the Web Animations API with the motion tokens: globals.css cuts CSS transitions to 1 ms under Reduce
 * Motion, and the fades that replace the fly-off must still be seen. `onCommit` resolves false when the swipe was not
 * saved; the card then returns to the top (AC-03-23).
 */

export type StackInput = Exclude<SwipeInputKind, "sheet">;

/** Where each drag label sits and its colour (DESIGN 5.8 Drag labels); only horizontal drags show one (AC-03-07). */
const DRAG_LABEL_LOOK: Readonly<Partial<Record<SwipeDirection, string>>> = {
  right: "top-4 left-4 text-matcha-text",
  left: "top-4 right-4 text-chili-text",
};

/**
 * The top band of the Swipe card that holds the Crave star (its button sits at `top-0.5` with a 44 px target): the
 * scroll container starts below it (AC-03-40, polish A2 round 2).
 */
const CRAVE_BAND_TOP = "top-[calc(var(--spacing)*0.5+var(--spacing-touch))]";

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
  const deg = rotationDeg(dx, cardWidth, false);
  if (direction === "up") return dragTransform(dx, -(height + Math.abs(dy)), deg);
  if (direction === "down") return dragTransform(dx, height + Math.abs(dy), deg);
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

const ARROWS: Readonly<Record<string, SwipeDirection>> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

export function SwipeStack({
  cards,
  onCommit,
  onOpenDetail,
  onUndo,
  keyboard = true,
}: {
  /** The cards still to swipe, top first. */
  cards: readonly SwipeDeckCard[];
  onCommit: (action: SwipeChoice, input: StackInput) => Promise<boolean>;
  onOpenDetail: (card: SwipeDeckCard) => void;
  onUndo: () => void;
  /** False while a sheet or dialog is open, so the keys belong to it. */
  keyboard?: boolean;
}) {
  const reduced = usePrefersReducedMotion();
  const top = cards[0] ?? null;
  const next = cards[1] ?? null;
  const topRef = useRef<HTMLDivElement>(null);
  const peekRef = useRef<HTMLDivElement>(null);
  const [liveDrag, setDrag] = useState<LiveDrag | null>(null);
  const [liveMotion, setMotion] = useState<{ key: number; kind: "fly" | "fade" } | null>(null);
  // The card whose Crave star is pressed (its outline star turns filled, DESIGN 5.8).
  const [starKey, setStarKey] = useState<number | null>(null);
  // The card body has scrolled: a short fade at the top of the scroll area softens a half-cut line (polish round 2).
  // Keyed by the card's position, so the next card starts without it.
  const [scrolledKey, setScrolledKey] = useState<number | null>(null);
  const busy = useRef(false);
  // `axis` locks once the pointer leaves the tap slop: "y" is a vertical move, which never moves the card (AC-03-40).
  const start = useRef<{ x: number; y: number; id: number; axis: "x" | "y" | null } | null>(null);
  const samples = useRef<PointerSample[]>([]);

  // A new top card: drop what the old one left behind; under Reduce Motion it fades in (DESIGN 7 row 3).
  const topKey = top?.position ?? null;
  // Drag and motion state belong to one card; a new top card starts without them.
  const drag = liveDrag && liveDrag.key === topKey ? liveDrag : null;
  const motion = liveMotion && liveMotion.key === topKey ? liveMotion.kind : null;
  // Under Reduce Motion: the control whose answer is committing (button or key), held pressed while the card fades.
  const [liveHeld, setHeld] = useState<{ key: number; direction: SwipeDirection } | null>(null);
  const held = liveHeld && liveHeld.key === topKey ? liveHeld.direction : null;
  // A pressed star belongs to one showing of a card: any change of top card (an answer, or an Undo that brings the
  // same card back) starts with the outline star again.
  const [starTop, setStarTop] = useState(topKey);
  if (starTop !== topKey) {
    setStarTop(topKey);
    setStarKey(null);
  }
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
      setStarKey(null);
      setHeld(null);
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
        // No rotation and no fly (AC-03-10): the card fades out where it is. Instead of the scale cue, the matching
        // control shows its pressed state while the card fades (motion 2 under Reduce Motion; coordinator default
        // 2026-12-26): a row button its pressed `--color-fill`, the Crave star its filled star.
        setMotion({ key: topKey, kind: "fade" });
        if (input !== "gesture") setHeld({ key: topKey, direction });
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
      const arrow = ARROWS[event.key];
      if (arrow && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        void leave(arrow, "keyboard");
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
    start.current = { x: event.clientX, y: event.clientY, id: event.pointerId, axis: null };
    samples.current = [{ t: event.timeStamp, x: event.clientX, y: event.clientY }];
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s || s.id !== event.pointerId) return;
    samples.current = [...samples.current.slice(-8), { t: event.timeStamp, x: event.clientX, y: event.clientY }];
    const dx = event.clientX - s.x;
    const dy = event.clientY - s.y;
    if (s.axis === null && !isTap(dx, dy)) s.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
    if (s.axis === "y") return;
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
    // A vertical move scrolls the body (touch) or does nothing (mouse): no answer, no tap (AC-03-07, AC-03-40).
    if (s.axis === "y") return;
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
  // Only one word is strong on the card: the star fades as the drag label fades in (DESIGN 5.8).
  const fade = 1 - feedback.opacity;
  const committing = feedback.opacity >= 1 ? feedback.direction : null;
  const starPressed = starKey === top.position || held === "up";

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
            {/*
             * At rest the peek shows only its surface: its content stays in the DOM (drawn but not focusable, DESIGN 5.8
             * Next card peek) but is hidden, so no text shows in the strip under the top card. It appears while the top
             * card leaves, as the peek moves up to take its place. Laid out like the top card (below the star band).
             */}
            <div className={motion ? "" : "invisible"}>
              <div className={`absolute inset-x-0 bottom-0 ${CRAVE_BAND_TOP} overflow-hidden [&_article]:pt-0`}>
                <DishCard card={next.card} slots={swipeCardSlots(next)} centredTile clampDescription={false} />
              </div>
              <span className="absolute top-2 right-2">
                <CraveCapsule />
              </span>
            </div>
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
          className="absolute inset-0 cursor-grab touch-pan-y overflow-hidden rounded-card bg-surface shadow-float select-none [&_[data-part]:empty]:hidden"
        >
          {/*
           * The card's one scroll container (AC-03-40): a card taller than its space scrolls vertically inside the card
           * (touch, wheel); one that fits does not. The action row and the Crave star stay put. It starts below the
           * Crave star's band (CRAVE_BAND), so scrolled text never passes under the star; the card's own top padding
           * is dropped there, the band takes its place.
           */}
          <div
            data-slot="card-scroll"
            className={`absolute inset-x-0 bottom-0 ${CRAVE_BAND_TOP} touch-pan-y overflow-y-auto overscroll-contain`}
            onScroll={(event) => {
              const next = event.currentTarget.scrollTop > 0 ? top.position : null;
              if (next !== scrolledKey) setScrolledKey(next);
            }}
          >
            <div className="relative [&_article]:pt-0">
              <DishCard card={top.card} slots={swipeCardSlots(top)} centredTile clampDescription={false} />
              {/* The whole card is a button "Details for {dish}" (DESIGN 5.8): an empty overlay, so its name stays short. */}
              <button
                type="button"
                aria-label={`Details for ${top.card.name}`}
                onClick={onCardButton}
                // Inset focus ring (beats the global :focus-visible offset): the scroll container clips anything outside the card.
                className="absolute inset-0 cursor-grab rounded-card focus-visible:-outline-offset-3!"
              />
            </div>
          </div>
          {scrolledKey === top.position && (
            <div
              aria-hidden="true"
              data-slot="card-scroll-fade"
              className={`pointer-events-none absolute inset-x-0 ${CRAVE_BAND_TOP} h-3.5 bg-linear-to-b from-surface to-transparent`}
            />
          )}
          {/*
           * The Crave star (AC-03-08; DESIGN 5.8): a sibling after the card button, so it is its own tab stop. A tap
           * records Crave (there is no Crave swipe since 2026-12-28); a pointer down on it never reaches the card's drag
           * or tap handling.
           */}
          <button
            type="button"
            data-testid="swipe-crave-star"
            onPointerDown={(event) => {
              event.stopPropagation();
              if (!busy.current) setStarKey(top.position);
            }}
            onPointerUp={(event) => event.stopPropagation()}
            onPointerCancel={() => setStarKey(null)}
            onPointerLeave={() => setStarKey(null)}
            onClick={() => {
              if (busy.current) return;
              setStarKey(top.position);
              void leave("up", "button");
            }}
            style={{ opacity: fade }}
            className="absolute top-0.5 right-2 flex min-h-touch min-w-touch cursor-pointer items-center justify-center"
          >
            <CraveCapsule pressed={starPressed} />
          </button>
          {feedback.direction && (
            <span
              aria-hidden="true"
              data-testid="swipe-label"
              style={{ opacity: feedback.opacity }}
              className={`pointer-events-none absolute rounded-capsule bg-surface px-3 py-1 text-title-1 font-bold whitespace-nowrap ${DRAG_LABEL_LOOK[feedback.direction]}`}
            >
              {LABEL_OF[feedback.direction]}
            </span>
          )}
        </div>
      </div>
      <SwipeButtons
        onChoose={(direction) => void leave(direction, "button")}
        cue={reduced ? null : committing}
        // Under Reduce Motion the matching button also shows its pressed fill while a drag is past the commit
        // threshold (motion 2 triggers "during a drag"); below it, the fill goes again.
        pressed={held ?? (reduced ? committing : null)}
      />
    </>
  );
}

/**
 * The Crave capsule (DESIGN 5.8 Crave star): Butterfly pea soft fill, star + "Crave" in the pea text colour. Pressed,
 * the outline star turns filled and the colours stay.
 */
export function CraveCapsule({ pressed = false }: { pressed?: boolean }) {
  return (
    <span className="flex h-control items-center gap-1 rounded-capsule bg-pea-soft px-3 text-subheadline font-semibold text-pea-text">
      <Icon name="star" filled={pressed} />
      Crave
    </span>
  );
}

const BUTTONS: readonly {
  direction: Exclude<SwipeDirection, "up">;
  circle: string;
  icon: "xmark" | "minus" | "heart";
  iconLook: string;
}[] = [
  { direction: "left", circle: "size-action bg-chili", icon: "xmark", iconLook: "size-7 text-on-tint" },
  // No impression is neutral: grey system colours only (DESIGN 5.8).
  { direction: "down", circle: "size-action-sm bg-fill", icon: "minus", iconLook: "size-6 text-label" },
  { direction: "right", circle: "size-action bg-matcha", icon: "heart", iconLook: "size-7 text-on-matcha" },
];

/**
 * The height of the SwipeButtons row below, from its tokens: `py-4` (8 steps), the largest circle (`--spacing-action`),
 * `gap-1` (1 step) and one caption-1 label line. The row acts as the screen's bottom action bar, so toasts sit above it
 * (DESIGN 5.11).
 */
export const SWIPE_BUTTONS_HEIGHT = "calc(var(--spacing-action) + var(--text-caption-1--line-height) + var(--spacing) * 9)";

/**
 * The three round action buttons with their labels (AC-03-08; DESIGN 5.8): Wouldn't order, No impression, Would
 * order. Tapping one equals the matching swipe; the label is part of the button. `cue` grows the matching circle to
 * 1.1 while a drag is past its commit threshold (motion 2).
 */
export function SwipeButtons({
  onChoose,
  disabled = false,
  cue = null,
  pressed = null,
}: {
  onChoose: (direction: SwipeDirection) => void;
  disabled?: boolean;
  cue?: SwipeDirection | null;
  /** Under Reduce Motion: the button whose answer is committing shows its pressed fill (as `:active`) while the card fades. */
  pressed?: SwipeDirection | null;
}) {
  // The pressed state is the `--color-fill` overlay (DESIGN 5 intro), on tap (`:active`) and while held; the negative
  // margin keeps the row's layout as it was.
  const look =
    "-m-1 flex flex-col items-center gap-1 rounded-control p-1 text-caption-1 font-semibold text-label active:bg-fill data-pressed:bg-fill aria-disabled:opacity-50";
  const circle =
    "flex items-center justify-center rounded-capsule transition-transform duration-(--duration-fast) ease-(--ease-standard)";
  return (
    <div role="group" aria-label="Swipe actions" className="flex items-end justify-center gap-6 py-4">
      {BUTTONS.map((b) => (
        <button
          key={b.direction}
          type="button"
          aria-disabled={disabled || undefined}
          onClick={() => !disabled && onChoose(b.direction)}
          data-pressed={pressed === b.direction || undefined}
          className={look}
        >
          <span aria-hidden="true" className={`${circle} ${b.circle} ${cue === b.direction ? "scale-110" : ""}`}>
            <Icon name={b.icon} className={b.iconLook} strokeWidth={2.4} />
          </span>
          {LABEL_OF[b.direction]}
        </button>
      ))}
    </div>
  );
}
