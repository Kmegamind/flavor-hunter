"use client";

import { useId, useRef, useState } from "react";

import { ListRow, ListSection, ToastProvider, useToast } from "../../ui";

import { ACCOUNT_HREF, MY_TASTE_HREF, PRIVACY_HREF, PushedNavBar } from "./nav";

export type SaveDisplayName = (
  name: string,
) => Promise<{ ok: true; displayName: string | null } | { ok: false; errorCode: string }>;

export const SAVED_TOAST = "Saved.";
export const NAME_SAVE_FAILED_TOAST = "Couldn't save your name. Try again.";

/**
 * Settings (issue #92; feature 05 AC-05-23; DESIGN 6.9), pushed from My Taste. Groups: Name (a text field that saves
 * on blur, toast "Saved."); Account and Privacy (AC-09-16, issue 104); Start over; Delete account. Start over
 * (issue 105) and Delete account (issue 106) are built by their own issues: their rows are inert placeholders here.
 */
export function SettingsScreen(props: { initialName: string | null; save: SaveDisplayName }) {
  return (
    <ToastProvider placement="bottom">
      <SettingsBody {...props} />
    </ToastProvider>
  );
}

function SettingsBody({ initialName, save }: { initialName: string | null; save: SaveDisplayName }) {
  const toast = useToast();
  const nameId = useId();
  const [name, setName] = useState(initialName ?? "");
  const saved = useRef(initialName ?? "");

  async function commit() {
    if (name.trim() === saved.current) return;
    const result = await save(name).catch(() => ({ ok: false as const, errorCode: "save_failed" }));
    if (result.ok) {
      saved.current = result.displayName ?? "";
      setName(saved.current);
      toast.show({ message: SAVED_TOAST });
    } else {
      toast.show({ message: NAME_SAVE_FAILED_TOAST });
    }
  }

  return (
    <>
      <PushedNavBar back={{ href: MY_TASTE_HREF, label: "My Taste" }} title="Settings" />
      <div className="mt-4 flex flex-col gap-6 pb-6">
        <section className="flex flex-col">
          <h2 className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">
            <label htmlFor={nameId}>Name</label>
          </h2>
          <div className="rounded-card bg-surface px-4">
            <input
              id={nameId}
              type="text"
              autoComplete="given-name"
              placeholder="First name (optional)"
              maxLength={80}
              enterKeyHint="done"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => void commit()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              className="h-touch w-full bg-transparent text-body text-label outline-none placeholder:text-label-secondary"
            />
          </div>
        </section>

        <ListSection>
          <ListRow title="Account" href={ACCOUNT_HREF} trailing="chevron" />
          <ListRow title="Privacy" href={PRIVACY_HREF} trailing="chevron" />
        </ListSection>

        <ListSection>
          <ListRow title={<span className="text-destructive">Start over</span>} />
        </ListSection>

        <ListSection>
          <ListRow title={<span className="text-destructive">Delete account</span>} />
        </ListSection>
      </div>
    </>
  );
}
