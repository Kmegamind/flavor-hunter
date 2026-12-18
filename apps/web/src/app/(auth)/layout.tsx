/**
 * The welcome and sign-in screens have no bars (DESIGN 6.1), so this wrapper pads all four safe-area insets, as
 * the body did before the tab shell took over the insets (DESIGN 5.1). It changes nothing else about the screens.
 */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex flex-1 flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]">
      {children}
    </div>
  );
}
