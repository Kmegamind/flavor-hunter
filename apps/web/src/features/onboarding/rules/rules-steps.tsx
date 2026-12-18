"use client";

import { HeatPicker, NumbingPicker } from "../../rules/heat-picker";
import { RulePicker } from "../../rules/rule-picker";
import { SkipTermsField } from "../../rules/skip-terms-field";
import type { StepBodyProps } from "../flow/steps";

/**
 * Onboarding steps 3 and 4 (issue #57, feature 01, DESIGN 6.2), built from the shared rule controls in
 * src/features/rules/ (My rules uses the same ones). The shell saves the answers on Continue / "Build my taste".
 */

/** Step 3 "Anything you can't eat?": Allergies, Diet, Skip ingredients. Choosing none is valid (AC-01-17). */
export function RulesStepBody({ answers, onChange }: StepBodyProps) {
  return (
    <>
      <RulePicker selected={answers.rules} onChange={(rules) => onChange({ rules })} />
      <SkipTermsField
        terms={answers.skipTerms}
        onChange={(skipTerms) => onChange({ skipTerms })}
        footer="Choosing none is fine."
      />
    </>
  );
}

/** Step 4 "How do you handle heat?": heat rows and the numbing control; defaults Medium and A little (AC-01-20). */
export function HeatStepBody({ answers, onChange }: StepBodyProps) {
  return (
    <>
      <HeatPicker value={answers.heat} onChange={(heat) => onChange({ heat })} />
      <NumbingPicker value={answers.numbing} onChange={(numbing) => onChange({ numbing })} />
    </>
  );
}
