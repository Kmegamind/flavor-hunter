"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

import { Button, Icon, ListRow, ListSection, PlaceMark } from "../../../ui";
import type { FavouriteCard } from "../favourites/card";

import { REVEAL_TITLE, type RevealData } from "./reveal-data";

/** One starting dish on the reveal: a favourite, or a dish answered Crave in step 5 (AC-01-21). */
export interface RevealDish {
  readonly key: string;
  readonly name: string;
  readonly place: { readonly displayName: string; readonly flag: string | null } | null;
  /** 0-359, the image tile's hue (DESIGN 4.6). */
  readonly tileHue: number;
}

/**
 * The reveal after step 5's Done (issue #62, AC-01-21, AC-01-23; DESIGN 6.2 "Reveal", O10): no Back and no progress
 * bar. An accent hero band over the top of the screen holds the large title "Your starting dishes" in the on-accent
 * colour (the same with or without a name; never a label of the person). Below it the starting dishes as grouped rows
 * (tile, name, place): the three favourites first, then the dishes answered Crave in step 5. Then, only when there are
 * any, the taste-profile tags that already meet the evidence rule (AC-12-19) under a "Taste profile" header, as rows
 * (no identity capsules; hiding a tag is done on My Taste). Bottom action bar "Show my picks". The band is static; no
 * pop-in animation. Focus starts on the title. A failed "Show my picks" keeps the reveal and shows the save error.
 */
export function Reveal({
  reveal,
  favourites,
  craves = [],
  errorMessage,
  onShowPicks,
}: {
  reveal: RevealData;
  favourites: readonly FavouriteCard[];
  /** The dishes answered Crave in step 5, in answer order (AC-01-21); shown after the favourites. */
  craves?: readonly RevealDish[];
  /** The line shown when "Show my picks" could not finish onboarding. */
  errorMessage: string;
  /** Finishes onboarding; resolves false when that failed. */
  onShowPicks: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);

  const dishes: RevealDish[] = [
    ...favourites.map((card) => ({
      key: "dishId" in card.favourite ? card.favourite.dishId : card.favourite.customDishId,
      name: card.name,
      place: card.place,
      tileHue: card.tileHue,
    })),
    ...craves.filter((c) => !favourites.some((f) => "dishId" in f.favourite && f.favourite.dishId === c.key)),
  ];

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
      {/* The accent hero band (DESIGN 4.2.1 rule 2, 6.2 Reveal): about 35 % of the viewport, the title at its foot. */}
      <div
        data-testid="reveal-band"
        className="-mx-margin flex h-[calc(100dvh*35/100)] shrink-0 flex-col justify-end bg-accent px-margin pb-4"
      >
        <h1 ref={title} tabIndex={-1} className="text-large-title text-on-accent outline-none">
          {REVEAL_TITLE}
        </h1>
      </div>

      <div className="mt-6 flex flex-1 flex-col gap-6">
        <ListSection>
          {dishes.map((dish) => (
            <ListRow
              key={dish.key}
              leading={<Tile hue={dish.tileHue} />}
              leadingSize="tile"
              title={dish.name}
              subtitle={dish.place ? <PlaceLine place={dish.place} /> : undefined}
            />
          ))}
        </ListSection>

        {reveal.tags.length > 0 && (
          <ListSection header="Taste profile">
            {reveal.tags.map((tag) => (
              <ListRow key={tag} title={tag} />
            ))}
          </ListSection>
        )}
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
function PlaceLine({ place }: { place: NonNullable<RevealDish["place"]> }) {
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
