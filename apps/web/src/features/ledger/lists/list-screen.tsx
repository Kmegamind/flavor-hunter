import Link from "next/link";
import type { CSSProperties } from "react";

import { Icon, ListRow, ListSection, PlaceMark } from "../../../ui";

import { LEDGER_LIST_META, SOURCE_LABELS, type LedgerList, type LedgerRowView } from "../model";

import { LocalDate } from "./local-date";

/**
 * One ledger list (issue #90; AC-05-17, AC-05-18, AC-05-22; DESIGN 6.9 "List"), pushed from "Your lists" on My Taste:
 * an inline title, a back link and the rows newest first (the server sorts them). Each row: image tile, dish name, and
 * "{flag} {place} · {date or source}". Rows are history: they show what the user saved or rated, not what fits their
 * rules today, and offer no action (row actions come with issue 103 and go through getEligibleDishes).
 * Empty: one footnote line (AC-05-22, exact copy). `failed`: the rows could not be read; one quiet line instead.
 */
export function LedgerListScreen({
  list,
  rows,
  failed = false,
}: {
  list: LedgerList;
  rows: readonly LedgerRowView[];
  failed?: boolean;
}) {
  const meta = LEDGER_LIST_META[list];
  return (
    <>
      <header className="grid h-navbar grid-cols-3 items-center">
        <Link
          href="/my-taste"
          className="-ml-2 flex min-h-touch min-w-touch items-center gap-1 justify-self-start text-body text-tint"
        >
          <Icon name="chevron.right" className="size-5 rotate-180" />
          My Taste
        </Link>
        <h1 className="justify-self-center whitespace-nowrap text-headline text-label">{meta.title}</h1>
      </header>
      <div className="mt-4 pb-6">
        {failed ? (
          <p className="px-1 text-center text-footnote text-label-secondary">
            Couldn&apos;t load this list. Go back and try again.
          </p>
        ) : rows.length === 0 ? (
          <p className="px-4 pt-16 text-center text-footnote text-label-secondary">{meta.empty}</p>
        ) : (
          <ListSection>
            {rows.map((row) => (
              <ListRow
                key={row.dishId}
                leading={<Tile hue={row.tileHue} />}
                leadingSize="tile"
                title={row.name}
                subtitle={
                  <>
                    <PlaceMark flag={row.place.flag} /> {row.place.name} ·{" "}
                    {meta.detail === "date" ? <LocalDate iso={row.at} /> : SOURCE_LABELS[row.source]}
                  </>
                }
              />
            ))}
          </ListSection>
        )}
      </div>
    </>
  );
}

/** Image tile (DESIGN 4.6): tinted from data until real photos exist. */
function Tile({ hue }: { hue: number }) {
  return (
    <span
      aria-hidden="true"
      data-part="tile"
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
