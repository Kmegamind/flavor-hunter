"use client";

import Link from "next/link";

import { Button, buttonClasses, ContentUnavailable } from "../../../ui";

/**
 * Stub slots of the Swipe screen (issue #73). Each part below is built by its own issue and replaces the stub here:
 * the Picks Refreshed moment (feature 03 AC-03-17, -18). Until then it shows the part's place and words. Progress,
 * Undo and the states live in ../progress and ../states (#74); the detail sheet in ../detail (#81).
 */

/** Picks Refreshed (AC-03-18) after card 10; the change lines and band animation come with their own issue. */
export function PicksRefreshedStub({ steady, onKeepSwiping }: { steady: boolean; onKeepSwiping: () => void }) {
  return (
    <section
      data-slot="picks-refreshed"
      aria-labelledby="picks-refreshed-title"
      className="flex flex-1 flex-col items-center justify-center gap-4 text-center"
    >
      <h2 id="picks-refreshed-title" className="text-title-1 text-label">
        Picks refreshed
      </h2>
      {steady && (
        <p className="text-body text-label-secondary">Your taste is steady. Your picks are still a good fit.</p>
      )}
      <div className="flex flex-col items-stretch gap-2">
        <Link href="/today" className={buttonClasses("prominent")}>
          See new picks
        </Link>
        <Button variant="bordered" onClick={onKeepSwiping}>
          Keep swiping
        </Button>
      </div>
    </section>
  );
}

/** Swipe could not load (no Supabase settings, or a failed read). */
export function UnavailableStub({ onRetry }: { onRetry: () => void }) {
  return (
    <ContentUnavailable title="Swipe isn't available right now" action={{ label: "Try again", onClick: onRetry }} />
  );
}
