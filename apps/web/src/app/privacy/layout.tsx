/**
 * The Privacy shell (issue 104; DESIGN 6.1): a pushed screen without a tab bar, open to signed-out visitors. It owns
 * the safe areas like the Settings shell: top inset above the navigation bar, side insets folded into the screen
 * margin, and the bottom inset. Content is centred in `--spacing-readable`.
 */
export default function PrivacyLayout({ children }: LayoutProps<"/privacy">) {
  return (
    <main className="mx-auto flex w-full max-w-readable flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[max(var(--spacing-margin),env(safe-area-inset-right))] pb-[env(safe-area-inset-bottom)] pl-[max(var(--spacing-margin),env(safe-area-inset-left))]">
      {children}
    </main>
  );
}
