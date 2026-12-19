"use client";

import Link from "next/link";

import type { TodayPicksResult } from "../../../server/today/picks";
import { buttonClasses, ContentUnavailable, ErrorState } from "../../../ui";

/**
 * The Today states (issue #67; docs/features/02-today.md AC-02-12, AC-02-30, AC-02-31; 07-dietary-safety.md
 * AC-07-16; DESIGN 6.3 "Empty" and "Error"). The screen decides when each shows; these only render.
 *
 * The events (`today_empty`, `rules_empty_state`, `today_error`) are logged on the server, where the outcome is known
 * (src/server/today/states.ts).
 */

/** The My rules screen (feature 05, AC-05-14), pushed under the My Taste tab. */
import { MY_RULES_HREF } from "../../../lib/routes";

export { MY_RULES_HREF };

/**
 * Nothing fits the user's rules (AC-02-30, AC-07-16): replaces the mode toggle and the cards. Never a dish that
 * breaks a rule to fill the space; the only way forward is to review the rules.
 */
export function TodayEmptyState() {
  return (
    <ContentUnavailable title="Nothing fits all your rules right now">
      <Link href={MY_RULES_HREF} className={buttonClasses("bordered", "mt-4")}>
        Review my rules
      </Link>
    </ContentUnavailable>
  );
}

/** Picks failed to load (AC-02-31); the hunger control stays usable above it. */
export function TodayErrorState({ onRetry }: { onRetry: () => void }) {
  return (
    <ErrorState title="Couldn't load picks" message="Check your connection and try again." onRetry={onRetry} />
  );
}

/**
 * The note under the mode toggle (AC-02-12): when the user has a home but no home dish fits their rules, one line
 * says so; no tag is shown and no guarantee is claimed (the server sends no home slot). The words come from the
 * server (`home.note`, the engine's NO_HOME_DISH_NOTE).
 */
export function TodayHomeNote({ home }: { home: TodayPicksResult["home"] }) {
  if (home.status !== "no_eligible_home_dish" || !home.note) return null;
  return <p className="text-footnote text-label-secondary">{home.note}</p>;
}
