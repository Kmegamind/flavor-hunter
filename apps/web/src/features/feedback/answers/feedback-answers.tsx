"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Button, Icon, useToast } from "../../../ui";
import { pickerApi as realPickerApi, versionName, type PickerApi } from "../../picker/api";
import { DishPicker, type PickerMode, type PickerPick } from "../../picker/dish-picker";
import type { FeedbackAnswerKind, FeedbackApi, FeedbackReason } from "../api";

/**
 * The answers inside the "How was it?" sheet on the shared scale (issues #86, 252 and 282; docs/features/04-feedback.md
 * AC-04-01, AC-04-07 to AC-04-09, AC-04-14, AC-04-16, AC-04-17; DESIGN 6.7). Three full-width Bordered buttons of
 * equal weight: Crave, Would order, Wouldn't order. Wouldn't order opens the optional "What didn't work?" chips in the
 * same sheet, with a Prominent Done that is always enabled.
 *
 * The two picker chips open the shared picker (DESIGN 5.9a; 12 AC-12-05, AC-12-30, AC-12-32). "Has something I don't
 * eat": a confirmed ingredient is written to the skip terms at once by the picker and the chip shows selected; tapping
 * it again turns it off and the skip term stays (AC-12-08). "Not the version I know": a confirmed version is stored at
 * once as the version choice, the Wouldn't order and its chips are dropped, and the sheet re-asks about the chosen
 * version (AC-04-17): the three answers as a single choice, Done disabled until one is selected, the chips under
 * Wouldn't order without "Not the version I know". Done stores the answer on the chosen version. Closing without Done
 * stores no answer and keeps the version choice. A cancelled picker records nothing.
 *
 * Each saved answer closes the sheet (`onAnswered`) and shows a toast with Undo (needs a `ToastProvider` above):
 * "Added to Liked." for Crave and Would order, "Got it. We'll show fewer dishes like this." for Wouldn't order. Undo
 * reverts the answer, and after a re-ask first the version choice made here (AC-04-17); never a skip term (AC-12-08).
 * A failed Undo shows "Couldn't undo. Try again." with a Try again that repeats only the steps not yet done.
 * A successful Undo calls `onUndone`. Nothing on screen is a score, number or percentage (AC-04-14). Each answer leads with
 * its DESIGN 6.7 icon (star, heart, hand.thumbsdown; issue 285), decorative and in the button's text colour; in the re-ask
 * the selected answer shows a checkmark instead.
 */

type Chip = { readonly reason: FeedbackReason; readonly label: string; readonly picker?: PickerMode };

/** The shared reason chips in screen order (AC-04-07). */
const CHIPS: readonly Chip[] = [
  { reason: "too_spicy", label: "Too spicy" },
  { reason: "too_sweet", label: "Too sweet" },
  { reason: "has_avoided", label: "Has something I don't eat", picker: "ingredient" },
  { reason: "other_version", label: "Not the version I know", picker: "version" },
  { reason: "dont_show", label: "Don't show again" },
];
/** The re-ask's chips: no "Not the version I know" (AC-04-17, S3). */
/** A step error that means "already gone": the API clients throw `<url> answered 404`; some errors carry `status`. */
function isNotFound(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (error as Error & { status?: unknown }).status === 404 || / answered 404$/.test(error.message);
}

const REASK_CHIPS = CHIPS.filter((c) => c.reason !== "other_version");

const ANSWERS: readonly { readonly answer: FeedbackAnswerKind; readonly label: string }[] = [
  { answer: "crave", label: "Crave" },
  { answer: "would_order", label: "Would order" },
  { answer: "wouldnt_order", label: "Wouldn't order" },
];

const TOAST: Readonly<Record<FeedbackAnswerKind, string>> = {
  crave: "Added to Liked.",
  would_order: "Added to Liked.",
  wouldnt_order: "Got it. We'll show fewer dishes like this.",
};

type Chosen = Extract<PickerPick, { kind: "version" }>;

export function FeedbackAnswers({
  mealLogId,
  versionId,
  api,
  pickerApi = realPickerApi,
  onAnswered,
  onUndone,
  onReask,
}: {
  mealLogId: string;
  /** The version the meal log holds (the dish eaten, AC-12-02): what the pickers open on. */
  versionId: string;
  api: Pick<FeedbackApi, "answer" | "undo">;
  pickerApi?: PickerApi;
  onAnswered: (answer: { answer: FeedbackAnswerKind; feedbackId: string }) => void;
  onUndone?: () => void;
  /**
   * The re-ask started (AC-04-17): this component now draws the title "How was the {chosen version}?"; `titleId` is
   * that heading's id, so the host sheet can take its name from it.
   */
  onReask?: (titleId: string) => void;
}) {
  const toast = useToast();
  const [askingWhy, setAskingWhy] = useState(false);
  const [reasons, setReasons] = useState<readonly FeedbackReason[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [picker, setPicker] = useState<PickerMode | null>(null);
  /** The version confirmed in the version picker: the sheet re-asks about it (AC-04-17). */
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [reaskAnswer, setReaskAnswer] = useState<FeedbackAnswerKind | null>(null);
  const reasonsBox = useRef<HTMLDivElement>(null);
  const reaskTitle = useRef<HTMLHeadingElement>(null);
  const reaskTitleId = useId();

  const showingWhy = chosen ? reaskAnswer === "wouldnt_order" : askingWhy;

  // The medium sheet is half the screen: bring the chips and Done into view when they open.
  useEffect(() => {
    if (showingWhy) reasonsBox.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [showingWhy]);

  // The re-ask's new title takes focus (DESIGN 6.7).
  useEffect(() => {
    if (chosen) reaskTitle.current?.focus();
  }, [chosen]);

  async function save(answer: FeedbackAnswerKind, chosenReasons: readonly FeedbackReason[]) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const choice = chosen;
    try {
      const ordered = CHIPS.map((c) => c.reason).filter((r) => chosenReasons.includes(r) && !(choice && r === "other_version"));
      const { feedbackId } = choice
        ? await api.answer(mealLogId, answer, ordered, choice.versionId)
        : await api.answer(mealLogId, answer, ordered);
      onAnswered({ answer, feedbackId });
      // Undo after a re-ask reverts the version choice made in this sheet first, then the answer (AC-04-17, S2), so a
      // failure never leaves the answer reverted while the choice stays live (F7). Each step runs until it succeeds
      // once: the failure toast's "Try again" repeats only the steps still to do (a second undo of the same choice is
      // refused by the server).
      const steps: (() => Promise<unknown>)[] = [
        ...(choice ? [() => pickerApi.undoVersion(choice.choiceId)] : []),
        () => api.undo(feedbackId),
      ];
      // On Try again a step that answers 404 counts as done: the first attempt may have landed before its reply was lost.
      const runUndo = async (retry: boolean): Promise<void> => {
        try {
          while (steps.length > 0) {
            try {
              await steps[0]!();
            } catch (error) {
              if (!(retry && isNotFound(error))) throw error;
            }
            steps.shift();
          }
          onUndone?.();
        } catch {
          toast.show({ message: "Couldn't undo. Try again.", undoLabel: "Try again", onUndo: () => runUndo(true) });
        }
      };
      toast.show({
        message: TOAST[answer],
        // Returning the promise makes the toast hold the next toast until this Undo is done (issue 252, R2-1).
        onUndo: () => runUndo(false),
      });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function tapChip(chip: Chip) {
    if (!chip.picker) {
      setReasons((current) => (current.includes(chip.reason) ? current.filter((r) => r !== chip.reason) : [...current, chip.reason]));
      return;
    }
    // A selected ingredient chip turns off; the skip term it wrote stays (AC-12-08).
    if (reasons.includes(chip.reason)) {
      setReasons((current) => current.filter((r) => r !== chip.reason));
      return;
    }
    setPicker(chip.picker);
  }

  function onPicked(pick: PickerPick) {
    setPicker(null);
    if (pick.kind === "ingredient") {
      setReasons((current) => (current.includes("has_avoided") ? current : [...current, "has_avoided"]));
      return;
    }
    // AC-04-17: the version choice is stored; the Wouldn't order and its chips are dropped; the sheet asks again.
    setChosen(pick);
    onReask?.(reaskTitleId);
    setReaskAnswer(null);
    setReasons([]);
    setAskingWhy(false);
    setFailed(false);
  }

  const chips = chosen ? REASK_CHIPS : CHIPS;
  const why = showingWhy && (
    <div ref={reasonsBox} className="mt-3 flex flex-col gap-3">
      <h3 className="text-headline text-label">What didn&apos;t work?</h3>
      {/* Row gap 3 = touch (44) - control (32): the chips' 44-high hit areas meet but never overlap when they wrap (DESIGN 8). */}
      <div role="group" aria-label="What didn't work?" className="flex flex-wrap gap-x-2 gap-y-3">
        {chips.map((chip) => {
          const on = reasons.includes(chip.reason);
          return (
            <Button
              key={chip.reason}
              variant="bordered-small"
              aria-pressed={on}
              className="aria-pressed:bg-tint aria-pressed:text-on-tint"
              onClick={() => tapChip(chip)}
            >
              {/* DESIGN 5.6: a pressed toggle chip shows a leading checkmark, not only a colour change. */}
              {on && <Icon name="checkmark" className="size-4" strokeWidth={2.4} />}
              {chip.label}
            </Button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      {chosen ? (
        <>
          <h3 id={reaskTitleId} ref={reaskTitle} tabIndex={-1} className="-mt-3 text-title-2 text-label outline-none">
            How was the {versionName(chosen)}?
          </h3>
          <p className="-mt-2 mb-1 text-subheadline text-label-secondary">It helps us pick better next time.</p>
          {ANSWERS.map(({ answer, label }) => (
            <Button
              key={answer}
              variant="bordered"
              block
              disabled={busy}
              aria-pressed={reaskAnswer === answer}
              className={answer === "wouldnt_order" ? "text-destructive!" : undefined}
              onClick={() => setReaskAnswer(answer)}
            >
              {reaskAnswer === answer && <Icon name="checkmark" className="size-4" strokeWidth={2.4} />}
              {label}
            </Button>
          ))}
          {why}
          <Button
            variant="prominent"
            block
            disabled={busy || reaskAnswer === null}
            onClick={() => reaskAnswer && save(reaskAnswer, reaskAnswer === "wouldnt_order" ? reasons : [])}
          >
            Done
          </Button>
        </>
      ) : (
        <>
          <p className="-mt-3 mb-1 text-subheadline text-label-secondary">It helps us pick better next time.</p>
          <Button variant="bordered" block disabled={busy} onClick={() => save("crave", [])}>
            <Icon name="star" />
            Crave
          </Button>
          <Button variant="bordered" block disabled={busy} onClick={() => save("would_order", [])}>
            <Icon name="heart" />
            Would order
          </Button>
          <Button
            variant="bordered"
            block
            disabled={busy}
            aria-expanded={askingWhy}
            className="text-destructive!"
            onClick={() => setAskingWhy(true)}
          >
            <Icon name="hand.thumbsdown" />
            Wouldn&apos;t order
          </Button>
          {why}
          {askingWhy && (
            <Button variant="prominent" block onClick={() => save("wouldnt_order", reasons)}>
              Done
            </Button>
          )}
        </>
      )}
      {failed && (
        <p role="alert" className="text-footnote text-destructive">
          Couldn&apos;t save. Try again.
        </p>
      )}
      {picker && (
        <DishPicker
          mode={picker}
          versionId={chosen?.versionId ?? versionId}
          api={pickerApi}
          onPicked={onPicked}
          onCancel={() => setPicker(null)}
        />
      )}
    </div>
  );
}
