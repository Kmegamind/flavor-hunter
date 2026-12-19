"use client";

import type { Hunger } from "../../../engine/today/rank-today";
import { SegmentedControl } from "../../../ui";

import { HUNGER_OPTIONS, helperLine, isHunger } from "./hunger";

const SEGMENTS = HUNGER_OPTIONS.map(({ value, label }) => ({ value, label }));

/**
 * "How hungry are you?" (DESIGN 6.3 items 1-3): the section label, the Peckish · Hungry · Starving segmented control
 * and the helper line of the selected level (AC-02-01, AC-02-02). Changing the level never reloads picks by itself
 * (AC-02-08): the screen only reads it on Show my picks / Refresh picks.
 */
export function HungerControl({ value, onChange }: { value: Hunger; onChange: (hunger: Hunger) => void }) {
  return (
    <section aria-labelledby="today-hunger-label" className="flex flex-col gap-2">
      <h2 id="today-hunger-label" className="text-headline text-label">
        How hungry are you?
      </h2>
      <SegmentedControl
        label="How hungry are you?"
        segments={SEGMENTS}
        value={value}
        onChange={(v) => {
          if (isHunger(v)) onChange(v);
        }}
      />
      <p className="text-footnote text-label-secondary">{helperLine(value)}</p>
    </section>
  );
}
