/** The three tabs of the app shell (DESIGN 5.1), in order. Icons are drawn in tab-icons.tsx. */
export const TABS = [
  { id: "today", label: "Today", href: "/today" },
  { id: "swipe", label: "Swipe", href: "/swipe" },
  { id: "my-taste", label: "My Taste", href: "/my-taste" },
] as const;

export type TabId = (typeof TABS)[number]["id"];

/** A tab is selected on its own screen and on screens pushed under it (e.g. /my-taste/passport). */
export function isTabSelected(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** A tab's accessible name: its label, plus ", new" while its badge shows (DESIGN 5.1). */
export function tabAccessibleName(label: string, badged: boolean): string {
  return badged ? `${label}, new` : label;
}
