/**
 * Which way a navigation moves in the screen stack (DESIGN 7, "System-style transitions"; issue 220). A push goes
 * one or more levels deeper and slides the new screen in from the trailing edge; a pop goes back up and slides it
 * out again; anything else (a tab switch, a sibling, a flow step, a route outside this map) does not slide.
 *
 * The stack is not the URL depth: Settings and Recipe live outside the tab group but are pushed from inside it, so
 * every screen that takes part has an explicit level here. `tab` marks a screen that belongs to one tab's stack;
 * moving between two different tabs' stacks is a tab switch, which never slides.
 */
export type NavDirection = "push" | "pop" | "none";

type StackEntry = { match: RegExp; level: number; tab?: "today" | "swipe" | "my-taste" };

const STACK: readonly StackEntry[] = [
  { match: /^\/today$/, level: 0, tab: "today" },
  { match: /^\/swipe$/, level: 0, tab: "swipe" },
  { match: /^\/my-taste$/, level: 0, tab: "my-taste" },
  { match: /^\/my-taste\/(passport|flavors|rules|lists\/[^/]+)$/, level: 1, tab: "my-taste" },
  { match: /^\/settings$/, level: 1 },
  { match: /^\/recipe\/[^/]+$/, level: 2 },
  { match: /^\/settings\/account$/, level: 2 },
  { match: /^\/privacy$/, level: 3 },
  { match: /^\/welcome$/, level: 0 },
  { match: /^\/welcome\/email$/, level: 1 },
];

function entry(pathname: string): StackEntry | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return STACK.find((e) => e.match.test(path));
}

export function navDirection(from: string, to: string): NavDirection {
  const a = entry(from);
  const b = entry(to);
  if (!a || !b) return "none";
  if (a.tab && b.tab && a.tab !== b.tab) return "none";
  if (b.level > a.level) return "push";
  if (b.level < a.level) return "pop";
  return "none";
}

/**
 * The React transition types (and view-transition classes, styled in globals.css as `::view-transition-old(.nav-push)`
 * and so on) for the two directions.
 */
export const NAV_TYPE = { push: "nav-push", pop: "nav-pop" } as const;

/**
 * The transition types to add to a navigation from `from` to `to`. Empty means the page wrapper keeps its "none"
 * class, so React names nothing and starts no view transition at all: no snapshot, no delay. History traversal
 * (browser Back/Forward) and Reduce Motion (DESIGN 7: no slide) always get none.
 */
export function navTransitionTypes(
  from: string,
  to: string,
  navigationType: "push" | "replace" | "traverse",
  reducedMotion: boolean,
): string[] {
  if (reducedMotion || navigationType === "traverse") return [];
  const direction = navDirection(from, to);
  return direction === "none" ? [] : [NAV_TYPE[direction]];
}
