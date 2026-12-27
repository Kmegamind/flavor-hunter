import type { ReactNode } from "react";

import { PlaceMark } from "../../ui";

import { emptySlots, stampLabel, type StampView } from "./model";

/**
 * Passport stamps (DESIGN 5.14; AC-06-07, AC-06-10). A 4-column grid, gap 12 across and 16 down, cells centred.
 *
 * - Stamp: a `--spacing-stamp` circle on `--color-surface` with a 3 px accent ring and the place's flag (or the
 *   PlaceMark fallback); the name under it, at most 2 lines; a "×n" badge from 2 meals. One `img` with the spoken label
 *   "{dish}, {place}, eaten 3 times".
 * - Outline stamp (Want to try): the same circle with a 2 px dashed accent border, no fill, the flag at 50 %; a button.
 * - Empty slot: a faint dashed circle, hidden from screen readers.
 * - New stamp (first earned since the last My Taste visit; AC-06-05, audit A16): fades in, `--duration-base` on
 *   `--ease-standard`, from the first frame it is drawn, while its accent ring draws around it once (DESIGN 7 motion
 *   10 `stamp-in`, `--duration-stamp` on `--ease-emphasized`, issue 226): the ring is a decorative svg circle
 *   over the circle's (transparent) border, marked `data-motion="stamp-in"`. No spring, no press. Under Reduce Motion the global rule
 *   (globals.css) cuts both to 1 ms, so the stamp and its complete ring are simply there.
 */

const CELL = "flex min-w-0 flex-col items-center gap-1";
const NAME = "line-clamp-2 text-center text-caption-2 font-semibold text-label";
const FADE_IN = "transition-opacity duration-(--duration-base) ease-(--ease-standard) starting:opacity-0";

/** The grid; without a label it holds only empty slots and is hidden from screen readers. */
export function StampGrid({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <ul aria-label={label} aria-hidden={label ? undefined : true} className="grid grid-cols-4 gap-x-3 gap-y-4">
      {children}
    </ul>
  );
}

/**
 * The new stamp's ring: the same 3 px accent ring as a stroke over the circle's border box (the svg is moved out by
 * the 3 px border, `-top-0.75 -left-0.75`), turned so it starts drawing at the top; radius and width in globals.css.
 */
function DrawnRing() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-motion="stamp-in"
      fill="none"
      className="motion-stamp-in pointer-events-none absolute -top-0.75 -left-0.75 size-stamp -rotate-90 overflow-visible text-accent"
    >
      {/* r attribute: the same radius as a share of the stamp (36 - 1.5 of 72), for browsers without CSS `r`. */}
      <circle cx="50%" cy="50%" r="47.92%" stroke="currentColor" pathLength={1} />
    </svg>
  );
}

export function Stamp({ stamp }: { stamp: StampView }) {
  return (
    <li className={stamp.isNew ? `${CELL} ${FADE_IN}` : CELL} data-new={stamp.isNew ? "true" : undefined}>
      <div role="img" aria-label={stampLabel(stamp)} className={CELL}>
        <span
          data-part="stamp"
          className={`relative flex size-stamp items-center justify-center rounded-capsule border-3 bg-surface text-title-1 ${
            stamp.isNew ? "border-transparent" : "border-accent"
          }`}
        >
          {stamp.isNew && <DrawnRing />}
          <PlaceMark flag={stamp.place.flag} />
          {stamp.count >= 2 && (
            <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-capsule bg-label px-1 text-caption-2 font-bold text-surface">
              ×{stamp.count}
            </span>
          )}
        </span>
        <span aria-hidden="true" className={NAME}>
          {stamp.name}
        </span>
      </div>
    </li>
  );
}

export function OutlineStamp({
  name,
  place,
  onOpen,
}: {
  name: string;
  place: { readonly name: string; readonly flag: string | null };
  onOpen: () => void;
}) {
  return (
    <li className={CELL}>
      <button
        type="button"
        data-variant="outline"
        aria-label={`${name}, ${place.name}, want to try`}
        onClick={onOpen}
        className={`${CELL} min-h-touch`}
      >
        <span className="flex size-stamp items-center justify-center rounded-capsule border-2 border-dashed border-accent text-title-1">
          <PlaceMark flag={place.flag} className="opacity-50" />
        </span>
        <span aria-hidden="true" className={NAME}>
          {name}
        </span>
      </button>
    </li>
  );
}

/** Faint empty slots after `stamps` stamps: one row with none, else the rest of the last row (at most one row). */
export function EmptySlots({ stamps }: { stamps: number }) {
  return Array.from({ length: emptySlots(stamps) }, (_, i) => (
    <li key={`empty-${i}`} aria-hidden="true" className={CELL}>
      <span data-part="empty-slot" className="size-stamp rounded-capsule border border-dashed border-separator" />
    </li>
  ));
}
