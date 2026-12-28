/**
 * The onboarding shell (DESIGN 6.2, AC-01-01): outside the tab group, so there is no tab bar. It owns the safe areas:
 * top inset above the navigation bar, side insets folded into the screen margin, and room at the bottom for the
 * fixed bottom action bar (one large button, its 8 px padding and the error line) and the bottom inset. A screen with
 * no such bar (step 5, the Swipe stack, and its error view) marks itself `data-no-bottom-bar` and keeps only the bottom
 * inset (DESIGN 6.5 "Fits without scrolling at 375 x 667"). From 600 px up the content is centred in
 * `--spacing-readable`; the action bar stays full width.
 */
export default function OnboardingLayout({ children }: LayoutProps<"/onboarding">) {
  return (
    <main className="mx-auto flex w-full max-w-readable flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[max(var(--spacing-margin),env(safe-area-inset-right))] pb-[calc(var(--spacing-button)+var(--spacing-touch)+env(safe-area-inset-bottom))] has-[[data-no-bottom-bar]]:pb-[env(safe-area-inset-bottom)] pl-[max(var(--spacing-margin),env(safe-area-inset-left))]">
      {children}
    </main>
  );
}
