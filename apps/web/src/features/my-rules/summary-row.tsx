import { MY_RULES_HREF } from "../../lib/routes";
import { ListRow, ListSection } from "../../ui";

/**
 * PLACEHOLDER from issue #87 so the My Taste page can render its rules slot. Issue #89 owns this folder and replaces
 * this file with the real summary row (AC-05-13: "Medium heat · No peanuts · Skip cilantro" or "No rules set");
 * keep the export name.
 */
export function MyRulesSummaryRow() {
  return (
    <ListSection>
      <ListRow title="My rules" trailing="chevron" href={MY_RULES_HREF} />
    </ListSection>
  );
}
