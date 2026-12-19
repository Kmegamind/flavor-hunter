import Link from "next/link";

import { Icon, ListSection } from "../../ui";

import { BandRow } from "./band-row";
import type { ComfortZoneView } from "./model";

/**
 * All flavors (DESIGN 6.9; AC-05-11), pushed from "Show all flavors": an inline title, a back link to My Taste and
 * one group of band rows, one per dimension that carries ranking weight (the server leaves out the rest). `failed`:
 * the rows could not be read; one quiet line instead.
 */
export function AllFlavorsScreen({ view, failed = false }: { view: ComfortZoneView | null; failed?: boolean }) {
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
        <h1 className="justify-self-center whitespace-nowrap text-headline text-label">All flavors</h1>
      </header>
      <div className="mt-4 pb-6">
        {view && view.rows.length > 0 ? (
          <ListSection>
            {view.rows.map((row) => (
              <BandRow key={row.dimension} row={row} />
            ))}
          </ListSection>
        ) : (
          <p className="px-1 text-footnote text-label-secondary">
            {failed ? "Couldn't load your flavors. Go back and try again." : "Your flavors show up here once you finish setting up."}
          </p>
        )}
      </div>
    </>
  );
}
