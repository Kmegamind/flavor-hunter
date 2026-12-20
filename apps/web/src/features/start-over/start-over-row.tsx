"use client";

import { useState } from "react";

import { ListRow, ListSection, useToast } from "../../ui";
import { clearBrowserData } from "../settings/clear-browser-data";

import { ConfirmDialog } from "./confirm-dialog";

export type StartOver = () => Promise<{ ok: true } | { ok: false; errorCode: string }>;

export const START_OVER_TITLE = "Start over?";
export const START_OVER_MESSAGE = "This clears your taste, rules, lists and Passport. Your account stays.";
export const START_OVER_FAILED_TOAST = "Couldn't start over. Try again.";
export const ONBOARDING_PATH = "/onboarding";

/** A full page load, so no screen built from the old taste stays in the client router's memory. */
const leave = (path: string) => window.location.assign(path);

/**
 * Settings → Start over (issue 105; AC-09-11, AC-09-12): a destructive row that asks first. Confirming resets the
 * user's data on the server, clears this browser's copies (My Taste card, tips) and lands on onboarding step 1.
 * Must be inside a ToastProvider (Settings has one).
 */
export function StartOverRow({ startOver, navigate = leave }: { startOver: StartOver; navigate?: (path: string) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    const result = await startOver().catch(() => ({ ok: false as const, errorCode: "start_over_failed" }));
    if (!result.ok) {
      setBusy(false);
      setOpen(false);
      toast.show({ message: START_OVER_FAILED_TOAST });
      return;
    }
    await clearBrowserData();
    navigate(ONBOARDING_PATH);
  }

  return (
    <>
      <ListSection>
        <ListRow title={<span className="text-destructive">Start over</span>} onClick={() => setOpen(true)} />
      </ListSection>
      {open && (
        <ConfirmDialog
          title={START_OVER_TITLE}
          message={START_OVER_MESSAGE}
          confirmLabel="Start over"
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => setOpen(false)}
        />
      )}
    </>
  );
}
