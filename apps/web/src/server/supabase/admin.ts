import "server-only";

import { createClient } from "@supabase/supabase-js";

import { getServerEnv } from "../env";

/**
 * Supabase client with the secret key. It bypasses row-level security, so use it only in server
 * code that has already checked who the user is and what they may touch (for example account
 * deletion). Never return its results to a user without that check.
 */
export function createAdminClient() {
  const env = getServerEnv();
  return createClient(env.supabaseUrl, env.supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
