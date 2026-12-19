import { useSyncExternalStore } from "react";

/**
 * Tab badges turned on in this browser since the page loaded (AC-06-05): the tab bar is rendered on the server with
 * the stored badge (profiles.my_taste_badge), and a client action that sets the stored badge (Eat this creating a new
 * stamp) also calls showTabBadge so the dot appears at once, without reloading the shell. The tab bar hides a live
 * badge when its tab is opened.
 */

type Listener = () => void;

let live: readonly string[] = [];
const listeners = new Set<Listener>();

function set(next: readonly string[]) {
  live = next;
  for (const l of listeners) l();
}

export function showTabBadge(tab: string): void {
  if (!live.includes(tab)) set([...live, tab]);
}

export function hideTabBadge(tab: string): void {
  if (live.includes(tab)) set(live.filter((t) => t !== tab));
}

export function liveTabBadges(): readonly string[] {
  return live;
}

const EMPTY: readonly string[] = [];

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The live badges; none during server rendering. */
export function useLiveTabBadges(): readonly string[] {
  return useSyncExternalStore(subscribe, liveTabBadges, () => EMPTY);
}
