import Link from "next/link";
import { useId, type ReactNode } from "react";

import { buttonClasses } from "../../ui";

import { EMPTY_PASSPORT_LINE, RECENT_STAMPS, type PassportStampsView } from "./model";
import { NewStampHaptic } from "./new-stamp-haptic";
import { EmptySlots, Stamp, StampGrid } from "./stamps";

/**
 * The Food passport section on My Taste (issue #91; AC-06-07, AC-06-08; DESIGN 6.8 row 5): a prominent header with a
 * trailing "See all" (only with more than 8 stamps) that pushes the full Passport, the 8 most recent stamps in a
 * 4-column grid and at most one row of faint empty slots. With no stamps: one footnote line and one empty row.
 * `children` (Recently eaten, issue #85) follow the grid inside the same section. A stamp first earned since the last
 * visit fades in with one light haptic (AC-06-05).
 */
export function FoodPassportSection({ view, children }: { view: PassportStampsView; children?: ReactNode }) {
  const headingId = useId();
  const shown = view.recent.slice(0, RECENT_STAMPS);
  return (
    <section aria-labelledby={headingId} className="flex flex-col">
      <div className="flex items-baseline justify-between px-1 pb-2">
        <h2 id={headingId} className="text-title-3 text-label">
          Food passport
        </h2>
        {view.nDishes > RECENT_STAMPS && (
          <Link href="/my-taste/passport" className={buttonClasses("plain")}>
            See all
          </Link>
        )}
      </div>
      {shown.length === 0 ? (
        <>
          <p className="px-1 pb-3 text-footnote text-label-secondary">{EMPTY_PASSPORT_LINE}</p>
          <StampGrid>
            <EmptySlots stamps={0} />
          </StampGrid>
        </>
      ) : (
        <StampGrid label="Recent stamps">
          {shown.some((s) => s.isNew) && <NewStampHaptic />}
          {shown.map((s) => (
            <Stamp key={s.dishId} stamp={s} />
          ))}
          <EmptySlots stamps={shown.length} />
        </StampGrid>
      )}
      {children && <div className="mt-4">{children}</div>}
    </section>
  );
}
