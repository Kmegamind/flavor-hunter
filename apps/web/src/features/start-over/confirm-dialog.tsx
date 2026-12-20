"use client";

import { useEffect, useId, useRef, type KeyboardEvent } from "react";

/**
 * Confirmation dialog (DESIGN 5.9; UIAlertController `.alert`), used by Start over (AC-09-11) and Delete account
 * (AC-09-13). Centred, `--spacing-alert` wide, over the scrim; title headline and message footnote centred; Cancel
 * (headline weight, tint) and the destructive action side by side below a hairline. `role="alertdialog"`, focus starts
 * on Cancel, Tab stays inside, Escape cancels, and focus returns to the trigger on close. While `busy`, both buttons
 * are inert so the action cannot run twice.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const messageId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => {
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (!busy) onCancel();
    } else if (event.key === "Tab") {
      event.preventDefault();
      (document.activeElement === cancelRef.current ? confirmRef.current : cancelRef.current)?.focus();
    }
  }

  const buttonClass =
    "flex h-touch flex-1 items-center justify-center px-2 transition-opacity duration-(--duration-fast) active:opacity-70 aria-disabled:opacity-50";

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-margin">
      <div aria-hidden="true" className="absolute inset-0 bg-scrim transition-opacity duration-(--duration-base) starting:opacity-0" />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        aria-busy={busy || undefined}
        onKeyDown={onKeyDown}
        className="relative w-alert overflow-hidden rounded-card bg-surface transition-[opacity,scale] duration-(--duration-base) starting:scale-105 starting:opacity-0"
      >
        <div className="flex flex-col gap-1 px-4 pt-5 pb-4 text-center">
          <h2 id={titleId} className="text-headline text-label">
            {title}
          </h2>
          <p id={messageId} className="text-footnote text-label">
            {message}
          </p>
        </div>
        <div className="flex border-t-(length:--spacing-hairline) border-separator">
          <button
            ref={cancelRef}
            type="button"
            aria-disabled={busy || undefined}
            onClick={() => !busy && onCancel()}
            className={`${buttonClass} text-headline text-tint`}
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            aria-disabled={busy || undefined}
            onClick={() => !busy && onConfirm()}
            className={`${buttonClass} border-l-(length:--spacing-hairline) border-separator text-body text-destructive`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
