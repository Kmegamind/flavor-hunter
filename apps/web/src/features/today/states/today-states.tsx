"use client";

import type { TodayPicksResult } from "../../../server/today/picks";
import { ContentUnavailable, ErrorState } from "../../../ui";

/**
 * STUB (issue #66) for the Today states (issue #67, AC-02-12, AC-02-30, AC-02-31). The screen renders these three
 * where the states belong; #67 replaces the bodies (Review my rules, today_empty / today_error, the no-home-dish
 * note) without touching the screen. Until then the empty and error states show their words only.
 */

/** Nothing fits the user's rules (AC-02-30); replaces the mode toggle and the cards. */
export function TodayEmptyState() {
  return <ContentUnavailable title="Nothing fits all your rules right now" />;
}

/** Picks failed to load (AC-02-31); the hunger control stays usable above it. */
export function TodayErrorState({ onRetry }: { onRetry: () => void }) {
  return (
    <ErrorState title="Couldn't load picks" message="Check your connection and try again." onRetry={onRetry} />
  );
}

/** The note under the mode toggle (AC-02-12): nothing until #67. */
export function TodayHomeNote(props: { home: TodayPicksResult["home"] }): null {
  void props;
  return null;
}
