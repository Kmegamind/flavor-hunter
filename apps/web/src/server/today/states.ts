import "server-only";

import type { UserRules } from "../../engine/types";
import { logEvent, type EventStore } from "../events/log-event";

/**
 * Events of the Today empty and error states (issue #67; docs/features/02-today.md AC-02-30, AC-02-31 and the
 * `today_empty` / `today_error` rows of its events table; 07-dietary-safety.md `rules_empty_state`).
 *
 * Logged on the server, where the outcome is known: an empty answer always shows the empty state, and a failed build
 * always shows the error state. A request that never reaches the server (no connection) cannot be logged. A lost
 * event never changes what the user sees, so both helpers swallow write failures.
 */

/** `today_empty.reason`: the user's rules (with the catalog) leave no eligible dish. */
export const TODAY_EMPTY_REASON = "no_eligible_dish";
/** `today_error.error_code` when the picks could not be built (the route answers 503). */
export const TODAY_ERROR_PICKS_UNAVAILABLE = "picks_unavailable";

/** `rules_empty_state.n_rules`: dietary rules plus skip terms. Heat and numbing are levels every user has. */
export function countRules(rules: UserRules): number {
  return rules.dietary.length + rules.skipTerms.length;
}

type Warn = (message: string) => void;

async function tryLog(events: EventStore, warn: Warn, input: Parameters<typeof logEvent>[1]): Promise<void> {
  try {
    await logEvent(events, input);
  } catch (error) {
    warn(`${input.eventName} not logged: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Nothing fits the user's rules on Today: `today_empty` and `rules_empty_state` (counts only, never which rules). */
export async function logTodayEmpty(
  events: EventStore,
  userId: string,
  rules: UserRules,
  engineVersion: string,
  warn: Warn,
): Promise<void> {
  await tryLog(events, warn, { userId, eventName: "today_empty", props: { reason: TODAY_EMPTY_REASON }, engineVersion });
  await tryLog(events, warn, {
    userId,
    eventName: "rules_empty_state",
    props: { surface: "today", n_rules: countRules(rules) },
    engineVersion,
  });
}

/** The picks could not be built: `today_error` with a code, never the internal message. */
export async function logTodayError(events: EventStore, userId: string, errorCode: string, warn: Warn): Promise<void> {
  await tryLog(events, warn, { userId, eventName: "today_error", props: { error_code: errorCode } });
}
