import { MY_RULES_HREF } from "../../lib/routes";
import { ListRow, ListSection } from "../../ui";

/**
 * The My rules group on My Taste (issue #89, AC-05-13; DESIGN 6.8 row 3): one row titled "My rules" with the rules in
 * short form as its subtitle and a chevron; it pushes the My rules screen. The text comes from summarizeRules
 * (./summary.ts). The group is complete on its own: My Taste places it as one section.
 */
export function MyRulesSummaryRowView({ summary }: { summary: string }) {
  return (
    <ListSection>
      <ListRow title="My rules" subtitle={summary} trailing="chevron" href={MY_RULES_HREF} />
    </ListSection>
  );
}
