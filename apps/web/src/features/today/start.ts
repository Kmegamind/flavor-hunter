/**
 * Arriving on Today with picks already loading: from the onboarding reveal's "Show my picks" (AC-01-23, Hungry
 * selected, AC-02-03) or from Swipe's "See new picks" (AC-03-18). The address carries `?start=<token>`; the Today
 * screen loads picks once per token and removes the param from the address, so a reload or a later visit opens Today
 * as usual. A new token per "See new picks" matters: the router may reuse a Today screen it kept (cacheComponents)
 * that already handled an earlier token, so only a changed token tells it to load again (issue 206).
 */
export const TODAY_START_PARAM = "start";

/** Where the reveal's "Show my picks" goes. */
export const TODAY_START_HREF = `/today?${TODAY_START_PARAM}=1`;

let counter = 0;

/** A start address with a token no earlier one used in this tab: Swipe's "See new picks". */
export function freshTodayStartHref(): string {
  counter += 1;
  return `/today?${TODAY_START_PARAM}=${Date.now().toString(36)}${counter.toString(36)}`;
}

/** The start token in the `start` search param, or null when Today opens as usual. */
export function todayStartToken(value: string | string[] | undefined): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
