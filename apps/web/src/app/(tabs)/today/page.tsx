import type { Metadata } from "next";

import { pageTitle } from "@/lib/site";

export const metadata: Metadata = { title: pageTitle("Today") };

/**
 * Today tab (feature 02). A stub so the app shell has its three screens; the screen itself is built in issue 66.
 * Large title on its own row below the navigation bar row (DESIGN 5.1).
 */
export default function TodayPage() {
  return <h1 className="mt-2 pt-navbar text-large-title text-label">Today</h1>;
}
