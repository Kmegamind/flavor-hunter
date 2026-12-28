import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { pageTitle } from "@/lib/site";

import { emailSignInEnabled } from "../email-sign-in";
import { EmailSignInForm } from "./email-sign-in-form";

export const metadata: Metadata = { title: pageTitle("Sign in") };

/**
 * Email sign-in (DESIGN 6.1, AC-09-02): pushed screen with inline title "Sign in". With email sign-in off (AC-09-18)
 * a visit goes back to Welcome (coordinator default 2026-12-28).
 */
export default function EmailSignInPage() {
  if (!emailSignInEnabled()) redirect("/welcome");
  return (
    <main className="mx-auto flex w-full max-w-readable flex-1 flex-col px-margin">
      {/* Navigation bar with inline title; the UI kit's navigation bar (#35) replaces it. */}
      <header className="mb-4 grid h-navbar grid-cols-3 items-center">
        <Link href="/welcome" className="flex min-h-touch min-w-touch items-center justify-self-start text-body text-tint">
          Back
        </Link>
        <h1 className="justify-self-center text-headline text-label">Sign in</h1>
      </header>
      <EmailSignInForm />
    </main>
  );
}
