import "server-only";

import { type EventStore, logEvent } from "../events/log-event";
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

/**
 * The event for this sign-in. `hasEarlierEvents`: the user already has rows in app_events, so this sign-in did
 * not create the account, whatever the timestamps say (a second sign-in can follow sign-up within seconds).
 */
export function authEventFor(user: SignedInUser, method: SignInMethod, hasEarlierEvents = false): AuthEvent {
  return {
    name: !hasEarlierEvents && isFirstSignIn(user) ? "sign_up_completed" : "sign_in",
    userId: user.id,
    props: { method },
  };
}

/**
 * Records this sign-in in public.app_events through logEvent (issue #31): `sign_up_completed` for the sign-in that
 * created the account, otherwise `sign_in`, with props `{ method }` only. Pass supabaseEventStore() of the signed-in
 * user's own client, so row level security applies. Never throws: a lost event must not block sign-in.
 */
export async function recordSignIn(store: EventStore, user: SignedInUser, method: SignInMethod): Promise<void> {
  let hasEarlierEvents = false;
  try {
    hasEarlierEvents = (await store.lastEvent(user.id)) !== null;
  } catch (err) {
    // Fall back to the timestamps alone.
    console.error("reading earlier events before sign-in failed:", err instanceof Error ? err.message : err);
  }
  const event = authEventFor(user, method, hasEarlierEvents);
  try {
    await logEvent(store, { userId: event.userId, eventName: event.name, props: event.props });
  } catch (err) {
    console.error(`auth event ${event.name} was not recorded:`, err instanceof Error ? err.message : err);
  }
}
