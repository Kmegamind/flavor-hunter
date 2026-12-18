import "server-only";

import { connection } from "next/server";

import { hasMyTasteBadge } from "@/server/badge/my-taste-badge";
import { getPublicEnv } from "@/server/env";
import { createServerSupabaseClient } from "@/server/supabase/server";

import { TabBar } from "./tab-bar";

/**
 * The tab bar with the My Taste badge (DESIGN 5.1; AC-03-19, AC-05-24, AC-06-05), fed by `profiles.my_taste_badge`
 * (src/server/badge/my-taste-badge.ts). It reads the signed-in user's session, so it always renders per request;
 * the layout wraps it in Suspense with the badge-less bar as the fallback, and the rest of the shell is prerendered.
 */
export async function TabBarWithBadge() {
  await connection(); // per request, whatever the build-time environment
  return <TabBar badged={(await myTasteBadgeIsOn()) ? ["my-taste"] : []} />;
}

/**
 * The badge is a hint, not content: without Supabase settings, without a signed-in user, or when the read fails,
 * it is off and the tab bar still works.
 */
async function myTasteBadgeIsOn(): Promise<boolean> {
  try {
    getPublicEnv();
  } catch {
    return false;
  }
  try {
    const supabase = await createServerSupabaseClient();
    const { data } = await supabase.auth.getClaims();
    const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
    return userId !== null && (await hasMyTasteBadge(supabase, userId));
  } catch {
    return false;
  }
}
