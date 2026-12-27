import { Fragment } from "react";

import { MY_HOME_HREF } from "../../lib/routes";
import { ListRow, ListSection, PlaceMark } from "../../ui";

import type { MyTastePlace } from "./model";

/**
 * The Home row of the Taste profile on My Taste (issue 288; docs/features/05-my-taste.md AC-05-31; DESIGN 6.8 row 2
 * "Home part"): one row whose title is the user's homes in stored order as "{flag} {place}" joined by " · " (marks
 * and names from the places table, AC-06-12; a place with no flag gets the neutral location mark), or "No home set"
 * (named "Home: No home set"); a chevron pushes the Home screen. Named "Home: {places}". The "Home" header above it
 * belongs to the Taste profile section. No accent (DESIGN 6.9a).
 */
export function HomeRow({ homes }: { homes: readonly MyTastePlace[] }) {
  const title =
    homes.length === 0
      ? "No home set"
      : homes.map((p, i) => (
          <Fragment key={p.iso2}>
            {i > 0 && " · "}
            <PlaceMark flag={p.flag} /> {p.displayName}
          </Fragment>
        ));
  return (
    <ListSection>
      <ListRow
        title={title}
        label={`Home: ${homes.length === 0 ? "No home set" : homes.map((p) => p.displayName).join(" · ")}`}
        trailing="chevron"
        href={MY_HOME_HREF}
      />
    </ListSection>
  );
}
