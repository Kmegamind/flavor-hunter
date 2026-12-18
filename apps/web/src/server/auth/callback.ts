import "server-only";

import type { SignInErrorKind } from "@/app/(auth)/welcome/sign-in-errors";

/** How the user signed in; carried on the callback URL so the sign-in events can record it. */
export type SignInMethod = "google" | "email";

export const CALLBACK_PATH = "/auth/callback";
export const WELCOME_PATH = "/welcome";

export function parseSignInMethod(value: string | null | undefined): SignInMethod | null {
  return value === "google" || value === "email" ? value : null;
}

/**
 * The URL Supabase sends the user back to after Google or the email link. Built from the origin of the request
 * that started sign-in, so production, Vercel previews and localhost each come back to themselves. Supabase only
 * follows it when it matches the project's redirect allow-list.
 */
export function callbackUrl(origin: string, method: SignInMethod): string {
  const url = new URL(CALLBACK_PATH, origin);
  url.searchParams.set("method", method);
  return url.toString();
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function firstValue(value: string | null): string | undefined {
  const first = value?.split(",")[0]?.trim();
  return first ? first : undefined;
}

/**
 * The origin ("https://host") the browser used, from the request headers of a server action. Vercel sets
 * x-forwarded-host and x-forwarded-proto. Returns null when the host is missing or not a plain host[:port].
 */
export function requestOrigin(headers: Headers): string | null {
  const host = firstValue(headers.get("x-forwarded-host")) ?? firstValue(headers.get("host"));
  if (!host || !/^[A-Za-z0-9.\-[\]:]+$/.test(host)) return null;
  const forwarded = firstValue(headers.get("x-forwarded-proto"));
  const hostname = host.replace(/:\d+$/, "");
  const proto =
    forwarded === "http" || forwarded === "https" ? forwarded : LOCAL_HOSTS.has(hostname) ? "http" : "https";
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return null;
  }
}

/**
 * Reads the error Supabase Auth puts on the callback URL when sign-in did not work (AC-09-04): an expired or
 * already-used email link (`error_code=otp_expired`), a cancelled Google consent (`error=access_denied`), or
 * anything else. Null when there is no error.
 */
export function classifyCallbackError(params: URLSearchParams): SignInErrorKind | null {
  const error = params.get("error");
  const code = params.get("error_code");
  if (!error && !code) return null;
  if (code === "otp_expired" || code === "flow_state_expired") return "expired";
  if (error === "access_denied") return "cancelled";
  return "failed";
}

/** Maps a failed code exchange (auth error code, or a network error without one) to what the user is told. */
export function classifyExchangeError(err: { code?: string; message: string }): SignInErrorKind {
  return err.code === "otp_expired" || err.code === "flow_state_expired" ? "expired" : "failed";
}

export function welcomeErrorPath(kind: SignInErrorKind): string {
  return `${WELCOME_PATH}?error=${kind}`;
}
