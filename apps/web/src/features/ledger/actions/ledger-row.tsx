"use client";

import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { Button, buttonClasses, Icon, PlaceMark } from "../../../ui";
import { useEatThis } from "../../eat-this/eat-this-state";
import { SwipeToRemove } from "../../onboarding/favourites/swipe-to-remove";
import { recipeHref } from "../../recipe/api";
import { LEDGER_LIST_META, SOURCE_LABELS, type LedgerList, type LedgerRowView } from "../model";
import { LocalDate } from "../lists/local-date";

/**
 * One My dishes list row with its actions (issue 103, issue 253; AC-05-18 to AC-05-21; DESIGN 5.4 and 6.9 "List"):
 * image tile, dish name, "{flag} {place} · {source or date}" (Liked rows and rows moved on My Taste show the date),
 * then
 *
 * - Liked: the row opens the dish detail; trailing the Crave star toggle, then small bordered "Cook" (the Recipe
 *   screen). Remove by swipe or Edit.
 * - Want to eat: trailing small bordered "Eat this" (the shared Eat this flow, source `want_to_try`). Remove by swipe
 *   or Edit.
 * - Not for me: trailing plain "Undo", always visible (not behind a swipe).
 *
 * An onboarding favourite on Liked (`row.favourite`, AC-05-17) is display only: no star, "Favourite" in place of the
 * date, and no Remove (no path removes a starting dish outside onboarding), so no swipe and no Edit control either.
 *
 * Cook, the detail and Eat this need the row's `card`, which the server sets only for a dish getEligibleDishes hands
 * out now (src/server/ledger/ledger.ts); a row without one keeps Remove only. In Edit mode the trailing control is a
 * destructive "Remove" button, the visible twin of the swipe action (DESIGN 8: every gesture has a button).
 */
export function LedgerRow({
  list,
  row,
  editing,
  onRemove,
  onOpen,
  onToggleCrave = () => {},
}: {
  list: LedgerList;
  row: LedgerRowView;
  editing: boolean;
  /** Remove (Liked, Want to eat) or Undo (Not for me). */
  onRemove: () => void;
  /** Open the dish detail (Liked rows with a card). */
  onOpen: () => void;
  /** The star toggle (Liked rows). */
  onToggleCrave?: () => void;
}) {
  const opens = list === "loved" && row.card !== null && !editing;
  const body = (
    <div className="relative flex w-full items-center gap-3 bg-surface pl-4">
      <Tile hue={row.tileHue} />
      <span className="flex min-h-14 min-w-0 flex-1 items-center gap-3 self-stretch border-b-(length:--spacing-hairline) border-separator py-3 pr-4 group-last/row:border-b-0">
        {opens ? (
          // The whole row opens the detail: the button's ::before stretches over the row, under the trailing control.
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={onOpen}
            className="flex min-w-0 flex-1 flex-col gap-0.5 text-left before:absolute before:inset-0 before:content-[''] active:before:bg-fill"
          >
            <Text list={list} row={row} />
          </button>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <Text list={list} row={row} />
          </span>
        )}
        <span className="relative flex shrink-0 items-center gap-1">
          {list === "loved" && !row.favourite && <CraveStar crave={row.crave} onToggle={onToggleCrave} />}
          <Trailing list={list} row={row} editing={editing} onRemove={onRemove} />
        </span>
      </span>
    </div>
  );

  if (list === "not_for_me" || row.favourite) return <li className="group/row">{body}</li>;
  return (
    <SwipeToRemove label={`Remove ${row.name}`} onRemove={onRemove}>
      {body}
    </SwipeToRemove>
  );
}

function Text({ list, row }: { list: LedgerList; row: LedgerRowView }) {
  const source = LEDGER_LIST_META[list].detail === "source" ? SOURCE_LABELS[row.source] : null;
  return (
    <>
      <span data-part="name" className="text-body text-label">
        {row.name}
      </span>
      <span className="text-footnote text-label-secondary">
        <PlaceMark flag={row.place.flag} /> {row.place.name} ·{" "}
        {row.favourite ? <span className="text-caption-1">Favourite</span> : (source ?? <LocalDate iso={row.at} />)}
      </span>
    </>
  );
}

/**
 * The Crave star on a Liked row (DESIGN 6.9 "List"; AC-05-17, AC-05-19): a 44 pt toggle, filled `--color-pea-text`
 * for Crave, outline `--color-label-secondary` for Would order. It changes the answer, never offers the dish, so it
 * shows also on a row whose dish no longer fits the user's rules.
 */
function CraveStar({ crave, onToggle }: { crave: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label="Crave"
      aria-pressed={crave}
      onClick={onToggle}
      className={`relative flex min-h-touch min-w-touch items-center justify-center ${crave ? "text-pea-text" : "text-label-secondary"}`}
    >
      <Icon name="star" filled={crave} className="size-5" />
    </button>
  );
}

function Trailing({
  list,
  row,
  editing,
  onRemove,
}: {
  list: LedgerList;
  row: LedgerRowView;
  editing: boolean;
  onRemove: () => void;
}): ReactNode {
  if (list === "not_for_me") {
    return (
      <Button variant="plain" aria-label={`Undo, move ${row.name} back`} onClick={onRemove}>
        Undo
      </Button>
    );
  }
  if (editing) {
    if (row.favourite) return null;
    return (
      <Button variant="destructive" aria-label={`Remove ${row.name}`} onClick={onRemove}>
        Remove
      </Button>
    );
  }
  if (!row.card) return null;
  if (list === "loved") {
    return (
      <Link
        href={recipeHref(row.dishId)}
        aria-label={`Cook ${row.name}`}
        draggable={false}
        className={buttonClasses("bordered-small")}
      >
        Cook
      </Link>
    );
  }
  return <RowEatThis dishId={row.dishId} name={row.name} />;
}

/**
 * "Eat this" as a small bordered button (DESIGN 6.9), on the shared Eat this state, with the Matcha done state once
 * eaten (DESIGN 5.2); needs an EatThisProvider.
 */
function RowEatThis({ dishId, name }: { dishId: string; name: string }) {
  const { eating, done, eat } = useEatThis({ dishId, name }, "want_to_try");
  return (
    <Button variant="bordered-small" disabled={eating} done={done} onClick={eat}>
      {eating ? "Eating this" : "Eat this"}
    </Button>
  );
}

/** Image tile (DESIGN 4.6): tinted from data until real photos exist. */
export function Tile({ hue }: { hue: number }) {
  return (
    <span
      aria-hidden="true"
      data-part="tile"
      className="flex size-tile-sm shrink-0 items-center justify-center rounded-control text-label-secondary"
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
