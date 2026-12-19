"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Whether the one-time Swipe tip shows (issue #74; AC-03-21). The server says when this is the user's first batch with
 * nothing swiped yet (`firstVisit`); this device remembers a tip that was seen (first action or Got it), so an undo
 * back to card 1 or a reload does not bring it back. Before hydration it reads as seen, so the server never draws it.
 */
export const TIP_SEEN_KEY = "fh.swipe.tip-seen";

const listeners = new Set<() => void>();
/** Storage blocked (private mode): remembered for this page only; the server's firstVisit ends it after a swipe. */
let seenInMemory = false;

function readSeen(): boolean {
  if (seenInMemory) return true;
  try {
    return window.localStorage.getItem(TIP_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useSwipeTip(firstVisit: boolean): { show: boolean; dismiss: () => void } {
  const seen = useSyncExternalStore(subscribe, readSeen, () => true);
  const dismiss = useCallback(() => {
    try {
      window.localStorage.setItem(TIP_SEEN_KEY, "1");
    } catch {
      seenInMemory = true;
    }
    listeners.forEach((l) => l());
  }, []);
  return { show: firstVisit && !seen, dismiss };
}
