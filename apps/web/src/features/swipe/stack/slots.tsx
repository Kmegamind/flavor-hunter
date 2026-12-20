"use client";

import { ContentUnavailable } from "../../../ui";

/**
 * Stub slots of the Swipe screen (issue #73). Progress, Undo and the states live in ../progress and ../states (#74),
 * the detail sheet in ../detail (#81) and the Picks Refreshed sheet in ../refreshed (#82).
 */

/** Swipe could not load (no Supabase settings, or a failed read). */
export function UnavailableStub({ onRetry }: { onRetry: () => void }) {
  return (
    <ContentUnavailable title="Swipe isn't available right now" action={{ label: "Try again", onClick: onRetry }} />
  );
}
