import type { Metadata } from "next";

import { pageTitle } from "@/lib/site";
import { Icon } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Rating study") };

/** After withdrawing (AC-11-33): a static confirmation; nothing of the rater is left to read. */
export default function StudyWithdrawnPage() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 py-8 text-center">
      <Icon name="checkmark" className="size-12 text-label-secondary" strokeWidth={1.4} />
      <h1 className="mt-3 text-title-3 text-label">Your answers are deleted</h1>
      <p className="text-subheadline text-label-secondary">
        You have left the study. Nothing you answered will be used. Thank you for your time.
      </p>
    </div>
  );
}
