import type { Metadata } from "next";
import Link from "next/link";

import { pageTitle } from "@/lib/site";

import { EmailSignInForm } from "./email-sign-in-form";

export const metadata: Metadata = { title: pageTitle("Sign in") };

/** Email sign-in (DESIGN 6.1, AC-09-02): pushed screen with inline title "Sign in". */
export default function EmailSignInPage() {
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
