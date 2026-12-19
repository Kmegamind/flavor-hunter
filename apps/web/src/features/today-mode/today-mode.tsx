"use client";

import { useState } from "react";

import type { Segment } from "../../engine/today/rank-today";
import type { TodayMode } from "../../server/today/sessions";
import { SegmentedControl } from "../../ui";

/**
 * STUB (issue #66) for the Cook at home / Eat out toggle (issue #68, AC-02-09, AC-02-10). The Today screen gets the
 * selected mode from `useTodayMode` and renders `ModeControl`; #68 replaces both bodies here (default by day and
 * time, remembered choice, the Taste of home marker, mode_switched) without touching the screen. Until then the
 * mode starts on Cook at home and is not remembered.
 */

export function useTodayMode(): readonly [TodayMode, (mode: TodayMode) => void] {
  const [mode, setMode] = useState<TodayMode>("cook");
  return [mode, setMode] as const;
}

/** The engine segment a mode shows: slots 1-3 for Cook at home, 4-6 for Eat out. */
export const segmentOf = (mode: TodayMode): Segment => (mode === "cook" ? "cook" : "eat");

const SEGMENTS = [
  { value: "cook", label: "Cook at home" },
  { value: "eat_out", label: "Eat out" },
] as const;

export function ModeControl({ value, onChange }: { value: TodayMode; onChange: (mode: TodayMode) => void }) {
  return (
    <SegmentedControl
      label="Cook at home or eat out"
      segments={SEGMENTS}
      value={value}
      onChange={(v) => onChange(v === "eat_out" ? "eat_out" : "cook")}
    />
  );
}
