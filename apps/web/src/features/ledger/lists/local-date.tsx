"use client";

import { useSyncExternalStore } from "react";

import { formatLedgerDate } from "../model";

const subscribe = () => () => {};

/**
 * A list row's date in the device's time zone. The server cannot know that zone, so the server render (and the first
 * client pass, which must match it) uses UTC; the browser then shows the local date.
 */
export function LocalDate({ iso }: { iso: string }) {
  const local = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return <time dateTime={iso}>{formatLedgerDate(iso, new Date(), local ? undefined : "UTC")}</time>;
}
