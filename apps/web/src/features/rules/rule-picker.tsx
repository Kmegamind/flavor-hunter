"use client";

import type { DietaryRule } from "../../engine/types";
import { ListRow, ListSection } from "../../ui";

import { useIncompleteCoverage } from "./coverage-context";
import { COVERAGE_FOOTNOTE, RULE_GROUPS, toggleRule } from "./rules";

/**
 * The 13 dietary rules as multi-select rows in two groups, Allergies and Diet (AC-01-17, DESIGN 6.2 step 3). Each
 * row switches exactly its own rule (AC-01-18). A selected rule whose catalog coverage is still incomplete shows the
 * coverage footnote as its subtitle (AC-01-19). Used by onboarding step 3 and My rules.
 */
export function RulePicker({
  selected,
  onChange,
}: {
  selected: readonly DietaryRule[];
  onChange: (rules: DietaryRule[]) => void;
}) {
  const incomplete = useIncompleteCoverage();
  return (
    <>
      {RULE_GROUPS.map((group) => (
        <ListSection key={group.title} header={group.title}>
          {group.rules.map(({ rule, label }) => {
            const on = selected.includes(rule);
            return (
              <ListRow
                key={rule}
                title={label}
                subtitle={on && incomplete.includes(rule) ? COVERAGE_FOOTNOTE : undefined}
                selection={{
                  kind: "checkbox",
                  checked: on,
                  onCheckedChange: (checked) => onChange(toggleRule(selected, rule, checked)),
                }}
              />
            );
          })}
        </ListSection>
      ))}
    </>
  );
}
