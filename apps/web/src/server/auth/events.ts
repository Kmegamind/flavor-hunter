import "server-only";

import type { SignInMethod } from "./callback";

/**
 * Sign-in analytics events (feature 09: `sign_up_completed`, `sign_in`, props `method`). No email, name or
 * free text: only the user id (the event envelope's owner) and the method.
 */
export type AuthEvent = {
  name: "sign_up_completed" | "sign_in";
  userId: string;
  props: { method: SignInMethod };
};

/** Where events go. Seam for issue #31: its `logEvent` helper is installed here once it exists. */
export type AuthEventSink = (event: AuthEvent) => Promise<void>;

let sink: AuthEventSink | null = null;

/** Installs the sink (or removes it with null). Until #31 wires `logEvent` in, events are not stored. */
export function setAuthEventSink(next: AuthEventSink | null): void {
  sink = next;
}

/** The Supabase user fields this module reads. */
export type SignedInUser = {
  id: string;
  email_confirmed_at?: string | null;
  last_sign_in_at?: string | null;
};

// Supabase Auth sets email_confirmed_at when the first email link or Google sign-in succeeds, in the same
// request that sets last_sign_in_at; later sign-ins move only last_sign_in_at.
const FIRST_SIGN_IN_WINDOW_MS = 60_000;

/** True when this sign-in created the account: its email was confirmed by this very sign-in. */
export function isFirstSignIn(user: Omit<SignedInUser, "id">): boolean {
  const confirmed = Date.parse(user.email_confirmed_at ?? "");
  const signedIn = Date.parse(user.last_sign_in_at ?? "");
  if (Number.isNaN(confirmed) || Number.isNaN(signedIn)) return false;
  return Math.abs(signedIn - confirmed) <= FIRST_SIGN_IN_WINDOW_MS;
}

export function authEventFor(user: SignedInUser, method: SignInMethod): AuthEvent {
  return {
    name: isFirstSignIn(user) ? "sign_up_completed" : "sign_in",
    userId: user.id,
    props: { method },
  };
}

/** Hands the event to the sink. Never throws: a lost event must not block sign-in. */
export async function recordAuthEvent(event: AuthEvent): Promise<void> {
  if (!sink) return;
  try {
    await sink(event);
  } catch (err) {
    console.error(`auth event ${event.name} was not recorded:`, err instanceof Error ? err.message : err);
  }
}
