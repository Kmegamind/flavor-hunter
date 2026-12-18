import { type NextRequest, NextResponse } from "next/server";

import {
  classifyCallbackError,
  classifyExchangeError,
  parseSignInMethod,
  welcomeErrorPath,
} from "@/server/auth/callback";
import { authEventFor, recordAuthEvent } from "@/server/auth/events";
import { supabaseEventStore } from "@/server/events/supabase-store";
import { routeAfterSignIn } from "@/server/auth/route-after-sign-in";
import { createServerSupabaseClient } from "@/server/supabase/server";

/**
 * Where Google and the email link come back to (AC-09-03, AC-09-04). Exchanges the one-time `code` for a session
 * (PKCE: the verifier cookie was set when sign-in started in this browser), records the sign-in event, then sends
 * the user to onboarding or Today. Any failure goes back to the welcome screen with a plain message. Redirects stay
 * on the origin of this request, so production, previews and localhost each keep their own session.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const to = (path: string) => NextResponse.redirect(new URL(path, request.nextUrl.origin));

  const providerError = classifyCallbackError(searchParams);
  if (providerError) return to(welcomeErrorPath(providerError));

  const code = searchParams.get("code");
  if (!code) return to(welcomeErrorPath("failed"));

  try {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error || !data.user) {
      console.error("sign-in code exchange failed:", error?.code ?? "no user");
      return to(welcomeErrorPath(error ? classifyExchangeError(error) : "failed"));
    }

    const method = parseSignInMethod(searchParams.get("method"));
    if (method) await recordAuthEvent(supabaseEventStore(supabase), authEventFor(data.user, method));

    // Row level security: the user reads only their own profile row (created at sign-up by a trigger).
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("onboarding_completed_at")
      .eq("user_id", data.user.id)
      .maybeSingle();
    if (profileError) console.error("profile lookup after sign-in failed:", profileError.code);

    return to(routeAfterSignIn(profile));
  } catch (err) {
    console.error("sign-in callback failed:", err instanceof Error ? err.message : err);
    return to(welcomeErrorPath("failed"));
  }
}
