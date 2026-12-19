import Link from "next/link";

import { STUDY_PATHS } from "./paths";

/**
 * The rating study shell (issue #77, feature 11). No account and no tab bar; the withdraw link sits at the foot of
 * every study screen (AC-11-33). A screen with the onboarding's fixed bottom action bar marks itself
 * `data-bottom-bar`, and the shell then leaves room below the link for the bar (one button, a second row, padding).
 * Safe-area insets as in the onboarding shell; content centred in `--spacing-readable`.
 */
export default function StudyLayout({ children }: LayoutProps<"/study">) {
  return (
    <main className="mx-auto flex w-full max-w-readable flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[max(var(--spacing-margin),env(safe-area-inset-right))] pb-[env(safe-area-inset-bottom)] has-[[data-bottom-bar]]:pb-[calc(var(--spacing-button)+2*var(--spacing-touch)+env(safe-area-inset-bottom))] pl-[max(var(--spacing-margin),env(safe-area-inset-left))]">
      <div className="flex flex-1 flex-col">{children}</div>
      <footer className="flex justify-center py-2">
        <Link href={STUDY_PATHS.withdraw} className="flex min-h-touch items-center px-1 text-body text-tint">
          Withdraw from the study
        </Link>
      </footer>
    </main>
  );
}
