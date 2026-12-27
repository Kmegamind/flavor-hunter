"use client";

import { useId, useState, type CSSProperties } from "react";

import { Button, Icon, ListRow, ListSection, PlaceMark } from "../../../ui";
import type { FavouriteCard } from "../favourites/card";

import { REVEAL_TITLE, type RevealData } from "./reveal-data";

/**
 * The reveal after "Build my taste" (issue #62, AC-01-21, AC-01-23; DESIGN 6.2 "Reveal", O10): no Back and no
 * progress bar; large title "Your starting dishes" (the same with or without a name); identity tags as capsules; section "Your
 * favorites" with three rows (tile, name, place); bottom action bar "Show my picks". No pop-in animation.
 * A failed "Show my picks" keeps the reveal and shows the save error.
 */
export function Reveal({
  reveal,
  favourites,
  errorMessage,
  onShowPicks,
}: {
  reveal: RevealData;
  favourites: readonly FavouriteCard[];
  /** The line shown when "Show my picks" could not finish onboarding. */
  errorMessage: string;
  /** Finishes onboarding; resolves false when that failed. */
  onShowPicks: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const tagsId = useId();

  async function showPicks() {
    setBusy(true);
    setFailed(false);
    let ok = false;
    try {
      ok = await onShowPicks();
    } catch {
      ok = false;
    }
    // On success the app navigates away; keep the button busy until it does.
    if (!ok) {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <>
      <div aria-hidden="true" className="h-navbar" />
      <h1 className="mt-2 text-large-title text-label">{REVEAL_TITLE}</h1>

      <div className="mt-6 flex flex-1 flex-col gap-6">
        <h2 id={tagsId} className="sr-only">
          Your taste
        </h2>
        <ul aria-labelledby={tagsId} className="flex flex-wrap gap-2">
          {reveal.tags.map((tag) => (
            <li
              key={tag}
              className="inline-flex h-control items-center rounded-capsule bg-tint-soft px-3 text-headline text-tint"
            >
              {tag}
            </li>
          ))}
        </ul>

        <ListSection header="Your favorites">
          {favourites.map((card) => (
            <ListRow
              key={"dishId" in card.favourite ? card.favourite.dishId : card.favourite.customDishId}
              leading={<Tile hue={card.tileHue} />}
              leadingSize="tile"
              title={card.name}
              subtitle={card.place ? <PlaceLine place={card.place} /> : undefined}
            />
          ))}
        </ListSection>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-10 border-t-(length:--spacing-hairline) border-separator bg-bar pb-[env(safe-area-inset-bottom)] backdrop-blur-bar">
        <div className="mx-auto flex max-w-readable flex-col gap-1 px-4 py-2">
          {failed && (
            <p role="alert" className="text-center text-footnote text-destructive">
              {errorMessage}
            </p>
          )}
          <Button block disabled={busy} aria-busy={busy || undefined} onClick={showPicks}>
            Show my picks
          </Button>
        </div>
      </div>
    </>
  );
}

/** "{flag} {place}"; the flag (or the map-pin fallback) is hidden from screen readers, the name follows. */
function PlaceLine({ place }: { place: NonNullable<FavouriteCard["place"]> }) {
  return (
    <>
      <PlaceMark flag={place.flag} /> {place.displayName}
    </>
  );
}

/** Image tile (DESIGN 4.6): tinted from data until real photos exist. */
function Tile({ hue }: { hue: number }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-tile-sm items-center justify-center rounded-control text-label-secondary"
      style={
        {
          "--tile-hue": hue,
          background: "hsl(var(--tile-hue) var(--tile-saturation) var(--tile-lightness))",
        } as CSSProperties
      }
    >
      <Icon name="fork.knife" className="size-5" />
    </span>
  );
}
