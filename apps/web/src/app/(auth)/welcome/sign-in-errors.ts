/** Why sign-in did not work (AC-09-04). Carried as `?error=<kind>` on /welcome; never free text. */
export type SignInErrorKind = "expired" | "cancelled" | "failed";

const MESSAGES: Record<SignInErrorKind, string> = {
  expired: "That link has expired. Send a new one.",
  cancelled: "Sign-in was cancelled. Try again.",
  failed: "We couldn't sign you in. Try again.",
};

export function signInErrorMessage(kind: SignInErrorKind): string {
  return MESSAGES[kind];
}

/** Reads the `error` search param of /welcome; anything but a known kind is ignored. */
export function parseSignInErrorKind(value: string | string[] | undefined): SignInErrorKind | null {
  const v = Array.isArray(value) ? value[0] : value;
  return v === "expired" || v === "cancelled" || v === "failed" ? v : null;
}
