"use client";

import type { ReactNode } from "react";

import { Button } from "./button";
import { Icon, type IconName } from "./icons";

/**
 * Placeholders, empty and error views (DESIGN 5.12).
 *
 * `PlaceholderCard`: the shape of a card in `--color-fill` with a gentle 1.2 s pulse (static under Reduce Motion),
 * `aria-busy` and one visually hidden "Loading". `ContentUnavailable` (ContentUnavailableView): icon, title-3 title,
 * secondary message and an optional action. `ErrorState`: the same with a "Try again" action.
 */
export function PlaceholderCard({ lines = 3, tile = true }: { lines?: number; tile?: boolean }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-3 rounded-card bg-surface p-4">
      <span className="sr-only">Loading</span>
      <div aria-hidden="true" className="flex animate-[pulse_1.2s_ease-in-out_infinite] flex-col gap-3">
        {tile && <div className="h-tile-lg w-full rounded-control bg-fill" />}
        {Array.from({ length: lines }, (_, i) => (
          <div key={i} className={`h-3 rounded-control bg-fill ${i === 0 ? "w-2/3" : i === lines - 1 ? "w-1/2" : "w-full"}`} />
        ))}
      </div>
    </div>
  );
}

/** `busy`: the action is working (a retry loading); the button shows it and ignores taps (DESIGN 5.12). */
export type StateAction = { label: string; onClick: () => void; prominent?: boolean; busy?: boolean };

export function ContentUnavailable({
  icon = "tray",
  title,
  message,
  action,
  children,
}: {
  icon?: IconName;
  title: string;
  message?: ReactNode;
  /** Bordered by default; `prominent` when it is the only way forward. */
  action?: StateAction;
  children?: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-readable flex-1 flex-col items-center justify-center px-margin py-8 text-center">
      <Icon name={icon} className="size-12 text-label-secondary" strokeWidth={1.4} />
      <h2 className="mt-3 text-title-3 text-label">{title}</h2>
      {message && <p className="mt-1 text-subheadline text-label-secondary">{message}</p>}
      {action && (
        <Button
          variant={action.prominent ? "prominent" : "bordered"}
          onClick={action.onClick}
          disabled={action.busy}
          aria-busy={action.busy || undefined}
          className="mt-4"
        >
          {action.label}
        </Button>
      )}
      {children}
    </div>
  );
}

export function ErrorState({
  title = "Something went wrong",
  message = "We couldn't load this. Check your connection and try again.",
  onRetry,
  retrying = false,
}: {
  title?: string;
  message?: ReactNode;
  onRetry: () => void;
  /** Try again is loading: the button is busy and ignores taps. */
  retrying?: boolean;
}) {
  return (
    <ContentUnavailable
      icon="exclamationmark.triangle"
      title={title}
      message={message}
      action={{ label: "Try again", onClick: onRetry, busy: retrying }}
    />
  );
}
