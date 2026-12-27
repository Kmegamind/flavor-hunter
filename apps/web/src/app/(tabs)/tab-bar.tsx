"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { hideTabBadge, useLiveTabBadges } from "../../lib/tab-badge";

import { TabIcon } from "./tab-icons";
import { TABS, type TabId, isTabSelected, tabAccessibleName } from "./tabs";

/**
 * The tab bar (DESIGN 5.1, UITabBar): fixed to the bottom, `--color-bar` with backdrop blur and a top hairline,
 * three equal items (icon above a caption-2 label). The selected tab is tint with a filled icon and
 * `aria-current="page"`; the others are secondary with outline icons. Items are centred in the readable width.
 * During a push/pop slide (DESIGN 7) it is captured on its own (`view-transition-name: tab-bar`) and stays put.
 *
 * A tab in `badged` shows the badge: an 8 px accent dot at the icon's top-trailing corner, no number, and the tab's
 * accessible name gains ", new" (set as aria-label: hidden text in a separate element would read "My Taste , new").
 */
export function TabBar({ badged: stored = [] }: { badged?: readonly TabId[] }) {
  const pathname = usePathname();
  // Badges turned on in this browser since the shell rendered (a new stamp, AC-06-05); opening the tab clears them.
  const live = useLiveTabBadges();
  useEffect(() => {
    for (const tab of TABS) if (isTabSelected(pathname, tab.href)) hideTabBadge(tab.id);
  }, [pathname, live]);
  // A stored badge goes away once its tab is opened and stays away for this page load (AC-05-24); the server clears
  // the stored flag on that visit, so the next shell render agrees.
  const openTab = TABS.find((t) => isTabSelected(pathname, t.href))?.id;
  const [opened, setOpened] = useState<readonly TabId[]>([]);
  if (openTab && !opened.includes(openTab)) setOpened([...opened, openTab]);
  const badged = [
    ...stored.filter((id) => id !== openTab && !opened.includes(id)),
    ...live.filter((id) => id !== openTab),
  ];
  return (
    <nav
      aria-label="Tabs"
      // Hidden while a screen marks itself full-screen with `data-hides-tab-bar` (the batch recap, DESIGN 5.8a Bars).
      className="[body:has([data-hides-tab-bar])_&]:hidden fixed inset-x-0 bottom-0 z-10 [view-transition-name:tab-bar] border-t-(length:--spacing-hairline) border-separator bg-bar pb-[env(safe-area-inset-bottom)] backdrop-blur-bar"
    >
      <ul className="mx-auto flex h-tabbar max-w-readable">
        {TABS.map((tab) => {
          const selected = isTabSelected(pathname, tab.href);
          const badge = badged.includes(tab.id);
          return (
            <li key={tab.id} className="flex flex-1">
              <Link
                href={tab.href}
                aria-current={selected ? "page" : undefined}
                aria-label={badge ? tabAccessibleName(tab.label, true) : undefined}
                className={`relative flex min-h-touch flex-1 flex-col items-center justify-center gap-0.5 ${
                  selected ? "text-tint" : "text-label-secondary"
                }`}
              >
                <TabIcon id={tab.id} filled={selected} className="size-icon" />
                <span className="text-caption-2 font-medium">{tab.label}</span>
                {badge && (
                  <span
                    data-testid="tab-badge"
                    aria-hidden="true"
                    className="absolute top-1/2 left-1/2 ml-2 -mt-5 size-2 rounded-capsule bg-accent"
                  />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
