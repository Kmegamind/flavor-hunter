"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

/**
 * The Today card's turn between its front and its recipe back (issue 254; DESIGN 5.7a, motion 14 `card-flip`;
 * AC-02-29, AC-08-25). The front's Recipe button turns the card in place; "Back to card" or Escape on the back turns it
 * to the front. The front is `hidden` and `inert` while the back shows, and the back is unmounted while the front
 * shows, so the keyboard and a screen reader reach exactly one Eat this, and every turn to the back asks the server
 * again. Focus moves to the back's heading, and back to the Recipe button.
 *
 * Motion: the showing face scales horizontally 1 -> 0, the other face then 0 -> 1, each half
 * `calc(var(--duration-sheet) / 2)` with `--ease-standard`. Under Reduce Motion (or without matchMedia) the other face
 * shows at once and the page does not scroll smoothly. Only one card shows its back at a time: turning a card turns
 * any other to its front (a window event). New picks, a segment switch or leaving Today remount the cards.
 */

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";
const BACK_EVENT = "fh:card-recipe-back";

export type CardFace = "front" | "back";

type CardFlip = {
  /** Turns the card to its recipe back. */
  turnToBack(): void;
  /** The front's Recipe button, focused when the card turns to its front. */
  recipeButtonRef: RefObject<HTMLButtonElement | null>;
};

const CardFlipContext = createContext<CardFlip | null>(null);

/** The card's flip, or null outside a FlipCard (the Recipe button then does nothing). */
export function useCardFlip(): CardFlip | null {
  return useContext(CardFlipContext);
}

export type BackControls = {
  turnToFront(): void;
  /** The back's heading, focused when the card turns to its back. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  /**
   * The back's height (DESIGN 5.7a): the front's measured height, capped to the visible area between the navigation
   * bar and the tab bar; undefined before the front was measured.
   */
  style: CSSProperties | undefined;
};

function reducedMotion(): boolean {
  return typeof window.matchMedia !== "function" || window.matchMedia(REDUCE_QUERY).matches;
}

/** Half of `--duration-sheet` in ms, read from the stylesheet. */
function halfTurnMs(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--duration-sheet").trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  return (raw.endsWith("ms") ? value : value * 1000) / 2;
}

function backStyle(frontHeight: number | null): CSSProperties | undefined {
  if (!frontHeight) return undefined;
  return {
    height: `min(${frontHeight}px, calc(100dvh - var(--spacing-navbar) - var(--spacing-tabbar) - env(safe-area-inset-top) - env(safe-area-inset-bottom)))`,
  };
}

export function FlipCard({ front, back }: { front: ReactNode; back: (controls: BackControls) => ReactNode }) {
  const id = useId();
  const [face, setFace] = useState<CardFace>("front");
  const [turning, setTurning] = useState(false);
  const [squeezed, setSqueezed] = useState(false);
  const [frontHeight, setFrontHeight] = useState<number | null>(null);
  const faceRef = useRef<CardFace>("front");
  const rootRef = useRef<HTMLDivElement>(null);
  const frontRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const recipeButtonRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<CardFace | null>(null);
  const timers = useRef<number[]>([]);

  const clearTimers = () => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  };

  const turn = useCallback(
    (to: CardFace, options: { focus: boolean; animate: boolean }) => {
      if (faceRef.current === to) return;
      faceRef.current = to;
      clearTimers();
      if (to === "back") {
        setFrontHeight(frontRef.current?.offsetHeight || null);
        window.dispatchEvent(new CustomEvent(BACK_EVENT, { detail: id }));
      }
      const half = options.animate ? halfTurnMs() : 0;
      // No motion token (no stylesheet) means no motion either.
      const instant = half <= 0 || reducedMotion();
      const root = rootRef.current;
      if (options.focus && root && root.getBoundingClientRect().top < 0) {
        root.scrollIntoView?.({ block: "start", behavior: instant ? "auto" : "smooth" });
      }
      const show = () => {
        focusNext.current = options.focus ? to : null;
        setFace(to);
      };
      if (instant) {
        setTurning(false);
        setSqueezed(false);
        show();
        return;
      }
      setTurning(true);
      setSqueezed(true);
      timers.current.push(
        window.setTimeout(() => {
          show();
          // The other face starts squeezed and opens once it has been drawn (two frames later).
          window.requestAnimationFrame(() =>
            window.requestAnimationFrame(() => {
              if (faceRef.current !== to) return;
              setSqueezed(false);
              // No transform once the turn ends: a transform would make the card the containing block of the
              // card menu and other fixed layers inside it.
              timers.current.push(window.setTimeout(() => setTurning(false), half));
            }),
          );
        }, half),
      );
    },
    [id],
  );

  // Focus follows the turn (DESIGN 5.7a): the back's heading, or the front's Recipe button.
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === "back") headingRef.current?.focus();
    else if (next === "front") recipeButtonRef.current?.focus();
  }, [face]);

  // One card shows its back at a time.
  useEffect(() => {
    const onBack = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) turn("front", { focus: false, animate: false });
    };
    window.addEventListener(BACK_EVENT, onBack);
    return () => window.removeEventListener(BACK_EVENT, onBack);
  }, [id, turn]);

  // Leaving Today (unmount, or a hidden Activity on a same-tab return) turns the card to its front, so a return never
  // shows an old recipe: the back is drawn again, and asks the server again, only on the next turn (DESIGN 5.7a).
  useEffect(
    () => () => {
      clearTimers();
      faceRef.current = "front";
      focusNext.current = null;
      setTurning(false);
      setSqueezed(false);
      setFace("front");
    },
    [],
  );

  const flip: CardFlip = {
    turnToBack: () => turn("back", { focus: true, animate: true }),
    recipeButtonRef,
  };
  const controls: BackControls = {
    turnToFront: () => turn("front", { focus: true, animate: true }),
    headingRef,
    style: backStyle(frontHeight),
  };
  const onFront = face === "front";
  return (
    <div ref={rootRef} data-face={face} className="scroll-mt-navbar">
      <div
        data-motion="card-flip"
        className={
          turning
            ? `transition-transform duration-[calc(var(--duration-sheet)/2)] ease-(--ease-standard) ${squeezed ? "scale-x-0" : "scale-x-100"}`
            : undefined
        }
      >
        <div ref={frontRef} hidden={!onFront} inert={!onFront} aria-hidden={!onFront || undefined}>
          <CardFlipContext.Provider value={flip}>{front}</CardFlipContext.Provider>
        </div>
        {/* Mounted only while it shows: every turn to the back asks the server again and starts on loading, so a
            recipe or My version drawn before a rule changed is never shown again (AC-08-26, AC-08-16). */}
        {!onFront && <div>{back(controls)}</div>}
      </div>
    </div>
  );
}
