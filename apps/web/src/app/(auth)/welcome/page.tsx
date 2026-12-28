import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";

import { PRIVACY_PATH } from "@/app/privacy/paths";
import { accountMessage } from "@/features/delete-account/welcome-message";
import { APP_NAME, pageTitle } from "@/lib/site";

import { signInWithGoogle } from "./actions";
import { emailSignInEnabled } from "./email-sign-in";
import { parseSignInErrorKind, signInErrorMessage } from "./sign-in-errors";

export const metadata: Metadata = { title: pageTitle("Welcome") };

/**
 * Welcome (DESIGN 6.1, AC-09-01, AC-09-04). Styled with design tokens only; the UI kit (#35) restyles the buttons
 * later. A plain footnote link opens the Privacy page (AC-09-16, issue 104). "Continue with email" shows only while
 * email sign-in is on (AC-09-18); with it off, Google stays in the same place and style.
 */
export default function WelcomePage({ searchParams }: PageProps<"/welcome">) {
  const email = emailSignInEnabled();
  return (
    <main className="mx-auto flex w-full max-w-readable flex-1 flex-col px-margin pb-4">
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
        <h1 className="text-large-title text-label">{APP_NAME}</h1>
        <p className="text-body text-label-secondary">Find what to eat tonight, picked for you.</p>
      </div>

      <div className="flex flex-col gap-3">
        <Suspense fallback={null}>
          <AccountMessage searchParams={searchParams} />
          <SignInErrorMessage searchParams={searchParams} />
        </Suspense>
        <form action={signInWithGoogle}>
          <button
            type="submit"
            className="flex h-button w-full items-center justify-center gap-2 rounded-capsule border border-separator bg-surface px-5 text-headline text-label"
          >
            <Image src="/auth/google-g.svg" alt="" width={20} height={20} className="size-5" unoptimized />
            Continue with Google
          </button>
        </form>
        {email && (
          <Link
            href="/welcome/email"
            className="flex h-button w-full items-center justify-center rounded-capsule bg-tint px-5 text-headline text-on-tint"
          >
            Continue with email
          </Link>
        )}
        <Link
          href={PRIVACY_PATH}
          className="flex min-h-touch items-center justify-center self-center px-2 text-footnote text-label-secondary"
        >
          Privacy
        </Link>
      </div>
    </main>
  );
}

/** The AC-09-04 message for `?error=<kind>`; reads the URL, so it renders per request inside Suspense. */
async function SignInErrorMessage({ searchParams }: Pick<PageProps<"/welcome">, "searchParams">) {
  const errorKind = parseSignInErrorKind((await searchParams).error);
  if (!errorKind) return null;
  return (
    <p role="alert" className="text-center text-footnote text-destructive">
      {signInErrorMessage(errorKind)}
    </p>
  );
}

/** After Delete account (AC-09-14, AC-09-15): `?account=deleted` or `?account=deletion-pending`. */
async function AccountMessage({ searchParams }: Pick<PageProps<"/welcome">, "searchParams">) {
  const message = accountMessage((await searchParams).account);
  if (!message) return null;
  return (
    <p
      role={message.error ? "alert" : "status"}
      className={`text-center text-footnote ${message.error ? "text-destructive" : "text-label-secondary"}`}
    >
      {message.text}
    </p>
  );
}
