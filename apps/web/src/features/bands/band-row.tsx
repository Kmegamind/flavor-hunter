"use client";

import { useEffect, useState } from "react";

import type { BandExtent, BandRowView } from "./model";
import { CHANGED, STILL_LEARNING } from "./wording";

/**
 * One tolerance band row (DESIGN 5.13; AC-05-05 to AC-05-09), a `<li>` for a grouped list. Read-only: the whole row
 * is one `role="img"` carrying the spoken label, with no handles, no hover or pressed state and nothing focusable.
 *
 * Line 1: name and, trailing, "Changed" (tint) or "Still learning" (secondary). Line 2: the track with the accent
 * comfort band (dashed edges at 60 % opacity while uncertain) and the tint sweet-spot marker. Line 3: end labels.
 *
 * Change animation (AC-05-07, DESIGN 7 motion 4): a changed row first draws the band and marker at the extent the
 * user last saw, then on the next frame moves them to the new one (`--duration-band`, `--ease-standard`, once). The
 * old extent stays as a dashed outline for the whole visit. Under Reduce Motion, globals.css cuts transitions to
 * 1 ms, so the band jumps and the outline still shows.
 */
export function BandRow({ row }: { row: BandRowView }) {
  const [settled, setSettled] = useState(row.previous === null);

  useEffect(() => {
    if (settled) return;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame?.(frame);
  }, [settled]);

  const at: BandExtent = settled || !row.previous ? row : row.previous;
  const caption = row.changed ? CHANGED : row.uncertain ? STILL_LEARNING : null;

  return (
    <li className="group/row px-4 py-3">
      <div role="img" aria-label={row.label} className="flex select-none flex-col">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-subheadline font-semibold text-label">{row.name}</span>
          {caption && (
            <span className={`text-caption-1 ${row.changed ? "text-tint" : "text-label-secondary"}`}>{caption}</span>
          )}
        </div>
        <div className="relative mt-2 flex h-band items-center">
          <span className="absolute inset-x-0 h-track rounded-capsule bg-fill" />
          {row.previous && (
            <span
              data-testid="band-previous"
              className="absolute h-band rounded-capsule border border-dashed border-label-secondary"
              style={extentStyle(row.previous)}
            />
          )}
          <span
            data-testid="band"
            className={`absolute h-band rounded-capsule bg-accent transition-[left,width] duration-(--duration-band) ease-standard ${
              row.uncertain ? "border-x border-dashed border-label-secondary opacity-60" : ""
            }`}
            style={extentStyle(at)}
          />
          <span
            data-testid="sweet-spot"
            className="absolute size-marker -translate-x-1/2 rounded-capsule bg-label ring-2 ring-surface transition-[left] duration-(--duration-band) ease-standard"
            style={{ left: percent(at.sweetSpot) }}
          />
        </div>
        <div className="mt-1 flex justify-between text-caption-1 text-label-secondary">
          <span>{row.ends[0]}</span>
          <span>{row.ends[1]}</span>
        </div>
      </div>
    </li>
  );
}

const percent = (x: number) => `${Math.round(x * 10_000) / 100}%`;

const extentStyle = (e: BandExtent) => ({ left: percent(e.low), width: percent(Math.max(0, e.high - e.low)) });
