"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { Button, ListRow, ListSection } from "../../ui";
import { versionName, type IngredientOptionView, type PickerApi, type VersionOptionView } from "./api";

/**
 * The shared picker sheet (issue 282; DESIGN 5.9a; docs/features/12-taste-model.md AC-12-05, AC-12-30, AC-12-32).
 * One component for both picker chips on every surface: "Has something I don't eat" (`mode="ingredient"`, the dish's
 * ingredient rows) and "Not the version I know" (`mode="version"`, the other versions that pass the user's rules).
 *
 * A medium sheet stacked over its opener: leading Cancel, title-2, one inset grouped list. Tapping a row is the
 * confirmation: the picker writes the pick itself (on every surface but the Swipe recap, whose picks wait for Done:
 * `deferred`) and calls `onPicked` only after the write succeeded; a failed write keeps the sheet open, records
 * nothing and says "Couldn't save. Try again.". Cancel, the
 * scrim and Escape close it with nothing recorded (`onCancel`). With no other version that fits, it says "No other
 * version fits your rules." and closing records nothing (AC-12-30). Nothing on it is a number or score (AC-04-14).
 */

export type PickerMode = "ingredient" | "version";

export type PickerPick =
  | { readonly kind: "ingredient"; readonly term: string; readonly ingredient: string }
  | {
      readonly kind: "version";
      readonly versionId: string;
      readonly choiceId: string;
      readonly name: string;
      readonly variantLabel: string | null;
      readonly versionNote?: string | null;
    };

const TITLE: Readonly<Record<PickerMode, string>> = {
  ingredient: "What don't you eat?",
  version: "Which version do you know?",
};

type Options =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "ingredient"; readonly rows: readonly IngredientOptionView[] }
  | { readonly kind: "version"; readonly rows: readonly VersionOptionView[] };

export function DishPicker({
  mode,
  versionId,
  api,
  onPicked,
  onCancel,
  deferred = false,
}: {
  mode: PickerMode;
  /** The version the picker is about: its ingredients, or the other versions of its concept. */
  versionId: string;
  api: PickerApi;
  onPicked: (pick: PickerPick) => void;
  onCancel: () => void;
  /**
   * The Swipe recap (03 open question 6, issue 249): the pick is not written here; the caller sends it with "Done".
   * A deferred version pick has no `choiceId` (empty).
   */
  deferred?: boolean;
}) {
  const titleId = useId();
  const emptyId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [options, setOptions] = useState<Options>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** False while the sheet slides in: the rows stay laid out but hidden, so nothing is tapped or measured mid-motion. */
  const [arrived, setArrived] = useState(false);

  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const seconds = getComputedStyle(el)
      .transitionDuration.split(",")
      .map((d) => (d.trim().endsWith("ms") ? parseFloat(d) / 1000 : parseFloat(d)))
      .filter(Number.isFinite);
    const ms = Math.max(0, ...seconds) * 1000;
    const done = () => setArrived(true);
    // Only the panel's own slide counts: a child's transition (a button's opacity) bubbles up here too.
    const onEnd = (event: TransitionEvent) => {
      if (event.target === el) done();
    };
    el.addEventListener("transitionend", onEnd);
    // The fallback covers a transition that never runs (Reduce Motion, a test DOM).
    const timer = setTimeout(done, ms > 0 ? ms + 50 : 0);
    return () => {
      clearTimeout(timer);
      el.removeEventListener("transitionend", onEnd);
    };
  }, []);

  useEffect(() => {
    let live = true;
    const load =
      mode === "ingredient"
        ? api.ingredients(versionId).then((rows): Options => ({ kind: "ingredient", rows }))
        : api.versions(versionId).then((rows): Options => ({ kind: "version", rows }));
    load
      .then((loaded) => live && setOptions(loaded))
      .catch(() => live && setOptions({ kind: "failed" }));
    return () => {
      live = false;
    };
  }, [api, mode, versionId]);

  // Focus back to the chip that opened it on close (DESIGN 5.9a). Page scroll is already locked by the opener's sheet.
  useLayoutEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => {
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  // Focus the first row (or Cancel when there is none) once the list is in.
  useEffect(() => {
    if (options.kind === "loading" || !arrived) return;
    const first = panel.current?.querySelector<HTMLElement>("[data-picker-list] button");
    (first ?? panel.current?.querySelector<HTMLElement>("[data-picker-cancel]"))?.focus();
  }, [options.kind, arrived]);

  async function pick(write: () => Promise<PickerPick>) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      onPicked(await write());
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // The picker's keys stay here: the opener's sheet (its parent in the React tree) must not close or trap focus.
    if (event.key === "Escape") {
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key !== "Tab" || !panel.current) return;
    event.stopPropagation();
    event.preventDefault();
    const focusables = Array.from(panel.current.querySelectorAll<HTMLElement>("button:not([disabled])"));
    if (focusables.length === 0) return;
    const index = focusables.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey
      ? index <= 0 ? focusables.length - 1 : index - 1
      : index === -1 || index === focusables.length - 1 ? 0 : index + 1;
    focusables[next]!.focus();
  }

  const empty = options.kind === "version" && options.rows.length === 0;

  return createPortal(
    <div className="fixed inset-0 z-40 flex h-dvh flex-col justify-end">
      <div
        aria-hidden="true"
        data-testid="picker-scrim"
        onClick={onCancel}
        className="absolute inset-0 bg-scrim transition-opacity duration-(--duration-sheet) ease-(--ease-sheet) starting:opacity-0"
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={empty ? emptyId : undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="relative mx-auto flex h-1/2 w-full max-w-readable flex-col rounded-t-card bg-surface-inset pb-[env(safe-area-inset-bottom)] outline-none transition-[translate] duration-(--duration-sheet) ease-(--ease-sheet) starting:translate-y-full motion-reduce:starting:translate-y-0"
      >
        <div className="flex shrink-0 flex-col px-4 pt-2">
          <div className="-ml-1 flex min-h-touch items-center">
            <Button variant="plain" data-picker-cancel onClick={onCancel}>
              Cancel
            </Button>
          </div>
          <h2 id={titleId} className="text-title-2 text-label">
            {TITLE[mode]}
          </h2>
        </div>
        <div className={`min-h-0 flex-1 overflow-y-auto p-4 ${arrived ? "" : "invisible"}`}>
          {options.kind === "ingredient" && options.rows.length > 0 && (
            <div data-picker-list>
              <ListSection>
                {options.rows.map((o) => (
                  <ListRow
                    key={`${o.ingredient}|${[...(o.terms ?? [o.term])].sort().join("|")}`}
                    title={o.ingredient}
                    onClick={() =>
                      pick(async () => {
                        if (deferred) return { kind: "ingredient", term: o.term, ingredient: o.ingredient };
                        const { term } = await api.pickIngredient(versionId, o.term, o.ingredient);
                        return { kind: "ingredient", term, ingredient: o.ingredient };
                      })
                    }
                  />
                ))}
              </ListSection>
            </div>
          )}
          {options.kind === "version" && options.rows.length > 0 && (
            <div data-picker-list>
              <ListSection>
                {options.rows.map((o) => (
                  <ListRow
                    key={o.versionId}
                    title={versionName(o)}
                    subtitle={o.versionNote ?? undefined}
                    onClick={() =>
                      pick(async () => {
                        const { choiceId } = deferred ? { choiceId: "" } : await api.pickVersion(versionId, o.versionId);
                        return {
                          kind: "version",
                          versionId: o.versionId,
                          choiceId,
                          name: o.name,
                          variantLabel: o.variantLabel,
                          versionNote: o.versionNote ?? null,
                        };
                      })
                    }
                  />
                ))}
              </ListSection>
            </div>
          )}
          {empty && (
            <p id={emptyId} className="p-4 text-footnote text-label-secondary">
              No other version fits your rules.
            </p>
          )}
          {options.kind === "failed" && (
            <p role="alert" className="p-4 text-footnote text-destructive">
              Couldn&apos;t load this list. Try again.
            </p>
          )}
          {failed && (
            <p role="alert" className="pt-2 text-footnote text-destructive">
              Couldn&apos;t save. Try again.
            </p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
