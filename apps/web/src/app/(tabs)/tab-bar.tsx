"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { TabIcon } from "./tab-icons";
import { TABS, type TabId, isTabSelected } from "./tabs";

/**
 * The tab bar (DESIGN 5.1, UITabBar): fixed to the bottom, `--color-bar` with backdrop blur and a top hairline,
 * three equal items (icon above a caption-2 label). The selected tab is tint with a filled icon and
 * `aria-current="page"`; the others are secondary with outline icons. Items are centred in the readable width.
 *
 * `badges` fills a tab's badge slot. The slot sits inside the label's text run, so a badge that renders visually
 * hidden text (", new") extends the tab's accessible name to "My Taste, new" (a separate flex item would add a
 * space: "My Taste , new"); its dot is positioned against the item, at the icon's corner.
 */
export function TabBar({ badges = {} }: { badges?: Partial<Record<TabId, ReactNode>> }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Tabs"
      className="fixed inset-x-0 bottom-0 z-10 border-t-(length:--spacing-hairline) border-separator bg-bar pb-[env(safe-area-inset-bottom)] backdrop-blur-bar"
    >
      <ul className="mx-auto flex h-tabbar max-w-readable">
        {TABS.map((tab) => {
          const selected = isTabSelected(pathname, tab.href);
          return (
            <li key={tab.id} className="flex flex-1">
              <Link
                href={tab.href}
                aria-current={selected ? "page" : undefined}
                className={`relative flex min-h-touch flex-1 flex-col items-center justify-center gap-0.5 ${
                  selected ? "text-tint" : "text-label-secondary"
                }`}
              >
                <TabIcon id={tab.id} filled={selected} className="size-icon" />
                <span className="text-caption-2 font-medium">
                  {tab.label}
                  {badges[tab.id]}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * A tab badge (DESIGN 5.1): an 8 px Mango dot at the icon's top-trailing corner, no number, and ", new" for screen
 * readers. Rendered inside a TabBar item.
 */
export function TabBadgeDot() {
  return (
    <>
      <span
        data-testid="tab-badge"
        aria-hidden="true"
        className="absolute top-1/2 left-1/2 ml-2 -mt-5 size-2 rounded-capsule bg-mango"
      />
      <span className="sr-only">, new</span>
    </>
  );
}
