"use client";

import { useActionState } from "react";

import { Button } from "@/ui";

import type { StudyActionState } from "./actions";

/**
 * One full-width button that runs a study server action, with an inline error line when the action could not be
 * done. Used for "I agree" and "Withdraw and delete my answers".
 */
export function StudyActionForm({
  action,
  label,
  error,
}: {
  action: (prev: StudyActionState) => Promise<StudyActionState>;
  label: string;
  error: string;
}) {
  const [state, formAction, pending] = useActionState<StudyActionState>(action, { status: "idle" });
  return (
    <form action={formAction} className="flex flex-col gap-2">
      {state.status === "error" && (
        <p role="alert" className="text-center text-footnote text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" block disabled={pending}>
        {label}
      </Button>
    </form>
  );
}
