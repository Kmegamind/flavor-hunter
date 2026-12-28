/**
 * The email sign-in switch (AC-09-18): whether "Continue with email" and the email sign-in screen exist.
 *
 * Off only when `NEXT_PUBLIC_EMAIL_SIGN_IN` is exactly `off` (case-sensitive); unset, empty, `on` or any other value
 * -> on, in every environment, production included. The deployment environment plays no part. NEXT_PUBLIC_ values are
 * inlined at build, so a change needs a redeploy.
 */
export interface EmailSignInEnv {
  readonly NEXT_PUBLIC_EMAIL_SIGN_IN?: string;
}

export function emailSignInEnabled(
  env: EmailSignInEnv = {
    // Named explicitly so Next.js inlines the public value at build.
    NEXT_PUBLIC_EMAIL_SIGN_IN: process.env.NEXT_PUBLIC_EMAIL_SIGN_IN,
  },
): boolean {
  return env.NEXT_PUBLIC_EMAIL_SIGN_IN !== "off";
}
