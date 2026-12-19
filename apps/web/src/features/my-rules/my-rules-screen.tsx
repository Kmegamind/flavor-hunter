"use client";

import Link from "next/link";
import { useRef, useState } from "react";

import { Icon, ToastProvider, useToast } from "../../ui";
import { HeatPicker, NumbingPicker } from "../rules/heat-picker";
import { RulePicker } from "../rules/rule-picker";
import { SkipTermsField } from "../rules/skip-terms-field";
import type { MyRulesSettings } from "./summary";

/**
 * My rules (issue #89; feature 05 AC-05-14, AC-05-16; DESIGN 6.9): a pushed screen under My Taste with the same
 * controls as onboarding steps 3 and 4 (src/features/rules/). Each change is saved at once with the whole setting
 * and confirmed by a toast; a change that loosens the rules says the picks update on the next refresh. Saves run
 * one after another, so the last change always wins; a failed save puts the controls back to what is stored.
 */

export const SAVED_TOAST = "Saved.";
export const SAVED_NEXT_REFRESH_TOAST = "Saved. Your picks update on the next refresh.";
export const SAVE_FAILED_TOAST = "Couldn't save that. Try again.";

/** The server action (./actions.ts), passed in so the screen is tested without a server. */
export type SaveMyRules = (
  next: MyRulesSettings,
) => Promise<{ ok: true; settings: MyRulesSettings; loosened: boolean } | { ok: false; errorCode: string }>;

export function MyRulesScreen({ initial, save }: { initial: MyRulesSettings; save: SaveMyRules }) {
  return (
    <ToastProvider>
      <MyRulesBody initial={initial} save={save} />
    </ToastProvider>
  );
}

function MyRulesBody({ initial, save }: { initial: MyRulesSettings; save: SaveMyRules }) {
  const toast = useToast();
  const [settings, setSettings] = useState(initial);
  const confirmed = useRef(initial);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);

  function change(patch: Partial<MyRulesSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    const request = ++latest.current;
    queue.current = queue.current.then(async () => {
      let result: Awaited<ReturnType<SaveMyRules>> | null = null;
      try {
        result = await save(next);
      } catch {
        result = null;
      }
      if (result?.ok) {
        confirmed.current = result.settings;
        toast.show({ message: result.loosened ? SAVED_NEXT_REFRESH_TOAST : SAVED_TOAST });
      } else {
        // Only the newest change decides what the controls show; an older failure is covered by the newer save.
        if (request === latest.current) setSettings(confirmed.current);
        toast.show({ message: SAVE_FAILED_TOAST });
      }
    });
    return queue.current;
  }

  return (
    <>
      <header className="grid h-navbar grid-cols-3 items-center">
        <Link
          href="/my-taste"
          className="-ml-2 flex min-h-touch min-w-touch items-center gap-1 justify-self-start text-body text-tint"
        >
          <Icon name="chevron.right" className="size-5 rotate-180" />
          My Taste
        </Link>
        <h1 className="justify-self-center whitespace-nowrap text-headline text-label">My rules</h1>
      </header>
      <div className="mt-4 flex flex-col gap-6 pb-6">
        <RulePicker selected={settings.rules} onChange={(rules) => change({ rules })} />
        <SkipTermsField terms={settings.skipTerms} onChange={(skipTerms) => change({ skipTerms })} />
        <HeatPicker value={settings.heat} onChange={(heat) => change({ heat })} />
        <NumbingPicker value={settings.numbing} onChange={(numbing) => change({ numbing })} />
      </div>
    </>
  );
}
