import type { Metadata } from "next";

import { pageTitle } from "@/lib/site";

import { withdrawStudy } from "../actions";
import { StudyActionForm } from "../study-action-form";

export const metadata: Metadata = { title: pageTitle("Withdraw from the study") };

/** Withdraw (AC-11-33): one confirm button that deletes every study row of this browser's study id. */
export default function StudyWithdrawPage() {
  return (
    <div className="flex flex-1 flex-col gap-6 pt-8 pb-4">
      <header className="flex flex-col gap-2">
        <h1 className="text-large-title text-label">Withdraw from the study</h1>
        <p className="text-body text-label-secondary">
          This deletes every answer saved under your study id on this device, and leaves you out of the results. It
          cannot be undone.
        </p>
      </header>
      <div className="mt-auto">
        <StudyActionForm
          action={withdrawStudy}
          label="Withdraw and delete my answers"
          error="We couldn't delete your answers. Try again."
        />
      </div>
    </div>
  );
}
