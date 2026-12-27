"use client";

import { useRef, type KeyboardEvent } from "react";

/**
 * Segmented control (DESIGN 5.3, UISegmentedControl): a `role="radiogroup"` of `role="radio"` segments. Only the
 * selected segment is in the tab order; arrow keys (and Home / End) move the selection and the focus, wrapping at
 * the ends. The selected pill slides with `--duration-base` (instant under Reduce Motion, via globals.css).
 *
 * `marker` (AC-02-10): an 8 px accent dot after the label while the segment is NOT selected; its accessible name then
 * gains ", has your taste of home pick".
 */
export type Segment = { value: string; label: string; marker?: boolean };

export const MARKER_TEXT = "has your taste of home pick";

export function SegmentedControl({
  label,
  segments,
  value,
  onChange,
}: {
  /** Accessible name of the group (not shown). */
  label: string;
  segments: readonly Segment[];
  value: string;
  onChange: (value: string) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = Math.max(
    0,
    segments.findIndex((s) => s.value === value),
  );

  function select(index: number) {
    const i = (index + segments.length) % segments.length;
    onChange(segments[i].value);
    refs.current[i]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const moves: Record<string, number> = {
      ArrowRight: selected + 1,
      ArrowDown: selected + 1,
      ArrowLeft: selected - 1,
      ArrowUp: selected - 1,
      Home: 0,
      End: segments.length - 1,
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    select(moves[event.key]);
  }

  return (
    <div role="radiogroup" aria-label={label} className="relative flex h-control rounded-control bg-fill p-0.5">
      {/* The sliding selected pill: one segment wide, moved by whole segment widths. */}
      <span
        aria-hidden="true"
        className="absolute inset-y-0.5 left-0.5 rounded-[calc(var(--radius-control)-var(--spacing)*0.5)] bg-segment-selected transition-transform duration-(--duration-base) ease-(--ease-standard)"
        style={{
          width: `calc((100% - var(--spacing)) / ${segments.length})`,
          transform: `translateX(${selected * 100}%)`,
        }}
      />
      {segments.map((segment, i) => {
        const isSelected = i === selected;
        const showMarker = !!segment.marker && !isSelected;
        // A hairline between two unselected neighbours.
        const separator = i > 0 && !isSelected && i - 1 !== selected;
        return (
          <button
            key={segment.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={isSelected}
            aria-label={showMarker ? `${segment.label}, ${MARKER_TEXT}` : undefined}
            tabIndex={isSelected ? 0 : -1}
            onClick={() => select(i)}
            onKeyDown={onKeyDown}
            className={`relative flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[calc(var(--radius-control)-var(--spacing)*0.5)] px-2 text-subheadline text-label before:absolute before:top-1/2 before:left-0 before:h-touch before:w-full before:-translate-y-1/2 before:content-[''] ${
              isSelected ? "font-semibold" : "font-normal"
            }`}
          >
            {separator && (
              <span aria-hidden="true" className="absolute top-1/2 left-0 h-4 w-hairline -translate-y-1/2 bg-separator" />
            )}
            <span className="truncate">{segment.label}</span>
            {showMarker && (
              <span data-testid="segment-marker" aria-hidden="true" className="size-2 shrink-0 rounded-capsule bg-accent" />
            )}
          </button>
        );
      })}
    </div>
  );
}
