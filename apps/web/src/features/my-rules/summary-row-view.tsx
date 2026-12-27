import { MY_RULES_HREF } from "../../lib/routes";
import { ListRow, ListSection } from "../../ui";

/**
 * The Food rules row of the Taste profile on My Taste (issue 89, AC-05-13; issue 253, AC-05-29; DESIGN 6.8 row 2):
 * one row whose title is the rules in short form (from summarizeRules, ./summary.ts) and a chevron; it pushes the My
 * rules screen and is named "Food rules: {summary}". The "Food rules" header above it belongs to the Taste profile
 * section (src/features/my-taste/taste-profile-section.tsx). When the summary could not be read the row still pushes
 * My rules, titled "Food rules".
 */
export function MyRulesSummaryRowView({ summary }: { summary: string }) {
  return (
    <ListSection>
      <ListRow
        title={summary || "Food rules"}
        label={summary ? `Food rules: ${summary}` : undefined}
        trailing="chevron"
        href={MY_RULES_HREF}
      />
    </ListSection>
  );
}
