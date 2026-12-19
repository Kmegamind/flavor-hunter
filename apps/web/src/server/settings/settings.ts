import "server-only";

import { normalizeDisplayName } from "../../features/onboarding/flow/answers";
import type { SignInMethod } from "../auth/callback";
import { MAX_DISPLAY_NAME } from "../onboarding/flow";

/**
 * Settings on the server (issue #92; feature 05 AC-05-23, feature 09 AC-09-06): the display name, the account rows
 * and sign-out. Callers pass deps built on the signed-in user's own Supabase client, so row level security keeps
 * every write to the caller's own profile row.
 */
export interface SettingsDeps {
  setDisplayName(userId: string, name: string | null): Promise<void>;
  /** logEvent through the user's own event store; props are never sent for these events. */
  logEvent(userId: string, eventName: string): Promise<void>;
  /** Ends the Supabase session (clears the auth cookies). */
  signOut(): Promise<void>;
}

export type SaveDisplayNameResult =
  | { ok: true; displayName: string | null }
  | { ok: false; errorCode: "invalid_name" | "save_failed" };

/** Saves the name from the Settings field: trimmed, an empty field clears it, longer than the column allows is refused. */
export async function saveDisplayName(deps: SettingsDeps, userId: string, input: unknown): Promise<SaveDisplayNameResult> {
  if (typeof input !== "string") return { ok: false, errorCode: "invalid_name" };
  const name = normalizeDisplayName(input);
  if (name !== null && name.length > MAX_DISPLAY_NAME) return { ok: false, errorCode: "invalid_name" };
  try {
    await deps.setDisplayName(userId, name);
    return { ok: true, displayName: name };
  } catch (err) {
    console.error("the display name was not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
}

/** The Supabase Auth user fields the Account screen reads. */
export type AuthUserFields = { email?: string | null; app_metadata?: { provider?: string } | null };

export type AccountView = { email: string | null; method: SignInMethod | null };

/** The Account rows (AC-09-06): the sign-in email and how the user signs in (Google or an email link). */
export function accountOf(user: AuthUserFields): AccountView {
  const provider = user.app_metadata?.provider;
  return {
    email: user.email || null,
    method: provider === "google" || provider === "email" ? provider : null,
  };
}

export type SignOutResult = { ok: true } | { ok: false; errorCode: "sign_out_failed" };

/**
 * Signs the user out (AC-09-06). `sign_out` (feature 09, no props) is logged first, while the session can still
 * write the user's own event row; a lost event never blocks sign-out. The browser clears its own storage after this.
 */
export async function signOut(deps: SettingsDeps, userId: string): Promise<SignOutResult> {
  try {
    await deps.logEvent(userId, "sign_out");
  } catch (err) {
    console.error("sign_out was not recorded:", err instanceof Error ? err.message : err);
  }
  try {
    await deps.signOut();
    return { ok: true };
  } catch (err) {
    console.error("sign-out failed:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "sign_out_failed" };
  }
}
