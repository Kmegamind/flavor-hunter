import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { pageTitle } from "@/lib/site";

import { UiKitDemo } from "./ui-kit-demo";

export const metadata: Metadata = { title: pageTitle("UI kit"), robots: { index: false, follow: false } };

/**
 * Dev-only UI kit page (issue #35): every shared component from src/ui in its states, for e2e (axe scan, keyboard)
 * and for reviewers. Not part of the product: it is a 404 on the production deployment (Vercel sets
 * VERCEL_ENV=production there, at build and at run time) and shows everywhere else (local, CI, preview deployments).
 * It is public (no sign-in) and shows no user data.
 */
export default function DevUiPage() {
  if (process.env.VERCEL_ENV === "production") notFound();
  return <UiKitDemo />;
}
