import { Suspense } from "react";

import { TabBarWithBadge } from "./my-taste-badge";
import { TabBar } from "./tab-bar";

/**
 * The tab-bar app shell (DESIGN 5.1) around Today, Swipe and My Taste. It owns the safe areas: top inset above the
 * content, side insets folded into the screen margin, and room at the bottom for the fixed tab bar plus the bottom
 * inset. From 600 px up the content is centred in `--spacing-readable`; the bar stays full width.
 * The bar is prerendered without a badge and replaced per request by the one that knows the user's badge. A screen
 * that hides the bar (sets `data-hides-tab-bar` on <body> while shown, the batch recap) gets the bottom inset only.
 */
export default function TabsLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <main className="mx-auto flex w-full max-w-readable flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[max(var(--spacing-margin),env(safe-area-inset-right))] pb-[calc(var(--spacing-tabbar)+env(safe-area-inset-bottom))] [body[data-hides-tab-bar]_&]:pb-[env(safe-area-inset-bottom)] pl-[max(var(--spacing-margin),env(safe-area-inset-left))]">
        {children}
      </main>
      <Suspense fallback={<TabBar />}>
        <TabBarWithBadge />
      </Suspense>
    </>
  );
}
