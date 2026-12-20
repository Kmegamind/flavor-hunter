import Link from "next/link";

import { Icon } from "../../ui";

/** Where the Settings screens live (DESIGN 6.9, pushed from My Taste; issue #92). */
export const MY_TASTE_HREF = "/my-taste";
export const SETTINGS_HREF = "/settings";
export const ACCOUNT_HREF = "/settings/account";
/** The Privacy page (issue 104), opened from Settings so that its Back link returns here. */
export const PRIVACY_HREF = "/privacy?from=settings";

/**
 * The navigation bar of a pushed Settings screen (DESIGN 5.2, 6.9): a Back link (chevron and the previous screen's
 * title) and the inline title, as on My rules.
 */
export function PushedNavBar({ back, title }: { back: { href: string; label: string }; title: string }) {
  return (
    <header className="grid h-navbar grid-cols-3 items-center">
      <Link
        href={back.href}
        className="-ml-2 flex min-h-touch min-w-touch items-center gap-1 justify-self-start text-body text-tint"
      >
        <Icon name="chevron.right" className="size-5 rotate-180" />
        {back.label}
      </Link>
      <h1 className="justify-self-center whitespace-nowrap text-headline text-label">{title}</h1>
    </header>
  );
}
