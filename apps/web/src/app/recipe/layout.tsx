/**
 * The Recipe shell (DESIGN 5.1, 6.4; issue 101): a pushed screen outside the tab group, so it has no tab bar; its
 * bottom action bar holds Eat this. It owns the safe areas like the Settings shell; from 600 px up the content is
 * centred in `--spacing-readable`.
 */
export default function RecipeLayout({ children }: LayoutProps<"/recipe">) {
  return (
    <main className="mx-auto flex w-full max-w-readable flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[max(var(--spacing-margin),env(safe-area-inset-right))] pb-[env(safe-area-inset-bottom)] pl-[max(var(--spacing-margin),env(safe-area-inset-left))]">
      {children}
    </main>
  );
}
