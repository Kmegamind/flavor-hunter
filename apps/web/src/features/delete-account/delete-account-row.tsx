"use client";

import { useState } from "react";

import { ListRow, ListSection, useToast } from "../../ui";
import { clearBrowserData } from "../settings/clear-browser-data";
import { ConfirmDialog } from "../start-over/confirm-dialog";

import { DELETED_PARAM, PENDING_PARAM } from "./welcome-message";

export type DeleteAccount = () => Promise<{ ok: true } | { ok: false; errorCode: "deletion_pending" | "delete_failed" }>;

export const DELETE_TITLE = "Delete account?";
export const DELETE_MESSAGE = "This permanently deletes your account and everything in it. This can't be undone.";
export const DELETE_FAILED_TOAST = "Couldn't delete your account. Try again.";

/** A full page load, so nothing of the deleted account stays in the client router's memory. */
const leave = (path: string) => window.location.assign(path);

/**
 * Settings → Delete account (issue 106; AC-09-13 to AC-09-15). The row's tap opens the dialog; the dialog's
 * "Delete account" is the second tap. Then the server deletes everything and signs this browser out; the browser's
 * own storage is cleared and the welcome screen says what happened. When the server is still retrying, the account
 * is already blocked and signed out, so the user leaves too, with the keep-trying message. Only a deletion that never
 * started (no session) keeps the user here. Must be inside a ToastProvider (Settings has one).
 */
export function DeleteAccountRow({
  deleteAccount,
  navigate = leave,
}: {
  deleteAccount: DeleteAccount;
  navigate?: (path: string) => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    const result = await deleteAccount().catch(() => ({ ok: false as const, errorCode: "delete_failed" as const }));
    if (!result.ok && result.errorCode === "delete_failed") {
      setBusy(false);
      setOpen(false);
      toast.show({ message: DELETE_FAILED_TOAST });
      return;
    }
    await clearBrowserData();
    navigate(`/welcome?account=${result.ok ? DELETED_PARAM : PENDING_PARAM}`);
  }

  return (
    <>
      <ListSection>
        <ListRow title={<span className="text-destructive">Delete account</span>} onClick={() => setOpen(true)} />
      </ListSection>
      {open && (
        <ConfirmDialog
          title={DELETE_TITLE}
          message={DELETE_MESSAGE}
          confirmLabel="Delete account"
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => setOpen(false)}
        />
      )}
    </>
  );
}
