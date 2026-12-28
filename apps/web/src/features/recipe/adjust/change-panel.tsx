"use client";

import { useId, useState, type KeyboardEvent } from "react";

import { Icon } from "../../../ui";

import {
  MAX_ADJUSTMENTS,
  QUICK_CHIPS,
  adjustmentLabel,
  parseChangeText,
  sameAdjustment,
  type Adjustment,
  type QuickChipId,
} from "./adjustments";

export const CHANGE_PLACEHOLDER = "Change anything…";
export const CHANGE_FAILED = "Couldn't make that change. Try again.";
export const TOO_MANY_CHANGES = `Up to ${MAX_ADJUSTMENTS} changes at a time. Remove one first.`;

/** "That would break your rules (Shellfish)." (AC-07-21). */
export function refusedMessage(rules: readonly string[]): string {
  return rules.length > 0 ? `That would break your rules (${rules.join(", ")}).` : "That would break your rules.";
}

/**
 * "Change anything…" (issue 102; DESIGN 6.4 item 4; AC-08-17, AC-07-21): a text field with a send button, the quick
 * chips, then the applied changes as removable chips, and an inline footnote when a change is refused or fails. The
 * screen does the work: `onAdd` resolves true when the change was applied (the field then clears). Nothing here
 * decides anything about rules; the server checks every change.
 */
export function ChangePanel({
  adjustments,
  busy,
  notice,
  onAdd,
  onRemove,
  onOriginal,
}: {
  adjustments: readonly Adjustment[];
  /** A changed recipe is being written: the controls wait. */
  busy: boolean;
  /** The refused or failed footnote, or null. */
  notice: string | null;
  onAdd: (change: Adjustment) => Promise<boolean>;
  onRemove: (change: Adjustment) => void;
  onOriginal: () => void;
}) {
  const [text, setText] = useState("");
  const noticeId = useId();

  async function send() {
    if (busy) return;
    const words = parseChangeText(text);
    if (words === null) return;
    if (await onAdd({ kind: "text", text: words })) setText("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void send();
  }

  function quick(id: QuickChipId) {
    if (id === "original") onOriginal();
    else void onAdd({ kind: "chip", chip: id });
  }

  const applied = (id: QuickChipId) =>
    id === "original" ? adjustments.length === 0 : adjustments.some((a) => sameAdjustment(a, { kind: "chip", chip: id }));

  return (
    <section className="flex flex-col gap-3">
      <div data-part="change-field" className="flex items-center gap-2 rounded-card bg-surface pl-4 pr-1">
        <input
          type="text"
          aria-label={CHANGE_PLACEHOLDER}
          aria-describedby={notice ? noticeId : undefined}
          placeholder={CHANGE_PLACEHOLDER}
          autoComplete="off"
          enterKeyHint="send"
          maxLength={200}
          value={text}
          readOnly={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          className="h-touch min-w-0 flex-1 bg-transparent text-body text-label outline-none placeholder:text-label-secondary"
        />
        <button
          type="button"
          aria-disabled={busy || parseChangeText(text) === null || undefined}
          onClick={() => void send()}
          className="flex min-h-touch items-center px-3 text-body font-semibold text-tint active:opacity-70 aria-disabled:text-label-secondary"
        >
          Send
        </button>
      </div>

      <div role="group" aria-label="Quick changes" className="flex flex-wrap gap-2 px-1">
        {QUICK_CHIPS.map(({ id, label }) => {
          const off = busy || applied(id);
          return (
            <button
              key={id}
              type="button"
              aria-disabled={off || undefined}
              onClick={() => {
                if (!off) quick(id);
              }}
              className="relative inline-flex h-control items-center rounded-capsule bg-tint-soft px-3 text-subheadline font-semibold text-tint active:opacity-70 aria-disabled:bg-fill aria-disabled:text-label-secondary before:absolute before:top-1/2 before:left-0 before:h-touch before:w-full before:-translate-y-1/2 before:content-['']"
            >
              {label}
            </button>
          );
        })}
      </div>

      {adjustments.length > 0 && (
        <ul aria-label="Your changes" className="flex flex-wrap gap-2 px-1">
          {adjustments.map((a) => {
            const label = adjustmentLabel(a);
            return (
              <li key={`${a.kind}:${label}`}>
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy) onRemove(a);
                  }}
                  className="relative inline-flex h-control max-w-full items-center gap-1.5 rounded-capsule bg-tint px-3 text-subheadline font-semibold text-on-tint active:opacity-70 aria-disabled:opacity-60 before:absolute before:top-1/2 before:left-0 before:h-touch before:w-full before:-translate-y-1/2 before:content-['']"
                >
                  <span className="truncate">{label}</span>
                  <Icon name="xmark" className="size-4" strokeWidth={2.2} />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {/* Always in the page so screen readers announce the footnote when it appears; hidden while empty. */}
      <p id={noticeId} role="status" className="flex items-center gap-1 px-1 text-footnote text-destructive empty:hidden">
        {notice && (
          <>
            <Icon name="exclamationmark.triangle" className="size-4" />
            {notice}
          </>
        )}
      </p>
    </section>
  );
}
