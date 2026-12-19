"use client";

import { useState } from "react";

import { Button, ListRow, ListSection, ToastProvider, useToast } from "../../ui";

import { clearBrowserData } from "./clear-browser-data";
import { PushedNavBar, SETTINGS_HREF } from "./nav";

export type AccountView = { email: string | null; method: "google" | "email" | null };
export type SignOut = () => Promise<{ ok: true } | { ok: false; errorCode: string }>;

export const SIGN_OUT_FAILED_TOAST = "Couldn't sign out. Try again.";
const METHOD_LABEL = { google: "Google", email: "Email link" } as const;

/** A full page load, so no screen of the signed-in user stays in the client router's memory. */
const leave = (path: string) => window.location.assign(path);

/**
 * Account (issue #92; feature 09 AC-09-06; DESIGN 6.9), pushed from Settings: the sign-in email, how the user signs
 * in, and a centred destructive "Sign out". Sign-out ends the session on the server (which logs `sign_out`), then
 * clears this browser's storage and loads the welcome screen, so no user data stays readable here.
 */
export function AccountScreen(props: { account: AccountView; signOut: SignOut; navigate?: (path: string) => void }) {
  return (
    <ToastProvider placement="bottom">
      <AccountBody {...props} />
    </ToastProvider>
  );
}

function AccountBody({
  account,
  signOut,
  navigate = leave,
}: {
  account: AccountView;
  signOut: SignOut;
  navigate?: (path: string) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function onSignOut() {
    setBusy(true);
    const result = await signOut().catch(() => ({ ok: false as const, errorCode: "sign_out_failed" }));
    if (!result.ok) {
      setBusy(false);
      toast.show({ message: SIGN_OUT_FAILED_TOAST });
      return;
    }
    await clearBrowserData();
    navigate("/welcome");
  }

  return (
    <>
      <PushedNavBar back={{ href: SETTINGS_HREF, label: "Settings" }} title="Account" />
      <div className="mt-4 flex flex-col gap-6 pb-6">
        <ListSection>
          {/* The address goes under the label: a long one would not fit as a trailing value on a phone. */}
          <ListRow title="Email" subtitle={<span className="break-all">{account.email ?? "Unknown"}</span>} />
          <ListRow
            title="Signed in with"
            trailing={{ value: account.method ? METHOD_LABEL[account.method] : "Unknown" }}
          />
        </ListSection>
        <div className="overflow-hidden rounded-card bg-surface">
          <Button variant="destructive" block disabled={busy} onClick={() => void onSignOut()}>
            Sign out
          </Button>
        </div>
      </div>
    </>
  );
}
