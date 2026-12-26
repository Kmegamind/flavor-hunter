"use client";

import type { ReactNode } from "react";

import { PlaceMark } from "../../ui";

import { countsLine, levelCaption, progressCaption, type MyTasteView } from "./model";

/**
 * The identity card (DESIGN 6.8 row 1; AC-05-01, AC-05-26): the one loud thing on My Taste. `--color-tint` card with
 * `--color-on-tint` text; an on-tint 24 % level capsule; the name (absent without one); 2–3 tag capsules; dishes and places
 * from the Passport; home place(s) with PlaceMark; an on-tint progress bar with "{k} more places to {next}" (none at the
 * top level). Semantic colour tokens only, so dark mode follows the theme.
 *
 * With `onShare` the whole card is a button "Share your taste" (AC-05-04); without it (the cached, read-only copy) it
 * is plain content.
 */
export function IdentityCard({ view, onShare }: { view: MyTasteView; onShare?: () => void }) {
  const caption = progressCaption(view.next);
  const body: ReactNode = (
    <>
      <span className="inline-flex h-6 items-center rounded-capsule bg-on-tint/24 px-2.5 text-caption-1 font-semibold text-on-tint">
        {levelCaption(view.level)}
      </span>
      {view.displayName && <span className="mt-2 block text-title-1 text-on-tint">{view.displayName}</span>}
      {view.tags.length > 0 && (
        <span className="mt-3 flex flex-wrap gap-1.5">
          {view.tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex h-7 items-center rounded-capsule bg-on-tint/16 px-3 text-subheadline font-semibold text-on-tint"
            >
              {tag}
            </span>
          ))}
        </span>
      )}
      <span className="mt-3 block text-subheadline text-on-tint">{countsLine(view)}</span>
      {view.homes.length > 0 && (
        <span className="mt-1 block text-footnote text-on-tint">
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
            className="mt-4 block h-track overflow-hidden rounded-capsule bg-on-tint/24"
          >
            <span className="block h-full rounded-capsule bg-on-tint" style={{ width: `${view.progress * 100}%` }} />
          </span>
          <span className="mt-1.5 block text-footnote text-on-tint">{caption}</span>
        </>
      )}
    </>
  );

  const cardClass = "block w-full rounded-card bg-tint p-5 text-left text-on-tint";
  return onShare ? (
    <button type="button" onClick={onShare} className={`${cardClass} active:opacity-90`}>
      <span className="sr-only">Share your taste. </span>
      {body}
    </button>
  ) : (
    <div className={cardClass}>{body}</div>
  );
}
