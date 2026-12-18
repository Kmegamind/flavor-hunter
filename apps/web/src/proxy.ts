import type { NextRequest } from "next/server";

import { handleSession } from "@/server/auth/session";

/**
 * Request proxy (Next.js 16 `proxy.ts`, formerly middleware): keeps the Supabase session fresh and routes signed-in
 * users away from the welcome screen and signed-out visitors away from app screens (src/server/auth/proxy-rules.ts).
 * Pages and API routes still check the user themselves; this is a convenience, not the security boundary.
 */
export function proxy(request: NextRequest) {
  return handleSession(request);
}

export const config = {
  // Pages only: not API routes, the auth callback (it sets the session itself), Next.js assets or public files.
  matcher: ["/((?!api/|auth/callback|_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
