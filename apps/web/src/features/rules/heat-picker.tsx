"use client";

import { useId } from "react";

import type { HeatLevel, NumbingSetting } from "../../engine/types";
import { Icon, ListRow, ListSection, SegmentedControl } from "../../ui";

import { HEAT_OPTIONS, NUMBING_OPTIONS } from "./rules";

/**
 * Heat: five single-select rows, Not spicy to Extra hot, each with 0-4 decorative chili icons before the checkmark
 * (AC-01-20, DESIGN 6.2 step 4, D4). Used by onboarding step 4 and My rules.
 */
export function HeatPicker({ value, onChange }: { value: HeatLevel; onChange: (heat: HeatLevel) => void }) {
  return (
    <ListSection header="Heat" selectionGroup="radio">
      {HEAT_OPTIONS.map((option) => (
        <ListRow
          key={option.value}
          title={
            <span className="flex items-center justify-between gap-3">
              {option.label}
              {option.chilis > 0 && (
                <span data-testid="chili" className="flex items-center text-chili">
                  {Array.from({ length: option.chilis }, (_, i) => (
                    <Icon key={i} name="pepper" className="size-4" />
                  ))}
                </span>
              )}
            </span>
          }
          selection={{
            kind: "radio",
            checked: option.value === value,
            onCheckedChange: () => onChange(option.value),
          }}
        />
      ))}
    </ListSection>
  );
}

/** Numbing: a segmented control No numbing · A little · Bring the tingle (AC-01-20, DESIGN 6.2 step 4). */
export function NumbingPicker({
  value,
  onChange,
}: {
  value: NumbingSetting;
  onChange: (numbing: NumbingSetting) => void;
}) {
  const headerId = useId();
  return (
    <section aria-labelledby={headerId} className="flex flex-col">
      <h2 id={headerId} className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">
        Numbing
      </h2>
      <SegmentedControl
        label="Numbing"
        segments={NUMBING_OPTIONS}
        value={value}
        onChange={(next) => onChange(next as NumbingSetting)}
      />
    </section>
  );
}
