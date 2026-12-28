import { Fragment, useId } from "react";

import type { OriginKind } from "../../engine/types";
import { PlaceMark } from "../../ui";

import type { CardOrigin, PlaceRef } from "./origin-model";

/**
 * How a dish's origin reads (owner decision 2026-12-20, option B). On the card: the place line stays one line, and a
 * fusion, diaspora or modern dish gets one extra word on it; a shared dish reads "Eaten across" its places: 2 as
 * "A and B", 3 as "A, B and C" when they fit (else "A, B +1"), more than 3 as the first 2 and "+N" (AC-02-45); the
 * screen reader always hears every place. In the dish detail: an "Origin" block with the place line (a shared dish lists every
 * place there, AC-03-25), what inspired the dish and its story. The words and places
 * come from the catalog and the places table; this file only renders them and never decides a place.
 */

export type { PlaceRef } from "./origin-model";

/** The one word a kind adds to the place line; traditional and shared add none. */
export const ORIGIN_KIND_WORDS: Readonly<Partial<Record<OriginKind, string>>> = {
  fusion: "Fusion",
  diaspora: "Diaspora",
  modern: "Modern",
};

/** The most places a shared dish lists in full on the card's place line (the detail block lists all, AC-03-25). */
export const MAX_SHARED_PLACES = 3;
/** The places shown before "+N" when the card's line cannot list them all (AC-02-45). */
export const SHARED_PLACES_BEFORE_MORE = 2;

/**
 * How many places the card's shared line folds into "+N" (0 when it lists them all): more than MAX_SHARED_PLACES
 * places, or exactly that many when they do not fit (`threeFit` false), show the first SHARED_PLACES_BEFORE_MORE.
 */
export function sharedMoreCount(origin: Pick<OriginFields, "originKind" | "inspiredBy">, threeFit: boolean): number {
  const n = origin.inspiredBy.length;
  if (origin.originKind !== "shared" || n < MAX_SHARED_PLACES || (n === MAX_SHARED_PLACES && threeFit)) return 0;
  return n - SHARED_PLACES_BEFORE_MORE;
}

/** What the origin line and block read. */
export interface OriginFields extends Pick<CardOrigin, "originKind" | "inspiredBy" | "originStory"> {
  readonly place: PlaceRef;
}

function Place({ place }: { place: PlaceRef }) {
  return (
    <>
      <PlaceMark flag={place.flag} /> {place.name}
    </>
  );
}

/** "A", "A and B", "A, B and C" (or "A, B" with `and` false), each with its mark. */
function PlaceList({ places, and = true }: { places: readonly PlaceRef[]; and?: boolean }) {
  return places.map((place, i) => (
    <Fragment key={`${place.name}-${i}`}>
      {i > 0 && (and && i === places.length - 1 ? " and " : ", ")}
      {/* mark and name stay on one line where the list wraps (detail block, DESIGN 5.15) */}
      <span className="whitespace-nowrap">
        <Place place={place} />
      </span>
    </Fragment>
  ));
}

/**
 * The place line's inline content (no block elements, so the card never grows). With `spoken`, a screen-reader-only
 * lead-in ("Origin: ") and a plain sentence for the kind word ("Fusion dish.") are added, and the visible word hidden.
 * A shared dish lists every place with `allPlaces` (the detail block); on the card it shows up to MAX_SHARED_PLACES
 * (3 only when `threeFit`, which the card measures), else the first SHARED_PLACES_BEFORE_MORE and "+N", and the
 * spoken text still lists every place.
 */
export function OriginLine({
  origin,
  spoken,
  allPlaces = false,
  threeFit = true,
}: {
  origin: OriginFields;
  spoken: boolean;
  allPlaces?: boolean;
  threeFit?: boolean;
}) {
  const lead = spoken && <span className="sr-only">Origin: </span>;
  if (origin.originKind === "shared" && origin.inspiredBy.length > 0) {
    const all = origin.inspiredBy;
    const more = allPlaces ? 0 : sharedMoreCount(origin, threeFit);
    if (more === 0) {
      return (
        <>
          {lead}Eaten across <PlaceList places={all} />
        </>
      );
    }
    // Names in a truncating span, the count in its own span that never shrinks: only names are cut.
    return (
      <>
        {lead}
        <span className="min-w-0 truncate">
          Eaten across{" "}
          <span aria-hidden={spoken || undefined}>
            <PlaceList places={all.slice(0, SHARED_PLACES_BEFORE_MORE)} and={false} />
          </span>
          {spoken && (
            <span className="sr-only">
              <PlaceList places={all} />
            </span>
          )}
        </span>
        <span aria-hidden={spoken || undefined} className="shrink-0 whitespace-pre">
          {` +${more}`}
        </span>
      </>
    );
  }
  const word = origin.originKind ? ORIGIN_KIND_WORDS[origin.originKind] : undefined;
  return (
    <>
      {lead}
      <Place place={origin.place} />
      {word &&
        (spoken ? (
          <>
            <span aria-hidden="true"> · {word}</span>
            <span className="sr-only">. {word} dish.</span>
          </>
        ) : (
          ` · ${word}`
        ))}
    </>
  );
}

/** The detail block shows for a fusion, diaspora, modern or shared dish, or whenever the catalog has a story. */
export function hasOriginSection(origin: OriginFields): boolean {
  return (origin.originKind !== null && origin.originKind !== "traditional") || origin.originStory !== null;
}

/** The dish detail's "Origin" block; nothing when the dish has no origin to tell. */
export function OriginSection({ origin }: { origin: OriginFields }) {
  const headingId = useId();
  if (!hasOriginSection(origin)) return null;
  const word = origin.originKind ? ORIGIN_KIND_WORDS[origin.originKind] : undefined;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="px-1 text-headline text-label">
        Origin
      </h3>
      <div className="flex flex-col gap-1 rounded-card bg-surface-inset px-4 py-3">
        <p data-part="origin-place" className="text-footnote text-label-secondary">
          <OriginLine origin={origin} spoken={false} allPlaces />
        </p>
        {word && origin.inspiredBy.length > 0 && (
          <p data-part="origin-kind" className="text-subheadline text-label">
            {word} · inspired by <PlaceList places={origin.inspiredBy} />
          </p>
        )}
        {origin.originStory && (
          <p data-part="origin-story" className="text-body text-label">
            {origin.originStory}
          </p>
        )}
      </div>
    </section>
  );
}
