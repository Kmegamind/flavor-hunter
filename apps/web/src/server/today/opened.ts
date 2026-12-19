import "server-only";

import { logEvent, type EventStore } from "../events/log-event";

/**
 * `today_opened` (docs/features/02-today.md, analytics; issue #66): logged on the server each time the Today screen
 * is rendered for a signed-in user. `has_picks` says whether the screen opened with picks already on it; the screen
 * always opens on the hunger question for now, so the page passes false. Never throws.
 */
export async function recordTodayOpened(
  events: EventStore,
  userId: string,
  { hasPicks }: { hasPicks: boolean },
): Promise<boolean> {
  try {
    await logEvent(events, { userId, eventName: "today_opened", props: { has_picks: hasPicks } });
    return true;
  } catch (err) {
    console.error("today_opened was not recorded:", err instanceof Error ? err.message : err);
    return false;
  }
}
