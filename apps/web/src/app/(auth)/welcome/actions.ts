"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { callbackUrl, requestOrigin, welcomeErrorPath } from "@/server/auth/callback";
import { createServerSupabaseClient } from "@/server/supabase/server";

import { normalizeEmail } from "./email/email-address";

/**
 * "Continue with Google" (AC-09-01, AC-09-03). Asks Supabase for the Google consent URL, with the callback on the
 * origin this request came from, and sends the browser there. The PKCE code verifier is kept in a cookie by the
 * Supabase server client; /auth/callback uses it to finish sign-in.
 */
export async function signInWithGoogle(): Promise<never> {
  let url: string | null = null;
  try {
    const origin = requestOrigin(await headers());
    if (origin) {
      const supabase = await createServerSupabaseClient();
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: callbackUrl(origin, "google") },
      });
      if (error) console.error("google sign-in could not start:", error.code ?? error.message);
      else url = data.url;
    }
  } catch (err) {
    console.error("google sign-in could not start:", err instanceof Error ? err.message : err);
  }
  redirect(url ?? welcomeErrorPath("failed"));
}

export type EmailLinkState =
  | { status: "idle" }
  | { status: "invalid"; email: string }
  | { status: "error"; email: string }
  | { status: "sent"; email: string };

/**
 * "Send link" on the email sign-in screen (AC-09-02). Checks the address again on the server, then asks Supabase to
 * email a sign-in link (it creates the account on first use). The link expires after 1 hour (Auth setting).
 */
export async function sendEmailLink(_prev: EmailLinkState, form: FormData): Promise<EmailLinkState> {
  const raw = String(form.get("email") ?? "");
  const email = normalizeEmail(raw);
  if (!email) return { status: "invalid", email: raw };

  try {
    const origin = requestOrigin(await headers());
    if (!origin) return { status: "error", email };
    const supabase = await createServerSupabaseClient();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: callbackUrl(origin, "email"), shouldCreateUser: true },
    });
    if (error) {
      // The code only (e.g. over_email_send_rate_limit), never the address.
      console.error("email link was not sent:", error.code ?? error.status);
      return { status: "error", email };
    }
  } catch (err) {
    console.error("email link was not sent:", err instanceof Error ? err.message : err);
    return { status: "error", email };
  }
  return { status: "sent", email };
}
