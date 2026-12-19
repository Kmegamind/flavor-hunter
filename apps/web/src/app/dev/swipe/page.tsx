import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { pageTitle } from "@/lib/site";

import { DevSwipe } from "./dev-swipe";

export const metadata: Metadata = { title: pageTitle("Swipe stack"), robots: { index: false, follow: false } };

/**
 * Dev-only Swipe stack page (issue #73): the real Swipe screen with made-up cards and an in-memory Swipe API, for the
 * e2e gesture, button, keyboard and Reduce Motion tests and for reviewers. Gated like /dev/card: a 404 on the
 * production deployment. Public; it reads no session, no database and no user data.
 */
export default function DevSwipePage() {
  if (process.env.VERCEL_ENV === "production") notFound();
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-readable flex-col px-margin pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <DevSwipe />
    </main>
  );
}
