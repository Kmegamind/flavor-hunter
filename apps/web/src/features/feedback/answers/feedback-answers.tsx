"use client";

import { useEffect, useRef, useState } from "react";

import { Button, Icon, useToast } from "../../../ui";
import type { FeedbackAnswerKind, FeedbackApi, FeedbackReason } from "../api";

/**
 * The answers inside the "How was it?" sheet on the shared scale (issues #86 and 252; docs/features/04-feedback.md
 * AC-04-01, AC-04-07 to AC-04-09, AC-04-14, AC-04-16; DESIGN 6.7). Three full-width Bordered buttons of equal weight:
 * Crave, Would order, Wouldn't order. Wouldn't order opens the optional "What didn't work?" toggle chips in the same
 * sheet, with a Prominent Done that is always enabled. Owner decision 2026-12-25: "Has something I don't eat" and "Not
 * the version I know" are left out until the shared ingredient and version pickers exist (AC-12-05, AC-02-36); without
 * a pick they would record nothing. The server still accepts all five shared chips. Each saved answer closes the
 * sheet (`onAnswered`) and shows a toast with Undo (needs a `ToastProvider` above): "Added to Liked." for Crave and
 * Would order, "Got it. We'll show fewer dishes like this." for Wouldn't order. A successful Undo calls `onUndone`.
 * Nothing on screen is a score, number or percentage (AC-04-14). Each answer leads with its DESIGN 6.7 icon (star,
 * heart, hand.thumbsdown; issue 285), decorative and in the button's text colour.
 */

const REASONS: readonly { readonly reason: FeedbackReason; readonly label: string }[] = [
  { reason: "too_spicy", label: "Too spicy" },
  { reason: "too_sweet", label: "Too sweet" },
  { reason: "dont_show", label: "Don't show again" },
];

const TOAST: Readonly<Record<FeedbackAnswerKind, string>> = {
  crave: "Added to Liked.",
  would_order: "Added to Liked.",
  wouldnt_order: "Got it. We'll show fewer dishes like this.",
};

export function FeedbackAnswers({
  mealLogId,
  api,
  onAnswered,
  onUndone,
}: {
  mealLogId: string;
  api: Pick<FeedbackApi, "answer" | "undo">;
  onAnswered: (answer: { answer: FeedbackAnswerKind; feedbackId: string }) => void;
  onUndone?: () => void;
}) {
  const toast = useToast();
  const [askingWhy, setAskingWhy] = useState(false);
  const [reasons, setReasons] = useState<readonly FeedbackReason[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const reasonsBox = useRef<HTMLDivElement>(null);

  // The medium sheet is half the screen: bring the chips and Done into view when they open.
  useEffect(() => {
    if (askingWhy) reasonsBox.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [askingWhy]);

  async function save(answer: FeedbackAnswerKind, chosen: readonly FeedbackReason[]) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const ordered = REASONS.map((r) => r.reason).filter((r) => chosen.includes(r));
      const { feedbackId } = await api.answer(mealLogId, answer, ordered);
      onAnswered({ answer, feedbackId });
      toast.show({
        message: TOAST[answer],
        // Returning the promise makes the toast hold the next toast until this Undo is done (issue 252, R2-1).
        onUndo: () =>
          api
            .undo(feedbackId)
            .then(() => onUndone?.())
            .catch(() => {
              toast.show({ message: "Couldn't undo. Try again." });
            }),
      });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (reason: FeedbackReason) =>
    setReasons((current) => (current.includes(reason) ? current.filter((r) => r !== reason) : [...current, reason]));

  return (
    <div className="flex flex-col gap-3">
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
      {askingWhy && (
        <div ref={reasonsBox} className="mt-3 flex flex-col gap-3">
          <h3 className="text-headline text-label">What didn&apos;t work?</h3>
          {/* Row gap 3 = touch (44) - control (32): the chips' 44-high hit areas meet but never overlap when they wrap (DESIGN 8). */}
          <div role="group" aria-label="What didn't work?" className="flex flex-wrap gap-x-2 gap-y-3">
            {REASONS.map(({ reason, label }) => (
              <Button
                key={reason}
                variant="bordered-small"
                aria-pressed={reasons.includes(reason)}
                className="aria-pressed:bg-tint aria-pressed:text-on-tint"
                onClick={() => toggle(reason)}
              >
                {/* DESIGN 5.6: a pressed toggle chip shows a leading checkmark, not only a colour change. */}
                {reasons.includes(reason) && <Icon name="checkmark" className="size-4" strokeWidth={2.4} />}
                {label}
              </Button>
            ))}
          </div>
          <Button variant="prominent" block onClick={() => save("wouldnt_order", reasons)}>
            Done
          </Button>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-footnote text-destructive">
          Couldn&apos;t save. Try again.
        </p>
      )}
    </div>
  );
}
