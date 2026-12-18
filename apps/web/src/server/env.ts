import "server-only";

import {
  EnvError,
  isHttpUrl,
  isPublishableKey,
  parsePublicSupabaseEnv,
  readVar,
  throwIfProblems,
  type EnvSource,
  type PublicSupabaseEnv,
} from "../lib/supabase-browser";

export { EnvError };
export type { PublicSupabaseEnv };

/** Server-only Supabase settings. The secret key bypasses row-level security: never send it to a browser. */
export type ServerSupabaseEnv = {
  supabaseUrl: string;
  supabaseSecretKey: string;
};

/**
 * Reads and checks the server Supabase settings. Call it inside a request (not at module load), so
 * `next build` works without the variables and a missing value fails the request that needs it.
 */
export function getServerEnv(source: EnvSource = process.env): ServerSupabaseEnv {
  const url = readVar(source, "NEXT_PUBLIC_SUPABASE_URL");
  const secret = readVar(source, "SUPABASE_SECRET_KEY");

  const missing: string[] = [];
  const invalid: string[] = [];
  if (!url) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  else if (!isHttpUrl(url)) invalid.push("NEXT_PUBLIC_SUPABASE_URL is not an http(s) URL");
  if (!secret) missing.push("SUPABASE_SECRET_KEY");
  else if (isPublishableKey(secret)) {
    invalid.push("SUPABASE_SECRET_KEY holds a publishable key; use the secret key");
  }
  throwIfProblems(missing, invalid);

  return { supabaseUrl: url!, supabaseSecretKey: secret! };
}

/** The public settings, read on the server (same checks as the browser client). */
export function getPublicEnv(source: EnvSource = process.env): PublicSupabaseEnv {
  return parsePublicSupabaseEnv(source);
}
