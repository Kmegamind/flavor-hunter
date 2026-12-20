/**
 * The Settings shell (DESIGN 6.9; issue #92): Settings and Account are pushed from My Taste and live outside the tab
 * group, so they have no tab bar. It owns the safe areas: top inset above the navigation bar, side insets folded into
 * the screen margin, and the bottom inset. From 600 px up the content is centred in `--spacing-readable`.
 */
export default function SettingsLayout({ children }: LayoutProps<"/settings">) {
  return (
    <main className="mx-auto flex w-full max-w-readable flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[max(var(--spacing-margin),env(safe-area-inset-right))] pb-[env(safe-area-inset-bottom)] pl-[max(var(--spacing-margin),env(safe-area-inset-left))]">
      {children}
    </main>
  );
}
