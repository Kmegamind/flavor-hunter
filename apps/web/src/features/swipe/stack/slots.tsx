"use client";

import Link from "next/link";

import { DishCard } from "../../dish-card/dish-card";
import { Button, buttonClasses, ContentUnavailable, Sheet } from "../../../ui";
import { swipeCardSlots } from "./card-slots";
import type { SwipeDeckCard } from "./types";

/**
 * Stub slots of the Swipe screen (issue #73). Each part below is built by its own issue and replaces the stub here:
 * the 10-segment progress bar, the Undo bar button and the states (#74), the detail sheet with "I'm eating this now"
 * (#81) and the Picks Refreshed moment (feature 03 AC-03-17, -18). Until then these show the part's place and words.
 */

/** The caption under the title (AC-03-12); the segments come with #74. */
export function ProgressStub({ swiped, total }: { swiped: number; total: number }) {
  return (
    <p data-slot="progress" className="text-center text-footnote text-label-secondary">
      {swiped} of {total} · Your picks refresh at {total}
    </p>
  );
}

/** The navigation bar's trailing Undo (AC-03-13), disabled when there is nothing to undo. */
export function UndoStub({ canUndo, onUndo }: { canUndo: boolean; onUndo: () => void }) {
  return (
    <Button variant="plain" disabled={!canUndo} onClick={onUndo} data-slot="undo">
      Undo
    </Button>
  );
}

/** The dish detail sheet (AC-03-15); its "What goes in" and actions come with #81. */
export function DetailSheetStub({ card, onClose }: { card: SwipeDeckCard | null; onClose: () => void }) {
  return (
    <Sheet open={card !== null} onClose={onClose} title={card?.card.name ?? ""} done>
      {card && (
        <div data-slot="detail" className="[&_[data-part]:empty]:hidden">
          <DishCard card={card.card} slots={swipeCardSlots(card)} />
        </div>
      )}
    </Sheet>
  );
}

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

/** Out of cards (AC-03-20). */
export function OutOfCardsStub({ onBack }: { onBack: () => void }) {
  return (
    <ContentUnavailable
      title="You've seen everything for now."
      message="New dishes arrive tomorrow."
      action={{ label: "Back to Today", onClick: onBack }}
    />
  );
}

/** Swipe could not load (no Supabase settings, or a failed read). */
export function UnavailableStub({ onRetry }: { onRetry: () => void }) {
  return (
    <ContentUnavailable title="Swipe isn't available right now" action={{ label: "Try again", onClick: onRetry }} />
  );
}
