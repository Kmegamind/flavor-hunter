import { createBrowserClient } from "@supabase/ssr";

/**
 * Public Supabase settings: safe to ship to the browser.
 *
 * The parser lives here (not in src/server/) so that the browser client can use it; the server
 * env module re-uses it. It never reads the secret key.
 */
export type PublicSupabaseEnv = {
  supabaseUrl: string;
  supabasePublishableKey: string;
};

export type EnvSource = Record<string, string | undefined>;

/** Thrown when an environment variable is missing or wrong. The message names variables, never values. */
export class EnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvError";
  }
}

// Prefixes of Supabase API keys (https://supabase.com/docs/guides/api/api-keys).
const PUBLISHABLE_PREFIX = "sb_publishable_";
const SECRET_PREFIX = "sb_secret_";

/** Returns the trimmed value, or undefined when the variable is unset or blank. */
export function readVar(source: EnvSource, name: string): string | undefined {
  const value = source[name]?.trim();
  return value ? value : undefined;
}

export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** The `role` claim of a legacy Supabase JWT key ("anon" or "service_role"), or undefined. */
function legacyJwtRole(value: string): string | undefined {
  const parts = value.split(".");
  if (parts.length !== 3) return undefined;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload: unknown = JSON.parse(atob(base64));
    if (payload && typeof payload === "object" && "role" in payload) {
      return typeof payload.role === "string" ? payload.role : undefined;
    }
  } catch {
    // Not a JWT: fall through.
  }
  return undefined;
}

/** A new publishable key, or a legacy anon JWT. */
export function isPublishableKey(value: string): boolean {
  return value.startsWith(PUBLISHABLE_PREFIX) || legacyJwtRole(value) === "anon";
}

/** A new secret key, or a legacy service_role JWT. Either bypasses row-level security. */
export function isSecretKey(value: string): boolean {
  return value.startsWith(SECRET_PREFIX) || legacyJwtRole(value) === "service_role";
}

/** Throws one EnvError that lists every missing variable, then every invalid one. */
export function throwIfProblems(missing: string[], invalid: string[]): void {
  const parts: string[] = [];
  if (missing.length > 0) parts.push(`missing: ${missing.join(", ")}`);
  parts.push(...invalid);
  if (parts.length > 0) {
    throw new EnvError(`Supabase environment is not configured (${parts.join("; ")}).`);
  }
}

/**
 * Validates the public Supabase settings. Pass the variables explicitly: in the browser, Next.js
 * only inlines `process.env.NEXT_PUBLIC_*` when the name is written out in full.
 */
export function parsePublicSupabaseEnv(source: EnvSource): PublicSupabaseEnv {
  const url = readVar(source, "NEXT_PUBLIC_SUPABASE_URL");
  const key = readVar(source, "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");

  const missing: string[] = [];
  const invalid: string[] = [];
  if (!url) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  else if (!isHttpUrl(url)) invalid.push("NEXT_PUBLIC_SUPABASE_URL is not an http(s) URL");
  if (!key) missing.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  else if (isSecretKey(key)) {
    invalid.push(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY holds a secret key; use the publishable key",
    );
  }
  throwIfProblems(missing, invalid);

  return { supabaseUrl: url!, supabasePublishableKey: key! };
}

/**
 * Supabase client for client components. Uses only the publishable key; what a user may read or
 * write is enforced by row-level security in the database.
 */
export function createBrowserSupabaseClient() {
  const env = parsePublicSupabaseEnv({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
  return createBrowserClient(env.supabaseUrl, env.supabasePublishableKey);
}
