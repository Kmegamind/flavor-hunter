"use client";

import { useState, useSyncExternalStore } from "react";

import { Button, ListRow, ListSection, Sheet } from "../../../ui";
import { pickerApi as realPickerApi, type PickerApi } from "../../picker/api";
import { FeedbackAnswers } from "../answers/feedback-answers";
import { feedbackApi, type FeedbackAnswerKind, type FeedbackApi, type RecentMealView } from "../api";

/**
 * Recently eaten (issue #85, rewritten on 2026-12-19 by owner decision; shared scale issue 252; docs/features/04-feedback.md AC-04-01 to
 * AC-04-04, AC-04-09). A self-contained group for the Passport section of My Taste (issue #91's Passport can take it
 * over): the meals of the last 7 days from the server (src/server/feedback/recent.ts), each with its day and a "How
 * was it?" button, or the answer already given. The button opens the feedback sheet with the shared answers; the app
 * never opens it on its own. Closing the sheet without an answer stores nothing. An answer shows on the row at once,
 * and its toast's Undo brings the button back. The two picker chips open the shared picker on the meal's dish, and a
 * confirmed version re-asks in the same sheet (issue 282, AC-04-17). Needs a `ToastProvider` above (My Taste has one).
 */

const ANSWER_LABEL: Readonly<Record<FeedbackAnswerKind, string>> = {
  crave: "Crave",
  would_order: "Would order",
  wouldnt_order: "Wouldn't order",
};

/** A row's answer: none yet (the button), or given; `null` inside is an old "It was fine", shown as nothing. */
type RowAnswer = { readonly answer: FeedbackAnswerKind | null } | null;

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Today", "Yesterday", the weekday within the week, or a short date ("Dec 12") a week back, in local time. */
export function dayLabel(eatenAt: string, now: Date): string {
  const eaten = new Date(eatenAt);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(eaten)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return eaten.toLocaleDateString("en-US", { weekday: "long" });
  return eaten.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const subscribeNothing = () => () => {};

export function RecentlyEaten({
  meals,
  api = feedbackApi,
  pickerApi = realPickerApi,
  now = () => new Date(),
}: {
  meals: readonly RecentMealView[];
  api?: FeedbackApi;
  /** The shared picker behind the two picker chips (issue 282); the real one by default. */
  pickerApi?: PickerApi;
  now?: () => Date;
}) {
  // The day depends on the browser's time zone, so it is shown only in the browser (no hydration mismatch).
  const inBrowser = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const [answers, setAnswers] = useState<Readonly<Record<string, RowAnswer>>>(() =>
    Object.fromEntries(meals.map((m) => [m.mealLogId, m.answer ? { answer: m.answer.answer } : null])),
  );
  const [open, setOpen] = useState<RecentMealView | null>(null);
  /** The sheet re-asks about a chosen version (AC-04-17): the id of the new title its content draws, which names it. */
  const [reaskTitleId, setReaskTitleId] = useState<string | null>(null);

  if (meals.length === 0) return null;
  const today = now();

  function ask(meal: RecentMealView) {
    api.opened(meal.mealLogId).catch(() => {});
    setReaskTitleId(null);
    setOpen(meal);
  }

  return (
    <>
      <ListSection header="Recently eaten">
        {meals.map((meal) => {
          const answer = answers[meal.mealLogId] ?? null;
          return (
            <ListRow
              key={meal.mealLogId}
              title={meal.dishName}
              subtitle={inBrowser ? dayLabel(meal.eatenAt, today) : undefined}
              trailing={
                answer ? (
                  answer.answer ? { value: ANSWER_LABEL[answer.answer] } : undefined
                ) : (
                  <Button variant="bordered-small" onClick={() => ask(meal)}>
                    How was it?
                  </Button>
                )
              }
            />
          );
        })}
      </ListSection>
      <Sheet
        open={open !== null}
        onClose={() => setOpen(null)}
        title={open ? `How was the ${open.dishName}?` : ""}
        titleHidden={reaskTitleId !== null}
        labelledBy={reaskTitleId ?? undefined}
      >
        {open && (
          <FeedbackAnswers
            mealLogId={open.mealLogId}
            versionId={open.dishId}
            api={api}
            pickerApi={pickerApi}
            onReask={setReaskTitleId}
            onAnswered={({ answer }) => {
              const id = open.mealLogId;
              setAnswers((a) => ({ ...a, [id]: { answer } }));
              setOpen(null);
            }}
            onUndone={() => {
              const id = open.mealLogId;
              setAnswers((a) => ({ ...a, [id]: null }));
            }}
          />
        )}
      </Sheet>
    </>
  );
}
