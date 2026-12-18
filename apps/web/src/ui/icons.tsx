/**
 * UI kit icons in the SF Symbols style (DESIGN 5.15), drawn inline on a 24-unit grid until an open-source icon set
 * is chosen (see the #35 notes for sprint close). Names follow SF Symbols so a later swap is a mechanical rename.
 * Icons take the text colour (currentColor) and are `1em` unless the caller passes a size class.
 */
export type IconName =
  | "chevron.right"
  | "checkmark"
  | "exclamationmark.triangle"
  | "fork.knife"
  | "tray"
  | "plus";

const PATHS: Record<IconName, React.ReactNode> = {
  "chevron.right": <path d="M9 5l7 7-7 7" />,
  checkmark: <path d="M5 12.5l4.5 4.5L19 7" />,
  "exclamationmark.triangle": (
    <>
      <path d="M10.3 4.2L2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z" />
      <path d="M12 9.5v4.5M12 17.5v.01" />
    </>
  ),
  "fork.knife": (
    <>
      <path d="M5 3v5.5a3 3 0 0 0 6 0V3M8 3v6M8 11.5V21" />
      <path d="M18 21V3c-2.2 1.2-3.6 4.2-3.6 8 0 1.8.9 3 2.2 3H18" />
    </>
  ),
  tray: (
    <>
      <path d="M3 13l2.5-8h13L21 13v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
      <path d="M3 13h5l1.5 2.5h5L16 13h5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
};

export function Icon({ name, className = "", strokeWidth = 1.8 }: { name: IconName; className?: string; strokeWidth?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      // 1em by default (the adjacent text size); a size class from the caller wins over these attributes.
      width="1em"
      height="1em"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className}`.trim()}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[name]}
    </svg>
  );
}
