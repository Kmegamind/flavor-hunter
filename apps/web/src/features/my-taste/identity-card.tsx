"use client";

import type { ReactNode } from "react";

import { PlaceMark } from "../../ui";

import { countsLine, levelCaption, progressCaption, type MyTasteView } from "./model";

/**
 * The identity card (DESIGN 6.8 row 1; AC-05-01, AC-05-26): the one loud thing on My Taste. `--color-tint-block` card
 * (deep Ube in both themes) with `--color-on-tint-block` text; the level capsule and tag capsules on
 * `--color-on-tint-block-soft` (16 %); the name (absent without one); dishes and places from the Passport; home
 * place(s) with PlaceMark; a progress bar (`--color-on-tint-block` on `--color-on-tint-block-track`, 24 %) with
 * "{k} more places to {next}" (none at the top level). Only these block tokens sit on the card: no accent, no other
 * brand colour (DESIGN 4.2.1 C3).
 *
 * With `onShare` the whole card is a button "Share your taste" (AC-05-04); without it (the cached, read-only copy) it
 * is plain content.
 */
export function IdentityCard({ view, onShare }: { view: MyTasteView; onShare?: () => void }) {
  const caption = progressCaption(view.next);
  const body: ReactNode = (
    <>
      <span className="inline-flex h-6 items-center rounded-capsule bg-on-tint-block-soft px-2.5 text-caption-1 font-semibold text-on-tint-block">
        {levelCaption(view.level)}
      </span>
      {view.displayName && <span className="mt-2 block text-title-1 text-on-tint-block">{view.displayName}</span>}
      {view.tags.length > 0 && (
        <span className="mt-3 flex flex-wrap gap-1.5">
          {view.tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="inline-flex h-7 items-center rounded-capsule bg-on-tint-block-soft px-3 text-subheadline font-semibold text-on-tint-block"
            >
              {tag}
            </span>
          ))}
        </span>
      )}
      <span className="mt-3 block text-subheadline text-on-tint-block">{countsLine(view)}</span>
      {view.homes.length > 0 && (
        <span className="mt-1 block text-footnote text-on-tint-block">
          Home:{" "}
          {view.homes.map((home, i) => (
            <span key={home.iso2}>
              {i > 0 && ", "}
              <PlaceMark flag={home.flag} /> {home.displayName}
            </span>
          ))}
        </span>
      )}
      {caption && view.progress !== null && (
        <>
          <span
            role="progressbar"
            aria-label={caption}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(view.progress * 100)}
            className="mt-4 block h-track overflow-hidden rounded-capsule bg-on-tint-block-track"
          >
            <span className="block h-full rounded-capsule bg-on-tint-block" style={{ width: `${view.progress * 100}%` }} />
          </span>
          <span className="mt-1.5 block text-footnote text-on-tint-block">{caption}</span>
        </>
      )}
    </>
  );

  const cardClass = "block w-full rounded-card bg-tint-block p-5 text-left text-on-tint-block";
  return onShare ? (
    <button type="button" onClick={onShare} className={`${cardClass} active:opacity-90`}>
      <span className="sr-only">Share your taste. </span>
      {body}
    </button>
  ) : (
    <div className={cardClass}>{body}</div>
  );
}
