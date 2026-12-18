import "server-only";

import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

import { getPublicEnv } from "../env";
import { proxyRedirect } from "./proxy-rules";
import { routeAfterSignIn } from "./route-after-sign-in";

/**
 * The request proxy's work (src/proxy.ts): refresh the Supabase session cookies, then apply proxyRedirect. Without
 * Supabase settings (e.g. a build or test run with no stack) every request passes through unchanged.
 */
export async function handleSession(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request });

  let env;
  try {
    env = getPublicEnv();
  } catch {
    return response;
  }

  const supabase = createServerClient(env.supabaseUrl, env.supabasePublishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        for (const [key, value] of Object.entries(headers ?? {})) response.headers.set(key, value);
      },
    },
  });

  // Verifies the access token (refreshing it when needed). Do not put code between client creation and this call.
  let userId: string | null = null;
  try {
    const { data } = await supabase.auth.getClaims();
    userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  } catch {
    userId = null; // Auth unreachable: treat as signed out; protected pages send the visitor to /welcome.
  }

  const decision = proxyRedirect({ pathname: request.nextUrl.pathname, signedIn: userId !== null });
  if (!decision) return response;

  let target: string = "/welcome";
  if (decision === "after-sign-in") {
    const { data: profile } = await supabase
      .from("profiles")
      .select("onboarding_completed_at")
      .eq("user_id", userId!)
      .maybeSingle();
    target = routeAfterSignIn(profile);
  }

  // Keep any refreshed session cookies on the redirect.
  const redirect = NextResponse.redirect(new URL(target, request.nextUrl.origin));
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  return redirect;
}
