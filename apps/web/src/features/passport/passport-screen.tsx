"use client";

import Link from "next/link";
import { useId, useState } from "react";

import { Icon, PlaceMark, Sheet } from "../../ui";
import { DishCard } from "../dish-card/dish-card";
import type { EatThisApi } from "../eat-this/api";
import { EatThisButton } from "../eat-this/eat-this-button";
import { EatThisProvider } from "../eat-this/eat-this-state";
import { swipeCardSlots } from "../swipe/stack/card-slots";
import type { SwipeDeckCard } from "../swipe/stack/types";

import { EMPTY_PASSPORT_LINE, passportSubtitle, type PassportView, type StampGroupView } from "./model";
import { OutlineStamp, Stamp, StampGrid } from "./stamps";

/**
 * The full Passport (issue #91; AC-06-09 to AC-06-11; DESIGN 6.9), pushed from "See all" on My Taste: a back link,
 * the large title "Passport", the subtitle "{d} dishes from {p} places", one section per place (or cuisine region for
 * dishes with no known country) in the server's order with the header "{flag} {place} ({count})", and last "Want to
 * try" with outline stamps. Tapping an outline stamp opens the dish's detail sheet with Eat this (source
 * `want_to_try`). The Want to try dishes reach this screen only from getEligibleDishes on the server
 * (src/server/passport/passport-view.ts); the Eat this route checks eligibility again. Needs a `ToastProvider` above.
 *
 * `view` null: the Passport could not be read; one quiet line instead.
 */
export function PassportScreen({ view, eatApi }: { view: PassportView | null; eatApi?: EatThisApi }) {
  return (
    <>
      <header className="flex h-navbar items-center">
        <Link href="/my-taste" className="-ml-2 flex min-h-touch min-w-touch items-center gap-1 text-body text-tint">
          <Icon name="chevron.right" className="size-5 rotate-180" />
          My Taste
        </Link>
      </header>
      <h1 className="text-large-title text-label">Passport</h1>
      {view ? (
        <EatThisProvider api={eatApi}>
          <Body view={view} />
        </EatThisProvider>
      ) : (
        <p className="mt-1 text-footnote text-label-secondary">
          Couldn&apos;t load your passport. Go back and try again.
        </p>
      )}
    </>
  );
}

function Body({ view }: { view: PassportView }) {
  const [open, setOpen] = useState<SwipeDeckCard | null>(null);
  return (
    <>
      <p className="mt-1 text-footnote text-label-secondary">
        {view.groups.length === 0 ? EMPTY_PASSPORT_LINE : passportSubtitle(view)}
      </p>
      <div className="mt-6 flex flex-col gap-6 pb-8">
        {view.groups.map((g) => (
          <PlaceSection key={g.key} group={g} />
        ))}
        {view.wantToTry.length > 0 && <WantToTrySection cards={view.wantToTry} onOpen={setOpen} />}
      </div>
      <Sheet open={open !== null} onClose={() => setOpen(null)} title={open?.card.name ?? ""} done>
        {open && <DishDetail card={open} />}
      </Sheet>
    </>
  );
}

function PlaceSection({ group }: { group: StampGroupView }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="flex items-center gap-2 px-1 text-headline text-label">
        <PlaceMark flag={group.flag} />
        <span>
          {group.title} <span className="font-normal text-label-secondary">({group.stamps.length})</span>
        </span>
      </h2>
      <StampGrid label={group.title}>
        {group.stamps.map((s) => (
          <Stamp key={s.dishId} stamp={s} />
        ))}
      </StampGrid>
    </section>
  );
}

function WantToTrySection({ cards, onOpen }: { cards: readonly SwipeDeckCard[]; onOpen: (c: SwipeDeckCard) => void }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="px-1 text-headline text-label">
        Want to try
      </h2>
      <StampGrid label="Want to try">
        {cards.map((c) => (
          <OutlineStamp key={c.dishId} name={c.card.name} place={c.card.place} onOpen={() => onOpen(c)} />
        ))}
      </StampGrid>
    </section>
  );
}

/** The dish detail sheet from Want to try (DESIGN 5.7 "Dish detail sheet"): the card at full length and Eat this. */
function DishDetail({ card }: { card: SwipeDeckCard }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="[&_[data-part]:empty]:hidden [&_[data-part=description]]:line-clamp-none">
        <DishCard card={card.card} slots={swipeCardSlots(card)} />
      </div>
      <div className="sticky -bottom-4 -mx-4 -mb-4 flex flex-col border-t-(length:--spacing-hairline) border-separator bg-surface p-4">
        <EatThisButton dish={{ dishId: card.dishId, name: card.card.name }} source="want_to_try" className="w-full" />
      </div>
    </div>
  );
}
