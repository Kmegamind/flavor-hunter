"use client";

import { useEffect, useRef, useState } from "react";

import { Button, useToast } from "../../../ui";
import type { FeedbackApi, FeedbackRating, FeedbackReason } from "../api";

/**
 * The answers inside the "How was it?" sheet (issue #86; docs/features/04-feedback.md AC-04-05 to AC-04-09,
 * AC-04-14; DESIGN 6.7). Three full-width Bordered buttons of equal weight; Not for me opens the optional "What didn't
 * work?" chips in the same sheet, with a Prominent Done that is always enabled. Each saved answer closes the sheet
 * (`onAnswered`) and shows a toast with Undo (needs a `ToastProvider` above): "Added to Loved.", "Noted." (It was
 * fine changes no list, AC-04-06; the toast gives its signal the one-tap Undo of PRD rule 4) or "Got it. We'll show
 * fewer dishes like this.". A successful Undo calls `onUndone`. Nothing on screen is a score, number or percentage
 * (AC-04-14).
 */

const REASONS: readonly { readonly reason: FeedbackReason; readonly label: string }[] = [
  { reason: "too_spicy", label: "Too spicy" },
  { reason: "too_mild", label: "Too mild" },
  { reason: "too_heavy", label: "Too heavy" },
  { reason: "too_sour", label: "Too sour" },
  { reason: "not_my_thing", label: "Not my thing" },
];

const TOAST: Readonly<Record<FeedbackRating, string>> = {
  loved: "Added to Loved.",
  fine: "Noted.",
  not_for_me: "Got it. We'll show fewer dishes like this.",
};

export function FeedbackAnswers({
  mealLogId,
  api,
  onAnswered,
  onUndone,
}: {
  mealLogId: string;
  api: Pick<FeedbackApi, "answer" | "undo">;
  onAnswered: (answer: { rating: FeedbackRating; feedbackId: string }) => void;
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

  async function save(rating: FeedbackRating, chosen: readonly FeedbackReason[]) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const ordered = REASONS.map((r) => r.reason).filter((r) => chosen.includes(r));
      const { feedbackId } = await api.answer(mealLogId, rating, ordered);
      onAnswered({ rating, feedbackId });
      toast.show({
        message: TOAST[rating],
        onUndo: () => {
          api
            .undo(feedbackId)
            .then(() => onUndone?.())
            .catch(() => toast.show({ message: "Couldn't undo. Try again." }));
        },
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
      <Button variant="bordered" block disabled={busy} onClick={() => save("loved", [])}>
        Loved it
      </Button>
      <Button variant="bordered" block disabled={busy} onClick={() => save("fine", [])}>
        It was fine
      </Button>
      <Button
        variant="bordered"
        block
        disabled={busy}
        aria-expanded={askingWhy}
        className="text-destructive!"
        onClick={() => setAskingWhy(true)}
      >
        Not for me
      </Button>
      {askingWhy && (
        <div ref={reasonsBox} className="mt-3 flex flex-col gap-3">
          <h3 className="text-headline text-label">What didn&apos;t work?</h3>
          <div role="group" aria-label="What didn't work?" className="flex flex-wrap gap-2">
            {REASONS.map(({ reason, label }) => (
              <Button
                key={reason}
                variant="bordered-small"
                aria-pressed={reasons.includes(reason)}
                className="aria-pressed:bg-tint aria-pressed:text-on-tint"
                onClick={() => toggle(reason)}
              >
                {label}
              </Button>
            ))}
          </div>
          <Button variant="prominent" block onClick={() => save("not_for_me", reasons)}>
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
