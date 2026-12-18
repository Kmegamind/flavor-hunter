import { Cards } from "@phosphor-icons/react/dist/ssr/Cards";
import { ForkKnife } from "@phosphor-icons/react/dist/ssr/ForkKnife";
import { UserCircle } from "@phosphor-icons/react/dist/ssr/UserCircle";

import type { TabId } from "./tabs";

const ICONS: Record<TabId, typeof Cards> = {
  today: ForkKnife,
  swipe: Cards,
  "my-taste": UserCircle,
};

/**
 * Tab bar icons (DESIGN 5.15) from Phosphor (owner decision 2026-12-18, issue 171): Today = fork and knife, Swipe = cards,
 * My Taste = user circle. Regular weight (outline) when unselected, fill weight when selected, as in the iOS tab bar.
 * From the package's SSR entry, so they need no React context. They take the tab's text colour (currentColor) and the
 * `--spacing-icon` size from the caller's class; `data-weight` names the variant drawn.
 */
export function TabIcon({ id, filled, className }: { id: TabId; filled: boolean; className?: string }) {
  const Icon = ICONS[id];
  const weight = filled ? "fill" : "regular";
  return (
    <Icon
      weight={weight}
      data-weight={weight}
      color="currentColor"
      aria-hidden="true"
      focusable="false"
      className={className}
    />
  );
}
