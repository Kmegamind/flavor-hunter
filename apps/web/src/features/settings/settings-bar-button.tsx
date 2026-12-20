import Link from "next/link";

import { SETTINGS_HREF } from "./nav";

export { SETTINGS_HREF };

/**
 * My Taste's trailing bar button (DESIGN 6.8, AC-05-23): a text bar button "Settings" in tint (DESIGN 5.2 allows a
 * text or an icon bar button; the UI kit has no gear icon yet). It fills the navigation bar row above the large
 * title and takes no height of its own, so the title stays where it was; it is stacked above the title, whose top
 * padding covers that row.
 */
export function SettingsBarButton() {
  return (
    <div className="relative z-10 -mb-navbar flex h-navbar items-center justify-end">
      <Link href={SETTINGS_HREF} className="-mr-2 flex min-h-touch min-w-touch items-center justify-center px-2 text-body text-tint">
        Settings
      </Link>
    </div>
  );
}
