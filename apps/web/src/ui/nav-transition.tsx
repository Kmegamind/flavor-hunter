"use client";

import { type ReactNode, ViewTransition } from "react";

import { NAV_TYPE } from "./nav-direction";

/**
 * The page wrapper's `update` classes per transition type: a navigation tagged push or pop slides (globals.css);
 * everything else (a tab switch, a refresh, a form action, a Suspense reveal) maps to "none", which starts no view
 * transition at all.
 */
export const NAV_TRANSITION_UPDATE = {
  [NAV_TYPE.push]: NAV_TYPE.push,
  [NAV_TYPE.pop]: NAV_TYPE.pop,
  default: "none",
} as const;

/**
 * Push/pop navigation motion (DESIGN 7, "System-style transitions"; issue 220). React's `<ViewTransition>` (React
 * 19.3, built into the Next.js App Router, no flag) wraps every page once, in the root layout. Next.js runs `<Link>`
 * and `router.push/replace` navigations as transitions, and `src/instrumentation-client.ts` tags each one with a
 * `nav-push` or `nav-pop` type when it moves along the screen stack (src/ui/nav-direction.ts). The wrapper then
 * "updates" and React starts a view transition with that class. Browser Back/Forward are history traversals, which
 * React never animates, so they stay instant.
 *
 * Its background is the screen background so the incoming snapshot is opaque and covers the outgoing one while it
 * slides. The tab bar is captured on its own (view-transition-name: tab-bar) and stays put.
 */
export function NavTransition({ children }: { children: ReactNode }) {
  return (
    <ViewTransition update={NAV_TRANSITION_UPDATE} default="none">
      <div data-nav-transition="" className="flex flex-1 flex-col bg-bg">
        {children}
      </div>
    </ViewTransition>
  );
}
