"use client";

import { useRef, useState } from "react";

import type { Segment } from "../../engine/today/rank-today";
import type { TodayPicksResult } from "../../server/today/picks";
import type { TodayMode } from "../../server/today/sessions";
import { SegmentedControl } from "../../ui";

import { defaultTodayMode } from "./default-mode";

/**
 * The Cook at home / Eat out toggle on Today (issue #68, docs/features/02-today.md AC-02-09, AC-02-10, AC-02-13;
 * DESIGN 6.3 item 7).
 *
 * - `useTodayMode`: the selected mode. A user who never tapped a segment starts on the default by day and time
 *   (./default-mode.ts, device local time); the first tap is remembered on the server (PUT /api/today/mode, which also
 *   logs mode_switched) and the Today page passes it back as `stored` on every later visit.
 * - `ModeControl`: the two segments; the segment holding the Taste of home pick gets the accent marker and the
 *   accessible label "has your taste of home pick" while it is not selected (the UI kit's SegmentedControl draws it).
 * - `homePickSegment`: where that pick is, or null. A user with no home never gets a marker (AC-02-13).
 */

/** Stores the tapped mode (PUT /api/today/mode). Throws when the server does not answer 2xx. */
export async function saveTodayMode(mode: TodayMode): Promise<void> {
  const response = await fetch("/api/today/mode", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  if (!response.ok) throw new Error(`today mode answered ${response.status}`);
}

export interface UseTodayModeOptions {
  /** The device clock (a stand-in in tests); read once, for the default. */
  readonly now: () => Date;
  /** The remembered choice from the server, or null when the user never tapped a segment. */
  readonly stored: TodayMode | null;
  /** Stand-in for PUT /api/today/mode in tests. */
  readonly save?: (mode: TodayMode) => Promise<void>;
}

export function useTodayMode({
  now,
  stored,
  save = saveTodayMode,
}: UseTodayModeOptions): readonly [TodayMode, (mode: TodayMode) => void] {
  const [mode, setMode] = useState<TodayMode>(() => stored ?? defaultTodayMode(now()));
  // What the server holds, so a repeated tap on the same segment is not stored (and logged) twice.
  const remembered = useRef<TodayMode | null>(stored);

  function choose(next: TodayMode) {
    setMode(next);
    if (remembered.current === next) return;
    remembered.current = next;
    // The screen follows the tap at once; a failed save only means the choice is not remembered this time.
    save(next).catch((err: unknown) => {
      if (remembered.current === next) remembered.current = null;
      console.warn("Today mode not remembered:", err instanceof Error ? err.message : err);
    });
  }

  return [mode, choose] as const;
}

/** The engine segment a mode shows: slots 1-3 for Cook at home, 4-6 for Eat out. */
export const segmentOf = (mode: TodayMode): Segment => (mode === "cook" ? "cook" : "eat");

/** The segment holding the Taste of home pick, or null (no picks yet, no home pick, or no home: AC-02-13). */
export function homePickSegment(result: TodayPicksResult | null): Segment | null {
  if (!result || result.home.status === "no_home") return null;
  return result.picks.find((p) => p.isHomePick)?.segment ?? null;
}

const SEGMENTS = [
  { value: "cook", label: "Cook at home", segment: "cook" },
  { value: "eat_out", label: "Eat out", segment: "eat" },
] as const;

export function ModeControl({
  value,
  onChange,
  homeSegment,
}: {
  value: TodayMode;
  onChange: (mode: TodayMode) => void;
  /** The segment holding the Taste of home pick (`homePickSegment`), or null for no marker. */
  homeSegment: Segment | null;
}) {
  return (
    <SegmentedControl
      label="Cook at home or eat out"
      segments={SEGMENTS.map(({ value: v, label, segment }) => ({ value: v, label, marker: segment === homeSegment }))}
      value={value}
      onChange={(v) => onChange(v === "eat_out" ? "eat_out" : "cook")}
    />
  );
}
