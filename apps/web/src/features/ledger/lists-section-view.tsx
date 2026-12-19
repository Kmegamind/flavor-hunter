import { Icon, ListRow, ListSection } from "../../ui";

import { LEDGER_LIST_META, LEDGER_LISTS, ledgerListHref, type LedgerCounts } from "./model";

/**
 * "Your lists" on My Taste (issue #90, AC-05-17; DESIGN 6.8 row 4): three rows, Loved, Want to try and Not for me,
 * each with its count and a chevron, pushing its list screen. There is no Curious list (Q2). `counts` is null when
 * they could not be read: the rows still push their lists, without a number they cannot vouch for.
 */
export function LedgerListsSectionView({ counts }: { counts: LedgerCounts | null }) {
  return (
    <ListSection header="Your lists" headerStyle="prominent">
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
