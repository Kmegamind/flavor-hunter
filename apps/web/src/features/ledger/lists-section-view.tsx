import { Icon, ListRow, ListSection } from "../../ui";

import { LEDGER_LIST_META, LEDGER_LISTS, ledgerListHref, type LedgerCounts } from "./model";

/**
 * "My dishes" on My Taste (issue #90, revised by issue 253; AC-05-17; DESIGN 6.8 row 3): three rows, Liked, Want to eat
 * and Not for me, each with its count and a chevron, pushing its list screen. There is no Curious or No impression
 * list. `counts` is null when they could not be read: the rows still push their lists, without a number they cannot
 * vouch for.
 */
export function LedgerListsSectionView({ counts }: { counts: LedgerCounts | null }) {
  return (
    <ListSection header="My dishes" headerStyle="prominent">
      {LEDGER_LISTS.map((list) => (
        <ListRow
          key={list}
          title={LEDGER_LIST_META[list].title}
          href={ledgerListHref(list)}
          trailing={
            <span className="flex items-center gap-2 text-body text-label-secondary">
              {counts && <span data-part="count">{counts[list]}</span>}
              <Icon name="chevron.right" className="size-3.5" strokeWidth={2.4} />
            </span>
          }
        />
      ))}
    </ListSection>
  );
}
