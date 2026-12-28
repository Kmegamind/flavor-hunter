/**
 * The Google-only launch switch (AC-09-18): whether "Continue with email" and the email sign-in screen exist.
 *
 * `NEXT_PUBLIC_EMAIL_SIGN_IN` is `on` -> on, `off` -> off (exact, case-sensitive); unset or any other value -> off on
 * the production deployment (`VERCEL_ENV=production`) and on everywhere else (local, CI, previews). NEXT_PUBLIC_
 * values are inlined at build, so a change needs a redeploy.
 */
export interface EmailSignInEnv {
  readonly NEXT_PUBLIC_EMAIL_SIGN_IN?: string;
  readonly VERCEL_ENV?: string;
}

export function emailSignInEnabled(
  env: EmailSignInEnv = {
    // Named one by one so Next.js inlines the public value at build.
    NEXT_PUBLIC_EMAIL_SIGN_IN: process.env.NEXT_PUBLIC_EMAIL_SIGN_IN,
    VERCEL_ENV: process.env.VERCEL_ENV,
  },
): boolean {
  if (env.NEXT_PUBLIC_EMAIL_SIGN_IN === "on") return true;
  if (env.NEXT_PUBLIC_EMAIL_SIGN_IN === "off") return false;
  return env.VERCEL_ENV !== "production";
}
