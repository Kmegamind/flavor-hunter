"use client";

import { useEffect, useRef, useState } from "react";

import { Sheet, ToastProvider } from "../../../ui";
import { FeedbackAnswers } from "../answers/feedback-answers";
import { feedbackApi, type FeedbackApi, type FeedbackPrompt as Prompt } from "../api";

/**
 * The "How was it?" prompt (issue #85; docs/features/04-feedback.md AC-04-01 to AC-04-04; DESIGN 6.7). Mounted once
 * in the tab-bar shell, so it runs once per app open (a full page load), not on every tab change. It asks the server
 * for the prompt due now (the server picks the oldest due meal and marks it shown, so it is never asked twice) and
 * shows it in a medium sheet. Closing the sheet without an answer (swipe down, scrim, Escape) records a dismissal.
 * A failed check shows nothing: the prompt is a hint, never a blocker. Feedback toasts live in their own provider so
 * they outlive the sheet.
 */
export function FeedbackPrompt({ api = feedbackApi }: { api?: FeedbackApi }) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const asked = useRef(false);

  useEffect(() => {
    // Once per mount, also under Strict Mode's double effect run: the server marks the prompt shown when it hands it
    // out, so a second request would skip it.
    if (asked.current) return;
    asked.current = true;
    api
      .due()
      .then((p) => {
        if (p) setPrompt(p);
      })
      .catch(() => {});
  }, [api]);

  function dismiss() {
    if (!prompt) return;
    api.dismiss(prompt.mealLogId).catch(() => {});
    setPrompt(null);
  }

  return (
    <ToastProvider>
      <Sheet open={prompt !== null} onClose={dismiss} title={prompt ? `How was the ${prompt.dishName}?` : ""}>
        {prompt && <FeedbackAnswers mealLogId={prompt.mealLogId} api={api} onAnswered={() => setPrompt(null)} />}
      </Sheet>
    </ToastProvider>
  );
}
