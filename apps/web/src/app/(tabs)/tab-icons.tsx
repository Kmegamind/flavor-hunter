import { useId } from "react";

import type { TabId } from "./tabs";

/**
 * Tab bar icons in the SF Symbols style (DESIGN 5.15): fork.knife, rectangle.stack, person.crop.circle. Outline when
 * unselected, filled when selected. Drawn here on a 24-unit grid until the UI kit picks an open-source icon set;
 * they take the tab's text colour (currentColor) and the `--spacing-icon` size from the caller.
 */
export function TabIcon({ id, filled, className }: { id: TabId; filled: boolean; className?: string }) {
  const Icon = ICONS[id];
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Icon filled={filled} />
    </svg>
  );
}

type Shape = (props: { filled: boolean }) => React.ReactNode;

const ForkKnife: Shape = ({ filled }) => (
  <>
    {/* Fork: three tines joined by a rounded head, then the handle. */}
    <path d="M5 3v5.5a3 3 0 0 0 6 0V3" fill={filled ? "currentColor" : "none"} />
    <path d="M8 3v6M8 11.5V21" />
    {/* Knife: blade on the left of a straight spine. */}
    <path d="M18 21V3c-2.2 1.2-3.6 4.2-3.6 8 0 1.8.9 3 2.2 3H18" fill={filled ? "currentColor" : "none"} />
  </>
);

const RectangleStack: Shape = ({ filled }) => (
  <>
    <path d="M8 3h8M5.5 6h13" />
    <rect x="3" y="9" width="18" height="12" rx="2.5" fill={filled ? "currentColor" : "none"} />
  </>
);

const PersonCropCircle: Shape = ({ filled }) => {
  const mask = useId();
  if (!filled) {
    return (
      <>
        <circle cx="12" cy="12" r="9.2" />
        <circle cx="12" cy="10" r="3.2" />
        <path d="M6.2 18.6c1.3-2.3 3.4-3.6 5.8-3.6s4.5 1.3 5.8 3.6" />
      </>
    );
  }
  // Filled: a solid circle with the person cut out, so the bar shows through.
  return (
    <>
      <mask id={mask}>
        <rect width="24" height="24" fill="white" />
        <circle cx="12" cy="10" r="3.2" fill="black" />
        <path d="M6.2 18.6c1.3-2.3 3.4-3.6 5.8-3.6s4.5 1.3 5.8 3.6" fill="black" stroke="black" />
      </mask>
      <circle cx="12" cy="12" r="10" fill="currentColor" stroke="none" mask={`url(#${mask})`} />
    </>
  );
};

const ICONS: Record<TabId, Shape> = {
  today: ForkKnife,
  swipe: RectangleStack,
  "my-taste": PersonCropCircle,
};
