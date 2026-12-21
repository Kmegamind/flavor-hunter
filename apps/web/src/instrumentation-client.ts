import { addTransitionType } from "react";

import { navTransitionTypes } from "./ui/nav-direction";

/**
 * Client instrumentation (Next.js file convention). `onRouterTransitionStart` runs at the start of every App Router
 * navigation, inside the transition Next.js starts for it, so a type added here reaches React's `<ViewTransition>`:
 * a navigation one level deeper in the screen stack is tagged `nav-push`, one back up `nav-pop` (DESIGN 7; issue
 * 220; the page wrapper is src/ui/nav-transition.tsx). This covers every `<Link>` and `router.push/replace` without
 * touching them. The current path is still the old one here: the URL changes when the navigation commits.
 */
export function onRouterTransitionStart(url: string, navigationType: "push" | "replace" | "traverse") {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const to = new URL(url, window.location.href).pathname;
  for (const type of navTransitionTypes(window.location.pathname, to, navigationType, reducedMotion)) {
    addTransitionType(type);
  }
}
