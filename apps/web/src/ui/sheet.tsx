"use client";

import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Bottom sheet (DESIGN 5.9, UISheetPresentationController). Slides up over `--color-scrim`; `--color-surface`, top
 * corners `--radius-card`, grabber, title-2 header with an optional "Done" button. Detents: medium = half the
 * viewport, large = viewport minus the top safe area minus 10.
 *
 * Gestures and their buttons: drag the grabber or header up to go large, down to go medium or (from medium) to
 * close; the grabber is also a button that switches detents. Scrim tap, Escape and Done close it.
 * Focus moves into the sheet on open, Tab and Shift+Tab stay inside, and focus returns to the trigger on close.
 *
 * `hero`: the content opens with a full-bleed `--color-accent` hero band that starts at the sheet's top edge (Picks
 * Refreshed, DESIGN 6.6 step 3, 4.2.1 rule 2); the grabber and header sit over the band instead of above it, and the
 * grabber is drawn in `--color-on-accent` there (4.2.1 C3).
 */
export type SheetDetent = "medium" | "large";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** How far (in CSS pixels) a drag must travel to change detent or close. */
const DRAG_THRESHOLD = 60;
/** Movement below this is a tap, not a drag. */
const DRAG_SLOP = 4;

export function Sheet({
  open,
  onClose,
  title,
  detent: initialDetent = "medium",
  done = false,
  titleHidden = false,
  hero = false,
  labelledBy,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  detent?: SheetDetent;
  /** Keep the header title for screen readers only: the content draws its own title (Picks Refreshed, DESIGN 6.6). */
  titleHidden?: boolean;
  /** The id of a heading in the content that names the dialog instead of the header title (a re-ask, DESIGN 6.7). */
  labelledBy?: string;
  /** The content starts with a hero band at the sheet's top edge; the header overlays it (see above). */
  hero?: boolean;
  /** Show a trailing "Done" button in the header. */
  done?: boolean;
  children: ReactNode;
}) {
  // The portal needs document.body, so the sheet renders only in the browser (false during server rendering).
  const inBrowser = useSyncExternalStore(subscribeNothing, () => true, () => false);
  if (!open || !inBrowser) return null;
  return createPortal(
    <SheetPanel onClose={onClose} title={title} initialDetent={initialDetent} done={done} titleHidden={titleHidden} hero={hero} labelledBy={labelledBy}>
      {children}
    </SheetPanel>,
    document.body,
  );
}

const subscribeNothing = () => () => {};

function SheetPanel({
  onClose,
  title,
  initialDetent,
  done,
  titleHidden,
  hero,
  labelledBy,
  children,
}: {
  onClose: () => void;
  title: string;
  initialDetent: SheetDetent;
  done: boolean;
  titleHidden: boolean;
  hero: boolean;
  labelledBy?: string;
  children: ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [detent, setDetent] = useState<SheetDetent>(initialDetent);
  const [drag, setDrag] = useState<{ startY: number; dy: number } | null>(null);

  // Focus in on open; back to the trigger on close. Lock page scroll while open.
  useLayoutEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>(`[data-sheet-content] :is(${FOCUSABLE})`);
    (first ?? panel.current)?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !panel.current) return;
    const focusables = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const index = focusables.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    if (event.shiftKey) (index <= 0 ? last : focusables[index - 1]).focus();
    else (index === -1 || index === focusables.length - 1 ? first : focusables[index + 1]).focus();
  }

  const dragHandlers = {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if ((event.target as HTMLElement).closest("[data-sheet-done]")) return;
      setDrag({ startY: event.clientY, dy: 0 });
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (!drag) return;
      const dy = event.clientY - drag.startY;
      // Capture only once it is a real drag, so a plain tap still clicks the grabber button.
      if (Math.abs(dy) > DRAG_SLOP && !event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }
      setDrag({ ...drag, dy });
    },
    onPointerUp() {
      if (!drag) return;
      const { dy } = drag;
      setDrag(null);
      if (dy < -DRAG_THRESHOLD) setDetent("large");
      else if (dy > DRAG_THRESHOLD) {
        if (detent === "large") setDetent("medium");
        else onClose();
      }
    },
    onPointerCancel() {
      setDrag(null);
    },
  };

  return (
    <div className="fixed inset-0 z-30 flex h-dvh flex-col justify-end">
      <div
        data-testid="sheet-scrim"
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 bg-scrim transition-opacity duration-(--duration-sheet) ease-(--ease-sheet) starting:opacity-0"
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy ?? titleId}
        data-detent={detent}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={`relative mx-auto flex w-full max-w-readable flex-col rounded-t-card bg-surface ${hero ? "overflow-hidden" : ""} pb-[env(safe-area-inset-bottom)] outline-none transition-[height,translate] duration-(--duration-sheet) ease-(--ease-sheet) starting:translate-y-full ${
          detent === "large" ? "h-[calc(100%-env(safe-area-inset-top)-var(--spacing)*2.5)]" : "h-1/2"
        }`}
        style={drag && drag.dy > 0 ? { translate: `0 ${drag.dy}px`, transition: "none" } : undefined}
      >
        <div {...dragHandlers} className={`shrink-0 touch-none ${hero ? "absolute inset-x-0 top-0 z-10" : ""}`}>
          <button
            type="button"
            aria-label={detent === "large" ? "Collapse sheet" : "Expand sheet"}
            onClick={() => setDetent(detent === "large" ? "medium" : "large")}
            className="relative mx-auto flex h-4 w-touch items-start justify-center pt-1.25 before:absolute before:top-0 before:left-0 before:size-touch before:content-['']"
          >
            <span aria-hidden="true" className={`h-1.25 w-9 rounded-capsule ${hero ? "bg-on-accent" : "bg-separator"}`} />
          </button>
          <div className="flex min-h-touch items-center justify-between gap-2 px-4">
            <h2 id={titleId} className={titleHidden ? "sr-only" : "text-title-2 text-label"}>
              {title}
            </h2>
            {done && (
              <button
                type="button"
                data-sheet-done
                onClick={onClose}
                className="-mr-1 min-h-touch min-w-touch px-1 text-headline text-tint active:opacity-70"
              >
                Done
              </button>
            )}
          </div>
        </div>
        <div data-sheet-content className="min-h-0 flex-1 overflow-y-auto p-4">
          {children}
        </div>
      </div>
    </div>
  );
}
