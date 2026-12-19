/**
 * Arriving on Today from the onboarding reveal's "Show my picks" (AC-01-23): Today opens with Hungry selected and
 * picks already loading (AC-02-03). The reveal adds `?start=1`; the Today page reads it once and the screen removes it
 * from the address, so a reload or a later visit opens Today as usual.
 */
export const TODAY_START_PARAM = "start";

/** Where the reveal's "Show my picks" goes. */
export const TODAY_START_HREF = `/today?${TODAY_START_PARAM}=1`;

/** Whether the `start` search param asks Today to load picks at once. */
export function isTodayStart(value: string | string[] | undefined): boolean {
  return value === "1";
}
