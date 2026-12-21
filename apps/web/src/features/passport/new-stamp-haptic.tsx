"use client";

import { useEffect } from "react";

import { haptic } from "../../lib/haptic";

/** The new stamp's light haptic, 10 ms (AC-06-05, DESIGN 5.14 and 7), once as it fades in; nothing elsewhere. */
export const NEW_STAMP_HAPTIC_MS = 10;

export function NewStampHaptic() {
  useEffect(() => haptic(NEW_STAMP_HAPTIC_MS), []);
  return null;
}
